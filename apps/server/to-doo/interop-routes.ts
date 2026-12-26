import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ToDooInterop } from '../../../packages/core/to-doo/interop.js';
import { HttpError } from '../../../packages/core/errors.js';
import { TO_DOO_INLINE_JSON_MAX_BYTES, TO_DOO_JSON_FILE_MAX_BYTES, TO_DOO_JSON_UPLOAD_CHUNK_BYTES, TO_DOO_TEXT_IMPORT_MAX_BYTES } from '../../../shared/to-doo-contracts.js';

const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);
const source = z
  .object({
    name: z.string().min(1).max(256),
    sourceId: id.optional(),
    url: z.string().max(8192),
    headers: z.record(z.string(), z.string().max(8192)).optional(),
  })
  .strict();
const mergeMode = z.enum(['skip', 'copy', 'update']).optional();
function previewForOwner({ package: _package, ...preview }: ReturnType<ToDooInterop['previewImport']>) {
  return preview;
}
function uploadOwner(req: FastifyRequest) {
  const owner = (req as FastifyRequest & { ownerId?: string }).ownerId;
  if (!owner) throw new HttpError(401, '请登录后导入');
  return owner;
}
export function registerToDooInteropRoutes(app: FastifyInstance, getInterop: () => ToDooInterop) {
  app.get('/api/to-doo/export', (req) => {
    const query = z
      .object({
        format: z.enum(['json', 'ics']).default('json'),
        from: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        to: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional(),
        listIds: z.string().max(4096).optional(),
        mode: z.enum(['events', 'todos']).optional(),
        includeDescription: z.enum(['true', 'false']).optional(),
      })
      .strict()
      .parse(req.query);
    if (query.format === 'json')
      return {
        content: getInterop().exportJson(),
        filename: 'to-doo.json',
        contentType: 'application/json',
      };
    return {
      content: getInterop().exportIcs({
        from: query.from,
        to: query.to,
        listIds: query.listIds?.split(',').filter(Boolean),
        mode: query.mode,
        includeDescription: query.includeDescription === 'true',
      }),
      filename: 'to-doo.ics',
      contentType: 'text/calendar;charset=utf-8',
    };
  });
  app.post('/api/to-doo/import/preview', { bodyLimit: 72 * 1024 * 1024 }, (req) => {
    const input = z
      .object({
        format: z.enum(['json', 'ics', 'csv']),
        content: z.string().max(TO_DOO_INLINE_JSON_MAX_BYTES),
        sourceId: id.optional(),
        name: z.string().max(256).optional(),
        timeZone: z.string().max(128).optional(),
        mapping: z.record(z.string(), z.string().max(256)).optional(),
        target: z.enum(['calendar', 'tasks']).optional(),
        listId: id.nullable().optional(),
        mergeMode,
      })
      .strict()
      .parse(req.body);
    const limit = input.format === 'json' ? TO_DOO_INLINE_JSON_MAX_BYTES : TO_DOO_TEXT_IMPORT_MAX_BYTES;
    if (Buffer.byteLength(input.content) > limit)
      throw new HttpError(413, `内容不能超过 ${limit / 1024 ** 2} MiB。较大的 JSON 请选择文件导入。`);
    return previewForOwner(getInterop().previewImport(input));
  });
  app.post<{ Params: { id: string } }>('/api/to-doo/import/json-upload/:id/chunk',
    { bodyLimit: TO_DOO_JSON_UPLOAD_CHUNK_BYTES + 8192 }, async req => {
    const owner = uploadOwner(req), uploadId = id.parse(req.params.id);
    const { total, offset } = z.object({
      total: z.coerce.number().int().min(1).max(TO_DOO_JSON_FILE_MAX_BYTES),
      offset: z.coerce.number().int().min(0).max(TO_DOO_JSON_FILE_MAX_BYTES),
    }).strict().parse(req.query);
    let bytes: Buffer | undefined;
    for await (const part of req.parts({ limits: { files: 1, fields: 0, parts: 1, fileSize: TO_DOO_JSON_UPLOAD_CHUNK_BYTES + 1 } })) {
      if (part.type !== 'file' || part.fieldname !== 'file' || bytes)
        throw new HttpError(400, '请选择一个 To Doo JSON 文件分片');
      bytes = await part.toBuffer();
      if (part.file.truncated || bytes.length > TO_DOO_JSON_UPLOAD_CHUNK_BYTES)
        throw new HttpError(413, 'To Doo JSON 分片过大');
    }
    if (!bytes) throw new HttpError(400, '请选择一个 To Doo JSON 文件分片');
    return getInterop().stageJsonChunk(owner, uploadId, total, offset, bytes);
  });
  app.post<{ Params: { id: string } }>('/api/to-doo/import/json-upload/:id/preview', req => {
    const options = z.object({
      name: z.string().max(256).optional(),
      mergeMode,
      encoding: z.enum(['utf-8', 'gb18030', 'utf-16le']).default('utf-8'),
    }).strict().parse(req.body);
    return previewForOwner(getInterop().previewJsonUpload(uploadOwner(req), id.parse(req.params.id), options));
  });
  app.post('/api/to-doo/import/apply', (req) =>
    getInterop().applyImport(z.object({ previewId: id, requestId: id }).strict().parse(req.body)),
  );
  app.get<{ Params: { id: string } }>('/api/to-doo/import/:id/status', (req) =>
    getInterop().importStatus(id.parse(req.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/to-doo/import/:id/cancel', (req) =>
    getInterop().cancelImport(id.parse(req.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/to-doo/import/:id/resume', (req) =>
    getInterop().resumeImport(id.parse(req.params.id)),
  );
  app.get('/api/to-doo/calendars/feeds', () => getInterop().feeds());
  app.post('/api/to-doo/calendars/feeds', (req) =>
    getInterop().createFeed(
      z
        .object({
          name: z.string().min(1).max(256),
          listIds: z.array(id).max(1000).optional(),
          includeDescription: z.boolean().optional(),
        })
        .strict()
        .parse(req.body),
    ),
  );
  app.delete<{ Params: { id: string } }>('/api/to-doo/calendars/feeds/:id', (req) =>
    getInterop().revokeFeed(id.parse(req.params.id)),
  );
  app.get('/api/to-doo/calendars/connections', () => getInterop().connections());
  app.post('/api/to-doo/calendars/connect', (req) =>
    getInterop().connectCalendar(source.parse(req.body)),
  );
  app.post<{ Params: { id: string } }>('/api/to-doo/calendars/:id/refresh', (req) =>
    getInterop().refreshCalendar(id.parse(req.params.id)),
  );
  app.post<{ Params: { id: string } }>('/api/to-doo/calendars/:id/pause', (req) =>
    getInterop().pauseCalendar(
      id.parse(req.params.id),
      z.object({ paused: z.boolean() }).strict().parse(req.body).paused,
    ),
  );
  app.delete<{ Params: { id: string } }>('/api/to-doo/calendars/:id/connection', (req) =>
    getInterop().disconnectCalendar(id.parse(req.params.id)),
  );
  // The host must exempt only this exact read-only path from owner-session auth.
  // Tokens are independently hashed, revoked locally, and never accepted by task APIs.
  app.get<{ Params: { token: string } }>('/to-doo/feed/:token.ics', (req, reply) => {
    return reply
      .type('text/calendar;charset=utf-8')
      .header('Cache-Control', 'private, no-store')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .send(getInterop().readFeed(req.params.token));
  });
}
