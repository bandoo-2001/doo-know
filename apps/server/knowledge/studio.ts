import { queryTable, miniPageSize, pageable } from '../../../shared/mini-query.js';
import { studioWindow, studioTable } from './studio-windows.js';
import { registerMiniBatch } from './studio-batches.js';
import { deferStudioRows, deferredIntact } from '../../../shared/studio-lazy.js';
import { applyChanges, studioDelta } from '../../../shared/studio-changes.js';
import { deletionIssue, studioLimit } from '../../../shared/studio-integrity.js';
import { studioDependencies, studioCatalog } from './studio-integrity.js';
import { miniDataIssue } from '../../../shared/mini-fields.js';
import { registerLightApps, type LightActions } from './light-apps.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { recognizeImage } from '../../../packages/core/office/pdf-ocr.js';
import { HttpError } from '../../../packages/core/errors.js';
import { emptyStudio, studioSchema } from '../../../shared/studio.js';

export function registerStudio(
  app: FastifyInstance,
  db: AppDatabase,
  binding: () => string,
  origin: string,
  actions: LightActions,
) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS personal_studio(scope TEXT PRIMARY KEY, version INTEGER NOT NULL, payload TEXT NOT NULL)',
  );
  function getScope(req: FastifyRequest) {
    const owner = (req as FastifyRequest & { ownerId: string }).ownerId;
    if (!owner) throw new HttpError(401, '需要登录');
    return createHash('sha256')
      .update(JSON.stringify([owner, binding()]))
      .digest('hex');
  }
  registerMiniBatch(app, db, getScope);
  registerLightApps(app, db, getScope, binding, origin, actions);
  app.get('/api/studio/revision', async (req, reply) => {
    const scope = getScope(req);
    reply.header('Cache-Control', 'private, no-store');
    const version = db
      .prepare('SELECT version FROM personal_studio WHERE scope=?')
      .pluck()
      .get(scope);
    return { scope, version: version ?? 0 };
  });
  app.get('/api/studio', async (req, reply) => {
    const scope = getScope(req);
    // A stale bookmark can name a missing table. Give it the catalog, never other rows.
    const projection = z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,128}$/)
      .optional()
      .parse(req.headers['x-dooknow-studio-tables']);
    reply
      .header('Cache-Control', 'private, no-store')
      .header('Vary', 'x-dooknow-studio-tables, x-dooknow-studio-window');
    if (projection && req.headers['x-dooknow-studio-window'] === '1')
      return studioWindow(db, scope, projection);
    const row = db
      .prepare('SELECT version,payload FROM personal_studio WHERE scope=?')
      .get(scope) as { version: number; payload: string } | undefined;
    const data = row ? studioSchema.parse(JSON.parse(row.payload)) : emptyStudio();
    const deferred = projection ? deferStudioRows(data, projection) : undefined;
    return {
      scope,
      version: row?.version ?? 0,
      data,
      ...(deferred ? { deferred } : {}),
    };
  });
  const tableQuery = z.strictObject({
    scope: z.string().max(128),
    version: z.int().nonnegative(),
    table: z.uuid(),
    view: studioSchema.shape.databases.element.shape.tables.element.shape.views.element,
    limit: z.int().min(1).max(10000),
    offset: z.int().min(0).max(9999).optional(),
  });
  app.post('/api/studio/query', { bodyLimit: 8192 }, async (req) => {
    const key = getScope(req);
    const input = tableQuery.parse(req.body);
    if (key !== input.scope) throw new HttpError(409, '表格已更新，请刷新后重新查询');
    const table = studioTable(db, key, input.table, input.version);
    if (input.offset !== undefined && (!pageable(table, input.view) || input.limit > miniPageSize))
      throw new HttpError(400, '每次仅能读取一页普通表格或卡片');
    if (input.view.group || table.fields.some((f) => f.kind === '关联' || f.kind === '附件'))
      throw new HttpError(400, '关联展示、附件和分组视图需使用工作台当前的数据');
    return queryTable(table, input.view, input.version, input.limit, input.offset);
  });
  app.get('/api/studio/catalog', async (req) => studioCatalog(db, getScope(req)));
  app.get('/api/studio/dependencies', async (req) => studioDependencies(db, getScope(req)));
  const writeState = z.strictObject({ scope: z.string(), version: z.int().nonnegative() });
  const writeSchema = z.union([
    writeState.extend({ data: studioSchema }),
    writeState.extend({ changes: studioDelta, deferred: z.array(z.uuid()).max(6000).optional() }),
  ]);
  // Allow row ordering and projection metadata in addition to the persisted payload.
  app.put('/api/studio', { bodyLimit: studioLimit * 2 + 512_000 }, async (req) => {
    const scope = getScope(req);
    const input = writeSchema.parse(req.body);
    const stale = () => new HttpError(409, '工作台已在其他页面更新，请核对最新内容');
    if (input.scope !== scope) throw stale();
    return db
      .transaction(() => {
        const current = db
          .prepare('SELECT version,payload FROM personal_studio WHERE scope=?')
          .get(scope) as { version: number; payload: string } | undefined;
        if ((current?.version ?? 0) !== input.version) throw stale();
        const before = current ? studioSchema.parse(JSON.parse(current.payload)) : emptyStudio();
        let data;
        try {
          data = 'data' in input ? input.data : applyChanges(before, input.changes);
        } catch {
          throw new HttpError(400, '工作台变更无效，请检查修改内容');
        }
        if (
          'changes' in input &&
          input.deferred?.length &&
          !deferredIntact(before, data, input.deferred)
        )
          throw new HttpError(409, '这次操作会修改未载入的表，请先完整载入后核对');
        const issue = miniDataIssue(data.databases);
        if (issue) throw new HttpError(400, issue);
        const impact = deletionIssue(before, data, studioDependencies(db, scope));
        if (impact) throw new HttpError(409, impact);
        const payload = JSON.stringify(data);
        if (Buffer.byteLength(payload) > studioLimit)
          throw new HttpError(413, '工作台资料超过 8 MB，已保留本页修改，请精简后保存');
        const result =
          input.version === 0
            ? db.prepare('INSERT OR IGNORE INTO personal_studio VALUES (?,1,?)').run(scope, payload)
            : db
                .prepare(
                  'UPDATE personal_studio SET payload=?,version=version+1 WHERE scope=? AND version=?',
                )
                .run(payload, scope, input.version);
        if (!result.changes) throw stale();
        return { scope, version: input.version + 1 };
      })
      .immediate();
  });
  function readingTarget(req: FastifyRequest) {
    const source = z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,128}$/)
      .parse((req.query as { source: string }).source);
    const scope = getScope(req);
    const row = db
      .prepare('SELECT payload,version FROM personal_studio WHERE scope=?')
      .get(scope) as { payload: string; version: number } | undefined;
    const data = row ? studioSchema.parse(JSON.parse(row.payload)) : emptyStudio();
    return {
      entry: data.reading.find((r) => r.source === source),
      source,
      scope,
      data,
      version: row?.version ?? 0,
    };
  }
  const readingSchema = studioSchema.shape.reading.element;
  type ReadingEntry = z.infer<typeof readingSchema>;
  const readingBase = z.strictObject({
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    id: z.uuid().nullable(),
    token: z.string().regex(/^[a-f0-9]{64}$/),
  });
  function readingContext(req: FastifyRequest) {
    return (req.query as { context?: string }).context === '1';
  }
  // A quote added by another reader can be merged independently. A different
  // position, replacement source or binding must never be silently overwritten.
  function position(scope: string, source: string, item?: ReadingEntry) {
    return {
      scope,
      id: item?.id ?? null,
      token: createHash('sha256')
        .update(
          JSON.stringify([
            scope,
            source,
            item?.id,
            item?.progress,
            item?.page,
            item?.pages,
            item?.sourceVersion,
          ]),
        )
        .digest('hex'),
    };
  }
  app.get('/api/studio/reading', async (req) => {
    const { entry, scope, source } = readingTarget(req);
    return readingContext(req)
      ? { entry: entry ?? null, base: position(scope, source, entry) }
      : (entry ?? null);
  });
  app.post('/api/studio/reading', async (req) => {
    const { title, progress, quote, page, pages, sourceVersion, base } = z
      .strictObject({
        title: z.string().trim().min(1).max(120),
        progress: readingSchema.shape.progress,
        page: readingSchema.shape.page,
        pages: readingSchema.shape.pages,
        sourceVersion: readingSchema.shape.sourceVersion,
        base: readingBase.optional(),
        quote: readingSchema.shape.quotes.element
          .extend({
            text: z
              .string()
              .min(1)
              .max(16384)
              .refine((s) => !!s.trim()),
          })
          .optional(),
      })
      .parse(req.body);
    const context = readingContext(req);
    if (context && !base) throw new HttpError(400, '请重新载入阅读位置后再保存');
    if ((page === undefined) !== (pages === undefined) || (page && pages && page > pages))
      throw new HttpError(400, '阅读页码超出文档范围');
    return db
      .transaction(() => {
        const { entry, source, scope, data, version } = readingTarget(req);
        if (base && (base.scope !== scope || (base.id && base.id !== entry?.id)))
          throw new HttpError(409, '工作台或阅读条目已切换，请重新载入后核对');
        const stale = !!base && base.token !== position(scope, source, entry).token;
        const preserve = stale && !!entry;
        if (stale && (!quote || !entry))
          throw new HttpError(409, '其他页面已更新阅读位置，请核对最新进度');
        if (!entry && data.reading.length >= 2000)
          throw new HttpError(413, '阅读列表已满，请先整理');
        const next: ReadingEntry = entry ?? {
          id: randomUUID(),
          source,
          name: title,
          progress,
          quotes: [],
        };
        const before = entry ? JSON.stringify(entry) : '';
        if (!entry) data.reading.unshift(next);
        if (!preserve) {
          if (page || progress !== next.progress) {
            next.page = page;
            next.pages = pages;
          }
          next.progress = progress;
          if (sourceVersion) next.sourceVersion = sourceVersion;
        }
        if (
          quote &&
          !next.quotes.some(
            (q) =>
              q.text === quote.text &&
              q.line === quote.line &&
              q.comment === quote.comment &&
              (q.start === undefined || quote.start === undefined || q.start === quote.start) &&
              (!q.sourceVersion || !quote.sourceVersion || q.sourceVersion === quote.sourceVersion),
          )
        ) {
          if (next.quotes.length >= 500) throw new HttpError(413, '这项资料已达到 500 条摘录');
          next.quotes.push(quote);
        }
        const response = context
          ? { entry: next, base: position(scope, source, next), preserved: preserve }
          : next;
        if (before === JSON.stringify(next)) return response;
        const payload = JSON.stringify(studioSchema.parse(data));
        if (Buffer.byteLength(payload) > studioLimit)
          throw new HttpError(413, '工作台已满，请整理摘录');
        db.prepare('INSERT OR REPLACE INTO personal_studio VALUES (?,?,?)').run(
          scope,
          version + 1,
          payload,
        );
        return response;
      })
      .immediate();
  });
  let recognizing = false;
  app.post('/api/studio/ocr', { bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    getScope(req);
    if (recognizing) throw new HttpError(409, '请等待当前图片识别完成');
    const body = z.strictObject({ png: z.string().max(11200000) }).parse(req.body);
    recognizing = true;
    try {
      const text = await recognizeImage(Buffer.from(body.png, 'base64'));
      if (text === undefined)
        throw new HttpError(503, '本机 OCR 未就绪或识别超时，请检查 Tesseract 和语言数据');
      return { text };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, '无法识别该图片，请缩小尺寸或更换图片');
    } finally {
      recognizing = false;
    }
  });
  app.get('/api/studio/shares', async (req) => {
    getScope(req);
    return db
      .prepare(
        'SELECT n.id,n.path,s.permission,s.expires_at AS expires FROM notes n JOIN shares s ON s.note_id=n.id WHERE n.active=1 AND s.enabled=1 AND (s.expires_at IS NULL OR s.expires_at>?) ORDER BY n.path',
      )
      .all(Date.now());
  });
}
