import type { FastifyInstance, onSendHookHandler } from 'fastify';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { createToDooService } from '../../../packages/core/to-doo/service.js';
import { z } from 'zod';
import {
  toDooEntitySchemas,
  TO_DOO_COLLECTIONS,
  type ToDooEntity,
  type ToDooCommandResult,
  toDooFilterSchema,
  toDooDate,
  toDooId,
  toDooFocusQuerySchema,
  toDooReminderStateSchema,
} from '../../../shared/to-doo-contracts.js';
import { outcomeNoteInput, type createOutcomeNoteService } from './outcome-note.js';
import { HttpError } from '../../../packages/core/errors.js';

export type ToDooService = ReturnType<typeof createToDooService>;

const compress = promisify(gzip);
// Only encode large JSON pages for the owner UI. Leave other clients and
// already encoded responses alone, including clients that opt out via q=0.
const compressWorkspace: onSendHookHandler = async (req, reply, payload) => {
  if (reply.statusCode !== 200 || typeof payload !== 'string' || payload.length < 8192 ||
      reply.hasHeader('content-encoding')) return payload;
  const workspace = req.method === 'GET'
    ? (req.query as { workspace?: string }).workspace === '1'
    : req.body && typeof req.body === 'object' && 'workspace' in req.body;
  if (!workspace) return payload;
  reply.header('Vary', 'Accept-Encoding');
  const accepts = req.headers['accept-encoding']?.split(',').some(part =>
    /^gzip(?:\s*;\s*q=(?:1(?:\.0+)?|0?\.\d*[1-9]\d*))?$/i.test(part.trim()));
  if (!accepts) return payload;
  const body = await compress(payload, { level: 4 });
  reply.header('Content-Encoding', 'gzip').header('Content-Length', body.length);
  return body;
};

// The scope describes the response, not the mutation. Strip it before the
// command is fingerprinted so a retry can safely resume in a different view.
const windowSizes = z.partialRecord(
  z.enum(Object.keys(TO_DOO_COLLECTIONS) as [keyof typeof TO_DOO_COLLECTIONS]),
  z.number().int().min(1).max(10000),
).refine(sizes => Object.values(sizes).reduce<number>((sum, n) => sum + (n ?? 0), 0) <= 30000);
const workspaceWrite = z.object({
  datasetId: toDooId,
  version: toDooId,
  requireLeaf: z.boolean().optional(),
  windowSizes: windowSizes.optional(),
  query: z.object({
    view: z.enum(['tasks', 'board', 'matrix', 'timeline', 'calendar', 'overview', 'focus']),
    limit: z.number().int().min(1).max(500),
    from: toDooDate.optional(),
    to: toDooDate.optional(),
    filter: toDooFilterSchema.optional(),
    listIds: z.array(toDooId).max(1000).optional(),
  }).strict().refine(q => (!q.from && !q.to) || !!(q.from && q.to && q.from <= q.to)),
}).strict();

function workspaceReply(service: ToDooService, result: ToDooCommandResult, baseVersion?: string) {
  const snapshot = result.snapshot, page = snapshot.workspace;
  if (!page) return result;
  snapshot.tasks.push(...(page.relatedTasks ?? []));
  delete page.relatedTasks;
  page.window = {};
  const current = result.preview && result.transactionId === null
    ? snapshot.version === baseVersion
    : snapshot.version === result.transactionId;
  if (!result.replayed && current) page.baseVersion = baseVersion;
  for (const kind of Object.keys(TO_DOO_COLLECTIONS) as (keyof typeof TO_DOO_COLLECTIONS)[]) {
    const collection = TO_DOO_COLLECTIONS[kind];
    const rows: ToDooEntity[] = snapshot[collection];
    if (rows.length) page.window[collection] = rows.map(row => row.id);
    const changed = new Set(result.changed.filter(row => row.kind === kind).map(row => row.id));
    const send = page.baseVersion ? rows.filter(row => changed.has(row.id)) : rows;
    for (const row of send) changed.delete(row.id);
    // A move, delete or completion may have taken the row out of this page.
    for (const id of changed) {
      const row = service.getEntity(kind, id);
      if (row) send.push(row);
    }
    (snapshot[collection] as ToDooEntity[]) = send;
  }
  return result;
}

/** The host's API hook enforces owner session, maintenance, Origin and CSRF. */
export function registerToDooRoutes(
  app: FastifyInstance,
  getService: () => ToDooService,
  getOutcome?: () => ReturnType<typeof createOutcomeNoteService>,
) {
  app.get('/api/to-doo/settings', async () =>
    toDooEntitySchemas.settings.parse(getService().getEntity('settings', 'settings')),
  );
  app.get('/api/to-doo/focus/history', async (req) => {
    const raw = z
      .object({
        ids: z.string().max(8192).optional(),
        from: toDooDate.optional(),
        to: toDooDate.optional(),
        topicId: toDooId.optional(),
        unassigned: z.enum(['true', 'false']).optional(),
        trendPeriod: z.enum(['week', 'month', 'year']).optional(),
        trendDate: toDooDate.optional(),
        cursor: z.string().max(2048).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        listIds: z.string().max(8192).optional(),
      })
      .strict()
      .parse(req.query);
    const input = toDooFocusQuerySchema.parse({
      ...raw,
      ids:
        raw.ids === undefined
          ? undefined
          : z.array(toDooId).max(50).parse(raw.ids.split(',').filter(Boolean)),
      unassigned: raw.unassigned === 'true',
      listIds: raw.listIds
        ? z.array(toDooId).max(1000).parse(raw.listIds.split(',').filter(Boolean))
        : undefined,
    });
    return getService().focusHistory(input);
  });
  app.get('/api/to-doo/state', { onSend: compressWorkspace }, async (req) => {
    const query = z
      .object({
        workspace: z.literal('1').optional(),
        windowSizes: z.string().max(1500).optional(),
        cached: z.string().max(320).optional(),
        kind: z
          .enum(
            Object.keys(toDooEntitySchemas) as [
              keyof typeof toDooEntitySchemas,
              ...Array<keyof typeof toDooEntitySchemas>,
            ],
          )
          .optional(),
        kinds: z.string().max(1000).optional(),
        ids: z.string().max(8192).optional(),
        listIds: z.string().max(8192).optional(),
        taskIds: z.string().max(8192).optional(),
        includeTree: z.enum(['true', 'false']).optional(),
        view: z.string().max(80).optional(),
        sort: z.literal('recent').optional(),
        raisedOnly: z.enum(['true', 'false']).optional(),
        reminderStates: z.string().max(200).optional(),
        from: toDooDate.optional(),
        to: toDooDate.optional(),
        cursor: z.string().max(2048).optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
        filter: z.string().max(8192).optional(),
      })
      .strict()
      .parse(req.query);
    const kinds = query.kinds
      ?.split(',')
      .filter(Boolean)
      .map((kind) => {
        if (!Object.hasOwn(toDooEntitySchemas, kind)) throw new HttpError(400, '内容类别无效');
        return kind as keyof typeof toDooEntitySchemas;
      });
    const ids = (value?: string) =>
      value ? z.array(toDooId).max(1000).parse(value.split(',').filter(Boolean)) : undefined;
    let filter;
    if (query.filter) {
      let value: unknown;
      try {
        value = JSON.parse(query.filter);
      } catch {
        throw new HttpError(400, '筛选条件格式无效');
      }
      filter = toDooFilterSchema.parse(value);
    }
    const { workspace, cached, windowSizes: rawSizes, ...scope } = query;
    let sizes;
    if (rawSizes !== undefined) {
      if (!workspace || query.cursor || query.kind) throw new HttpError(400, '任务窗口范围无效');
      try { sizes = windowSizes.parse(JSON.parse(rawSizes)); }
      catch { throw new HttpError(400, '任务窗口范围无效'); }
    }
    const service = getService();
    if (workspace && cached && service.getVersion?.() === cached) return { unchanged: true };
    return service.snapshot({
      ...scope,
      windowSizes: sizes,
      kinds,
      ids: ids(query.ids),
      listIds: ids(query.listIds),
      taskIds: ids(query.taskIds),
      includeTree: query.includeTree === 'true',
      raisedOnly: query.raisedOnly === undefined ? undefined : query.raisedOnly === 'true',
      reminderStates:
        query.reminderStates === undefined
          ? undefined
          : z
              .array(toDooReminderStateSchema)
              .max(5)
              .parse(query.reminderStates.split(',').filter(Boolean)),
      filter,
    }, !!workspace);
  });
  app.post('/api/to-doo/commands', { bodyLimit: 4 * 1024 ** 2, onSend: compressWorkspace }, async (req) => {
    const service = getService();
    if (!req.body || typeof req.body !== 'object' || !('workspace' in req.body))
      return service.command(req.body);
    const { workspace, ...command } = req.body;
    const scope = workspaceWrite.parse(workspace);
    const version = service.getVersion?.();
    if (version && JSON.parse(version)[0] !== scope.datasetId)
      throw new HttpError(409, '资料库已变化，请刷新后重试');
    const unchanged = version === JSON.stringify([scope.datasetId, scope.version]);
    // GET parsing defaults includeTree to false, which is part of the cursor fingerprint.
    const result = service.command(command, { workspace: {
      query: { ...scope.query, includeTree: false, windowSizes: scope.windowSizes }, requireLeaf: scope.requireLeaf,
    } });
    return workspaceReply(service, result, unchanged ? scope.version : undefined);
  });
  if (getOutcome)
    app.post('/api/to-doo/outcome-note', { bodyLimit: 256 * 1024 }, (req) =>
      getOutcome().create(outcomeNoteInput.parse(req.body)),
    );
}
