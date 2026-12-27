import { rememberDesign } from './tool-presentation.js';
import { registerPersonalTools, changeDesign, designRevision } from './personal-tools.js';
import { studioLimit } from '../../../shared/studio-integrity.js';
import { publicationScope } from './publication-scope.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../../../packages/core/errors.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { studioSchema, type MiniField } from '../../../shared/studio.js';
import {
  analysisMaxLength,
  appearanceOnly,
  applies,
  flowSteps,
  formFields,
  formIssue,
  formRecord,
  lightSchema,
  tableSignature,
  targetTable,
  type FlowStepResult,
  type LightSpec,
  type LightStep,
} from '../../../shared/light-apps.js';
import { enumValues } from '../../../shared/mini-fields.js';
import type { FormOverview } from '../../../shared/publication-overview.js';

export type LightActions = {
  note: (requestId: string, fileName: string, content: string) => { id: string };
  task: (requestId: string, title: string) => { ids: string[] };
};
type AppRow = {
  id: string;
  scope: string;
  version: number;
  data: string;
  signature: string;
  secret: string;
};
type StepEvent = {
  id: string;
  scope: string;
  app: string;
  row: string;
  title: string;
  steps: string;
  done: string;
  version: number;
  destination: string;
};
type StepOutput = Extract<FlowStepResult, { ok: true }>;
type Approval = {
  event: string;
  step: string;
  status: 'pending' | 'done' | 'failed';
  until: number;
  result: string;
};
type Mode = 'published' | 'hook' | 'sandboxAppend';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const unavailable = () => new HttpError(404, '应用未发布或字段已变更');
const limit = { bodyLimit: 128000, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
const inputSchema = z.strictObject({
  version: z.int().positive(),
  requestId: z.uuid(),
  values: z.record(z.uuid(), z.string().max(4096)),
});
const stepSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  step: z.enum(flowSteps),
  analysis: z
    .strictObject({
      text: z.string().trim().min(1).max(analysisMaxLength),
      confirmed: z.literal(true),
    })
    .optional(),
  requestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/)
    .optional(),
});
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const escapeMarkdown = (s: string) => s.replace(/[\\`*_~\[\]<>#!&$]/g, '\\$&');

function endpoint() {
  try {
    const url = new URL(process.env.DOOKNOW_WEBHOOK_URL || '');
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}
function bodyOf(req: FastifyRequest, origin: string) {
  if (req.headers.origin !== origin || typeof req.body !== 'string')
    throw new HttpError(403, '仅允许站内提交');
  const fields = new URLSearchParams(req.body);
  if (fields.size > 42 || new Set(fields.keys()).size !== fields.size)
    throw new HttpError(400, '存在重复或过多字段');
  const { requestId, version, ...values } = Object.fromEntries(fields);
  if (!version || !/^\d+$/.test(version)) throw new HttpError(400, '请重新打开表单');
  return { requestId, version: Number(version), values };
}
function publicForm(fields: MiniField[], title: string, version: number) {
  const controls = fields.map((f) => {
    const attrs = ' name="' + f.id + '" ' + (f.required ? 'required' : '');
    const caption = '<label>' + escape(f.name) + (f.required ? ' *' : '');
    if (f.kind === '枚举') {
      return (
        caption +
        '<select' +
        attrs +
        '><option value="">请选择</option>' +
        enumValues(f)
          .map((v) => '<option>' + escape(v) + '</option>')
          .join('') +
        '</select></label>'
      );
    }
    const type =
      f.kind === '日期'
        ? 'date'
        : f.kind === '网址'
          ? 'url'
          : ['数字', '进度', '评分'].includes(f.kind)
            ? 'number'
            : 'text';
    const range =
      f.kind === '评分'
        ? ' step="1" min="1" max="5"'
        : f.kind === '进度'
          ? ' step="any" min="0" max="100"'
          : type === 'number'
            ? ' step="any"'
            : '';
    return caption + '<input maxlength="4096" type="' + type + '"' + range + attrs + '></label>';
  });
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escape(title) +
    '</title>' +
    '<style>body{max-width:520px;margin:5vh auto;font:17px/1.6 system-ui;padding:20px;color:#203850}input,select,button{font:inherit;display:block;padding:10px;margin:6px 0 20px;box-sizing:border-box;width:100%;border-radius:8px;border:1px solid #afbfca}button{color:white;background:#206459;cursor:pointer}p{font-size:14px;color:#64758a}</style><h1>' +
    escape(title) +
    '</h1><p>星号为必填项。提交给表单创建者后，其他访客看不到你的记录。</p>' +
    '<form method="post"><input type="hidden" name="requestId" value="' +
    randomUUID() +
    '"><input type="hidden" name="version" value="' +
    version +
    '">' +
    controls.join('') +
    '<button>提交</button></form></html>'
  );
}
async function dispatch(
  event: StepEvent,
  step: Exclude<LightStep, 'AI 分析'>,
  actions?: LightActions,
): Promise<StepOutput> {
  // Event IDs and the frozen step order are authoritative, never the request payload.
  const title = event.title + ' · 新记录 ' + event.row;
  if (step === '任务') {
    if (!actions) throw new HttpError(409, '任务服务不可用');
    const task = actions.task('form-task-' + event.id, title);
    return { ok: true, taskId: task.ids[0] };
  }
  if (step === '笔记') {
    if (!actions) throw new HttpError(409, '笔记服务不可用');
    const note = actions.note(
      'form-note-' + event.id,
      '表单记录-' + event.row + '.md',
      escapeMarkdown(title),
    );
    return { ok: true, noteId: note.id };
  }
  if (step === 'Webhook') {
    const url = endpoint();
    if (!url || digest(url.href) !== event.destination)
      throw new HttpError(409, '投递地址未配置或已变更，已暂停此次投递');
    const authorization = process.env.DOOKNOW_WEBHOOK_AUTHORIZATION;
    try {
      const response = await fetch(url.href, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': event.id,
          ...(authorization ? { authorization } : {}),
        },
        body: JSON.stringify({ event: event.id, app: event.app, row: event.row }),
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      });
      await response.body?.cancel();
      if (!response.ok) throw Error('rejected');
    } catch {
      throw new HttpError(409, '外部服务未确认接收，请核对接收端后以相同事件标识重试');
    }
  }
  return { ok: true };
}

export function registerLightApps(
  app: FastifyInstance,
  db: AppDatabase,
  scope: (req: FastifyRequest) => string,
  binding: () => string,
  origin: string,
  actions?: LightActions,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS light_app_grants(id TEXT PRIMARY KEY,stamp TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS light_forms(id TEXT PRIMARY KEY,scope TEXT,binding TEXT,version INTEGER,data TEXT,signature TEXT,secret TEXT);
 CREATE TABLE IF NOT EXISTS light_design_revisions(id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS light_event_cancellations(id TEXT PRIMARY KEY, scope TEXT NOT NULL, cancelledAt INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS light_events(id TEXT PRIMARY KEY,app TEXT,scope TEXT,at INTEGER,row TEXT,steps TEXT,title TEXT,done TEXT,receipt TEXT);
 CREATE TABLE IF NOT EXISTS light_event_policy(id TEXT PRIMARY KEY,version INTEGER NOT NULL,destination TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS light_step_receipts(scope TEXT NOT NULL,event TEXT NOT NULL,step TEXT NOT NULL,request TEXT NOT NULL,status TEXT NOT NULL,until INTEGER NOT NULL,result TEXT NOT NULL,PRIMARY KEY(scope,event,step),UNIQUE(scope,request));
 CREATE INDEX IF NOT EXISTS light_event_list ON light_events(scope,at DESC);
 CREATE INDEX IF NOT EXISTS light_app_list ON light_forms(scope);
 `);
  const authority = publicationScope(db, binding, origin);
  function enqueue(
    id: string,
    appId: string,
    key: string,
    record: string,
    spec: LightSpec,
    version: number,
    cells: Record<string, string>,
    fingerprint: string,
  ) {
    const steps = applies(spec.rule, cells) ? spec.rule.steps : [];
    db.prepare(
      'INSERT INTO light_events(id,app,scope,at,row,steps,title,done,receipt) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(id, appId, key, Date.now(), record, JSON.stringify(steps), spec.title, '[]', fingerprint);
    if (steps.length)
      db.prepare('INSERT INTO light_event_policy VALUES(?,?,?)').run(
        id,
        version,
        digest(endpoint()?.href || ''),
      );
    return steps.length;
  }
  registerPersonalTools(app, db, scope, authority, digest, enqueue);
  const studio = (key: string) => {
    const row = db.prepare('SELECT payload FROM personal_studio WHERE scope=?').pluck().get(key);
    if (typeof row !== 'string') throw unavailable();
    return studioSchema.parse(JSON.parse(row));
  };
  function describe(data: ReturnType<typeof studio>, spec: LightSpec) {
    try {
      const t = targetTable(data, spec),
        fields = formFields(t, spec);
      return { t, fields, signature: digest(tableSignature(t)) };
    } catch {
      throw unavailable();
    }
  }
  function getApp(id: string) {
    const epoch = authority();
    const row = db
      .prepare(
        'SELECT f.* FROM light_forms f JOIN light_app_grants g ON g.id=f.id AND g.stamp=? WHERE f.id=? AND f.binding=?',
      )
      .get(epoch.stamp, id, epoch.binding) as AppRow | undefined;
    if (!row) throw unavailable();
    return row;
  }
  function authorize(row: AppRow, kind: Mode, req?: FastifyRequest) {
    if (kind === 'hook') {
      const auth = req?.headers.authorization || '';
      if (
        !auth.startsWith('Bearer ') ||
        auth.length !== 71 ||
        !timingSafeEqual(Buffer.from(row.secret), Buffer.from(digest(auth.slice(7))))
      )
        throw unavailable();
    } else if (kind === 'sandboxAppend' && (!req || scope(req) !== row.scope)) throw unavailable();
    const spec = lightSchema.parse(JSON.parse(row.data));
    if (!spec[kind]) throw unavailable();
    const data = studio(row.scope),
      details = describe(data, spec);
    if (details.signature !== row.signature) throw unavailable();
    return { spec, data, ...details };
  }
  app.get('/api/studio/apps', async (req) => {
    const key = scope(req);
    const epoch = authority();
    const query = req.query as { summary?: string; overview?: string; event?: string };
    const summary = query.summary === '1';
    const offset = summary
      ? z.object({ offset: z.coerce.number().int().nonnegative().safe().default(0) }).parse(req.query).offset
      : 0;
    const apps = summary
      ? []
      : (db
          .prepare(
            'SELECT f.id,f.version,f.data,f.signature,g.stamp,r.revision FROM light_forms f LEFT JOIN light_app_grants g ON g.id=f.id LEFT JOIN light_design_revisions r ON r.id=f.id WHERE f.scope=? ORDER BY f.rowid DESC',
          )
          .all(key) as (AppRow & { stamp?: string; revision?: number })[]);
    const data = apps.length ? studio(key) : undefined;
    const items = apps.map((a) => {
      const spec = lightSchema.parse(JSON.parse(a.data));
      let changed = true;
      try {
        changed =
          a.stamp !== epoch.stamp || !data || describe(data, spec).signature !== a.signature;
      } catch {
        /* table removed */
      }
      if (changed) spec.published = spec.hook = spec.sandboxAppend = false;
      return {
        id: a.id,
        version: a.version,
        designVersion: a.revision ?? 0,
        spec,
        changed,
      };
    });
    if (!summary && query.overview === '1') {
      return {
        items: items.map(
          ({ id, spec, changed }): FormOverview => ({
            id,
            title: spec.title,
            published: spec.published,
            changed,
          }),
        ),
      };
    }
    const target = query.event && /^[a-f0-9]{64}$/.test(query.event) ? query.event : '';
    // Paused events stay visible to their owner, without granting a stale event the
    // ability to execute under a newer policy. A deep link takes precedence over the page cap.
    const events = db
      .prepare(
        `SELECT e.id,e.app,e.at,e.row,e.steps,e.title,e.done,
       CASE WHEN ?=1 THEN NULL ELSE r.result END AS analysisReceipt,
       CASE WHEN a.id IS NULL THEN '应用已移除' WHEN g.id IS NULL THEN '授权已变更'
            WHEN p.id IS NULL OR a.version<>p.version THEN '流程版本已变更' END AS paused
       FROM light_events e
       LEFT JOIN light_event_policy p ON p.id=e.id
       LEFT JOIN light_forms a ON a.id=e.app AND a.scope=e.scope AND a.binding=?
       LEFT JOIN light_app_grants g ON g.id=a.id AND g.stamp=?
       LEFT JOIN light_step_receipts r ON r.scope=e.scope AND r.event=e.id AND r.step='AI 分析' AND r.status='done'
       WHERE e.scope=? AND e.steps<>'[]'
        AND NOT EXISTS (SELECT 1 FROM light_event_cancellations x WHERE x.id=e.id AND x.scope=e.scope)
        AND ((g.id IS NOT NULL AND a.version=p.version) OR (?=0 AND e.steps<>e.done))
       ORDER BY (e.id=?) DESC,(e.steps=e.done),e.at DESC,e.id LIMIT ? OFFSET ?`,
      )
      .all(+summary, epoch.binding, epoch.stamp, key, +summary, target, summary ? 201 : 200, offset) as (StepEvent & {
      paused: string | null;
      analysisReceipt: string | null;
    })[];
    const byApp = new Map(items.map((item) => [item.id, item]));
    return {
      items,
      ...(summary && events.length > 200 && events[200].steps !== events[200].done ? { nextOffset: offset + 200 } : {}),
      events: events.slice(0, 200).map(({ analysisReceipt, paused, ...e }) => {
        const reason = paused || (byApp.get(e.app)?.changed ? '数据表或授权已变更' : undefined);
        return {
          ...e,
          paused: reason,
          steps: JSON.parse(e.steps),
          done: JSON.parse(e.done),
          analysis:
            !reason && analysisReceipt
              ? (JSON.parse(analysisReceipt) as StepOutput).analysis
              : undefined,
        };
      }),
      outgoing: !!endpoint(),
      receiver: endpoint()?.host || '',
    };
  });
  app.put('/api/studio/apps', async (req) => {
    const key = scope(req);
    const { id, version, designVersion, spec, expectedSchema } = z
      .strictObject({
        id: z.uuid(),
        version: z.int().nonnegative(),
        spec: lightSchema,
        designVersion: z.int().nonnegative().default(0),
        expectedSchema: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
      })
      .parse(req.body);
    return db
      .transaction(() => {
        const epoch = authority();
        const { signature, t } = describe(studio(key), spec);
        if (expectedSchema && expectedSchema !== signature)
          throw new HttpError(409, '目标字段已变化，请重新载入并核对授权');
        const issue = formIssue(t, spec);
        if (issue) throw new HttpError(400, issue);
        if (version && designRevision(db, id) !== designVersion)
          throw new HttpError(409, '工具设计已更新，请刷新后再保存');
        const previous = version
          ? (db
              .prepare(
                'SELECT f.*,g.stamp FROM light_forms f LEFT JOIN light_app_grants g ON g.id=f.id WHERE f.id=? AND f.scope=? AND f.binding=? AND f.version=?',
              )
              .get(id, key, epoch.binding, version) as (AppRow & { stamp?: string }) | undefined)
          : undefined;
        if (previous && previous.stamp === epoch.stamp && previous.signature === signature) {
          const prior = lightSchema.parse(JSON.parse(previous.data));
          if (prior.table === t.id) {
            rememberDesign(db, key, id, version, designVersion, prior, t, '修改前');
          }
          if (appearanceOnly(prior, spec)) {
            const revision = changeDesign(db, key, id, version, designVersion, spec);
            rememberDesign(db, key, id, version, revision, spec, t, '编辑设计');
            return { version, designVersion: revision, secret: '' };
          }
        }
        if (!version && db.prepare('SELECT 1 FROM light_events WHERE app=?').get(id))
          throw new HttpError(409, '该应用标识已有历史事件，请重新创建');
        if (spec.rule.steps.includes('Webhook') && !endpoint())
          throw new HttpError(400, '请先配置有效的 HTTPS 接收端');
        if (
          !version &&
          Number(db.prepare('SELECT COUNT(*) FROM light_forms WHERE scope=?').pluck().get(key)) >=
            100
        )
          throw new HttpError(413, '当前工作台已达到 100 个轻应用');
        const secret = spec.hook ? randomBytes(32).toString('hex') : '';
        const result =
          version === 0
            ? db
                .prepare('INSERT OR IGNORE INTO light_forms VALUES(?,?,?,1,?,?,?)')
                .run(id, key, binding(), JSON.stringify(spec), signature, digest(secret))
            : db
                .prepare(
                  'UPDATE light_forms SET version=version+1,data=?,signature=?,secret=? WHERE id=? AND scope=? AND version=? AND binding=?',
                )
                .run(JSON.stringify(spec), signature, digest(secret), id, key, version, binding());
        if (!result.changes) throw new HttpError(409, '应用已变更，重新载入后再试');
        db.prepare('INSERT OR REPLACE INTO light_app_grants(id,stamp) VALUES(?,?)').run(
          id,
          epoch.stamp,
        );
        db.prepare('DELETE FROM light_design_revisions WHERE id=?').run(id);
        rememberDesign(db, key, id, version + 1, 0, spec, t, version ? '重新授权后' : '创建工具');
        return { version: version + 1, designVersion: 0, secret };
      })
      .immediate();
  });
  app.delete<{ Params: { id: string } }>('/api/studio/apps/:id', async (req) => {
    const [version, revision] = (req.headers['if-match'] || '').split('.');
    if (Number(revision || 0) !== designRevision(db, req.params.id))
      throw new HttpError(409, '工具设计已更新，请先刷新');
    const result = db
      .prepare(
        'DELETE FROM light_forms WHERE id=? AND scope=? AND binding=? AND (? IS NULL OR version=?)',
      )
      .run(req.params.id, scope(req), binding(), version || null, version || null);
    if (!result.changes) throw new HttpError(409, '应用不存在或已更新，请刷新后核对');
    db.prepare('DELETE FROM light_app_grants WHERE id=?').run(req.params.id);
    db.prepare('DELETE FROM light_design_revisions WHERE id=?').run(req.params.id);
    return { ok: true };
  });
  app.get<{ Params: { id: string } }>('/blog/forms/:id', async (req, reply) => {
    const row = getApp(req.params.id);
    const { fields, spec } = authorize(row, 'published');
    return reply
      .header(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      )
      .header('Referrer-Policy', 'no-referrer')
      .type('text/html; charset=utf-8')
      .send(publicForm(fields, spec.title, row.version));
  });
  const routes: Record<Mode, string> = {
    published: '/blog/forms/:id',
    hook: '/api/public/hooks/:id',
    sandboxAppend: '/api/studio/apps/:id/append',
  };
  for (const mode of ['published', 'hook', 'sandboxAppend'] as const) {
    app.post<{ Params: { id: string } }>(routes[mode], limit, async (req, reply) => {
      const receipt = db
        .transaction(() => {
          const row = getApp(req.params.id);
          const { spec, data, t } = authorize(row, mode, req);
          const input = mode === 'published' ? bodyOf(req, origin) : req.body;
          const { requestId, version, values } = inputSchema.parse(input);
          if (version !== row.version) throw new HttpError(409, '表单已变更，请重新打开');
          const id = digest(JSON.stringify([row.scope, row.id, requestId]));
          const fingerprint = digest(
            JSON.stringify([
              mode,
              version,
              Object.entries(values).sort(([a], [b]) => a.localeCompare(b)),
            ]),
          );
          const existing = db
            .prepare('SELECT receipt FROM light_events WHERE id=?')
            .pluck()
            .get(id);
          if (existing) {
            if (existing !== fingerprint) throw new HttpError(409, '提交内容不一致');
            return id;
          }
          let cells;
          try {
            cells = formRecord(t, spec, values);
          } catch (e) {
            throw new HttpError(400, e instanceof Error ? e.message : '请检查字段和必填项');
          }
          const record = randomUUID();
          t.rows.push({ id: record, cells });
          const payload = JSON.stringify(data);
          if (t.rows.length > 10000 || Buffer.byteLength(payload) > studioLimit)
            throw new HttpError(413, '当前数据表容量不足');
          db.prepare('UPDATE personal_studio SET payload=?,version=version+1 WHERE scope=?').run(
            payload,
            row.scope,
          );
          enqueue(id, row.id, row.scope, record, spec, version, cells, fingerprint);
          return id;
        })
        .immediate();
      return mode === 'published'
        ? reply.type('text/plain; charset=utf-8').send('提交成功')
        : { ok: true, receipt };
    });
  }
  app.post('/api/studio/apps/cancel', async (req) => {
    const key = scope(req);
    const { id, done } = z
      .strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/), done: z.int().nonnegative() })
      .parse(req.body);
    return db
      .transaction(() => {
        const event = db
          .prepare('SELECT steps,done FROM light_events WHERE id=? AND scope=?')
          .get(id, key) as Pick<StepEvent, 'steps' | 'done'> | undefined;
        if (!event) throw unavailable();
        if (event.steps === event.done || JSON.parse(event.done).length !== done)
          throw new HttpError(409, '进度已变化，请刷新后核对');
        if (
          db
            .prepare(
              "SELECT 1 FROM light_step_receipts WHERE scope=? AND event=? AND status='pending' AND until>?",
            )
            .get(key, id, Date.now())
        )
          throw new HttpError(409, '步骤正在处理，请稍后核对');
        db.prepare(
          'INSERT OR IGNORE INTO light_event_cancellations(id,scope,cancelledAt) VALUES(?,?,?)',
        ).run(id, key, Date.now());
        return { ok: true };
      })
      .immediate();
  });
  app.post('/api/studio/apps/step', async (req) => {
    const key = scope(req);
    const { id, step, requestId, analysis } = stepSchema.parse(req.body);
    if (analysis && step !== 'AI 分析') throw new HttpError(400, '此步骤不能写入分析结果');
    const request = requestId || 'legacy-' + digest(id + step);
    const reserved = db
      .transaction(
        ():
          | { response: FlowStepResult }
          | { pending: StepEvent; step: Exclude<LightStep, 'AI 分析'> } => {
          const row = db
            .prepare(
              'SELECT e.*,p.version,p.destination FROM light_events e JOIN light_event_policy p ON p.id=e.id WHERE e.id=? AND e.scope=? AND NOT EXISTS (SELECT 1 FROM light_event_cancellations x WHERE x.id=e.id AND x.scope=e.scope)',
            )
            .get(id, key) as StepEvent | undefined;
          if (!row) throw unavailable();
          const config = getApp(row.app);
          if (config.scope !== key || config.version !== row.version) throw unavailable();
          const spec = lightSchema.parse(JSON.parse(config.data));
          const { t, signature } = describe(studio(key), spec);
          if (config.signature !== signature || !t.rows.some((r) => r.id === row.row))
            throw unavailable();
          const old = db
            .prepare(
              'SELECT event,step,status,until,result FROM light_step_receipts WHERE scope=? AND request=?',
            )
            .get(key, request) as Approval | undefined;
          if (old) {
            if (old.event !== id || old.step !== step)
              throw new HttpError(409, '步骤请求与之前的内容不一致');
            if (old.status === 'done') {
              if (!requestId) throw new HttpError(409, '此步骤已完成');
              const response = JSON.parse(old.result) as StepOutput;
              if (
                step === 'AI 分析' &&
                (!response.analysis || analysis?.text !== response.analysis)
              )
                throw new HttpError(409, '此步骤已处理，请刷新核对已保存的分析结果');
              return { response };
            }
            if (old.status === 'pending' && old.until > Date.now())
              throw new HttpError(409, '步骤正在处理，请稍后核对');
          }
          const done: string[] = JSON.parse(row.done),
            steps: string[] = JSON.parse(row.steps);
          if (steps[done.length] !== step)
            throw new HttpError(409, '请按顺序处理，已完成的操作不会重复执行');
          // Opening the assistant is a read-only preview. Only a reviewed result
          // can advance the event, atomically with the owner-only receipt below.
          if (step === 'AI 分析' && !analysis) {
            return {
              response: {
                ok: false,
                awaitingInput: true,
                question:
                  '请为这项表单事件列出后续处理建议。只使用当前输入的标题和记录标识。\n' +
                  row.title +
                  ' · 新记录 ' +
                  row.row,
              },
            };
          }
          const until = Date.now() + 120000;
          const reserved = old
            ? db
                .prepare(
                  "UPDATE light_step_receipts SET status='pending',until=? WHERE scope=? AND request=?",
                )
                .run(until, key, request)
            : db
                .prepare("INSERT OR IGNORE INTO light_step_receipts VALUES(?,?,?,?,'pending',?,'')")
                .run(key, id, step, request, until);
          if (!reserved.changes) throw new HttpError(409, '此步骤已有处理记录，请核对原请求');
          if (step === 'AI 分析') {
            const response: StepOutput = { ok: true, analysis: analysis!.text };
            db.prepare('UPDATE light_events SET done=? WHERE id=? AND scope=?').run(
              JSON.stringify([...done, step]),
              id,
              key,
            );
            db.prepare(
              "UPDATE light_step_receipts SET status='done',result=? WHERE scope=? AND request=?",
            ).run(JSON.stringify(response), key, request);
            return { response };
          }
          return { pending: row, step };
        },
      )
      .immediate();
    if ('response' in reserved) return reserved.response;
    const event = reserved.pending;
    try {
      const result = await dispatch(event, reserved.step, actions);
      db.transaction(() => {
        const moved = db
          .prepare('UPDATE light_events SET done=? WHERE id=? AND scope=? AND done=?')
          .run(JSON.stringify([...JSON.parse(event.done), step]), id, key, event.done);
        if (!moved.changes) throw new HttpError(409, '工作流已变更，请刷新');
        db.prepare(
          "UPDATE light_step_receipts SET status='done',result=? WHERE scope=? AND request=?",
        ).run(JSON.stringify(result), key, request);
      }).immediate();
      return result;
    } catch (error) {
      db.prepare(
        "UPDATE light_step_receipts SET status='failed',until=0 WHERE scope=? AND request=? AND status='pending'",
      ).run(key, request);
      throw error;
    }
  });
}
