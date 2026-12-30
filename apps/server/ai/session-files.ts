import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync, readFileSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { validateOfficeFile } from '../../../packages/core/office/formats.js';
import type { SessionFile } from '../../../shared/assistant-records.js';

const MB = 1024 * 1024;
const pathSchema = z.object({ thread: z.uuid(), file: z.uuid().optional() });
const fingerprint = (body: Buffer) => createHash('sha256').update(body).digest('hex');
function check(name: string, data: Buffer) {
  const ext = name.split('.').at(-1)?.toLowerCase();
  if (!ext || !data.length || name.length > 240 || /[\\/\x00-\x1f]/.test(name))
    fail(400, 'AI_FILE', '文件名或内容无效');
  if (ext === 'pdf') {
    if (
      !data.subarray(0, 8).toString().startsWith('%PDF-') ||
      !data.subarray(-2048).includes('%%EOF')
    )
      fail(400, 'AI_FILE', 'PDF 内容不完整');
  } else if (ext === 'xlsx' || ext === 'docx' || ext === 'pptx') validateOfficeFile(data, ext);
  else if (['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
    if (data.length > 12 * MB) fail(413, 'AI_FILE', '图片不能超过 12 MiB');
    const ok =
      ext === 'png'
        ? data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        : ext === 'webp'
          ? data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
          : data.subarray(0, 3).toString('hex') === 'ffd8ff';
    if (!ok) fail(400, 'AI_FILE', '图片格式不符');
  } else if (['csv', 'md', 'markdown', 'txt'].includes(ext)) {
    if (data.length > 2 * MB || data.includes(0))
      fail(400, 'AI_FILE', '请使用 2 MiB 以内的 UTF-8 文本');
    try {
      new TextDecoder('utf8', { fatal: true }).decode(data);
    } catch {
      fail(400, 'AI_FILE', '请使用 UTF-8 文本');
    }
  } else fail(400, 'AI_FILE', '暂存不支持此格式');
}
export function sessionFiles(
  app: FastifyInstance,
  db: AppDatabase,
  owner: (req: FastifyRequest) => string,
  scope: (user: string) => string,
) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS ai_session_files(id TEXT PRIMARY KEY,owner TEXT NOT NULL,scope TEXT NOT NULL,thread TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,hash TEXT NOT NULL,expires INTEGER NOT NULL,page INTEGER NOT NULL);CREATE INDEX IF NOT EXISTS ai_session_expiry ON ai_session_files(expires)',
  );
  const dir = join(dirname(db.name), 'assistant-temporary');
  const path = (id: string) => join(dir, z.uuid().parse(id));
  const allowed = db.prepare(
    "SELECT 1 FROM ai_thread_libraries l WHERE owner=? AND scope=? AND thread=? AND NOT EXISTS(SELECT 1 FROM ai_turns t WHERE t.owner=l.owner AND t.thread=l.thread AND json_type(t.data,'$.project')='object')",
  );
  function authorize(req: FastifyRequest) {
    const user = owner(req),
      binding = scope(user),
      { thread, file } = pathSchema.parse(req.params);
    if (!allowed.get(user, binding, thread))
      fail(404, 'AI_THREAD', '请打开当前知识库的普通非项目会话');
    return { user, binding, thread, file };
  }
  function remove(id: string) {
    try {
      unlinkSync(path(id));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    db.prepare('DELETE FROM ai_session_files WHERE id=?').run(id);
  }
  function sweep() {
    const ids = db
      .prepare(
        'SELECT f.id FROM ai_session_files f WHERE expires<=? OR NOT EXISTS(SELECT 1 FROM ai_thread_libraries l WHERE l.owner=f.owner AND l.scope=f.scope AND l.thread=f.thread)',
      )
      .pluck()
      .all(Date.now()) as string[];
    for (const id of ids) remove(id);
  }
  const url = '/api/ai/conversations/:thread/files';
  function list(req: FastifyRequest) {
    const { user, binding, thread } = authorize(req);
    return db
      .prepare(
        'SELECT id,name,hash,size,expires,page FROM ai_session_files WHERE owner=? AND scope=? AND thread=? AND expires>? ORDER BY expires',
      )
      .all(user, binding, thread, Date.now()) as SessionFile[];
  }
  app.get(url, (req, reply) => reply.header('Cache-Control', 'private, no-store').send(list(req)));
  app.post(
    url,
    { bodyLimit: 32 * MB + 8192, config: { rateLimit: { max: 16, timeWindow: '1 minute' } } },
    async (req) => {
      const start = authorize(req);
      const { page } = z
        .object({ page: z.coerce.number().int().positive().max(1000000).default(1) })
        .parse(req.query);
      const part = await req.file({ limits: { files: 1, fields: 0, fileSize: 32 * MB + 1 } });
      if (!part || part.fieldname !== 'file') fail(400, 'AI_FILE', '请选择文件');
      const data = await part.toBuffer();
      if (data.length > 32 * MB || part.file.truncated) fail(413, 'AI_FILE', '文件超过 32 MiB');
      const { user, binding, thread } = authorize(req);
      if (binding !== start.binding || user !== start.user)
        fail(409, 'AI_SCOPE', '账号或知识库已变化');
      const name = part.filename;
      check(name, data);
      sweep();
      const files = list(req),
        hash = fingerprint(data);
      const old = files.find((f) => f.hash === hash);
      if (old) return old;
      const total = db
        .prepare('SELECT coalesce(sum(size),0) FROM ai_session_files WHERE owner=?')
        .pluck()
        .get(user) as number;
      if (
        files.length >= 8 ||
        files.reduce((n, v) => n + v.size, data.length) > 48 * MB ||
        total + data.length > 256 * MB
      )
        fail(413, 'AI_LIMIT', '暂存空间不足。单会话 8 份、48 MiB，账号合计 256 MiB。');
      const id = randomUUID(),
        expires = Date.now() + 86400000;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) fail(409, 'AI_FILE', '暂存区不可用');
      // A zero-expiry staging row also covers crashes before the write completes.
      db.prepare('INSERT INTO ai_session_files VALUES(?,?,?,?,?,?,?,0,?)').run(
        id,
        user,
        binding,
        thread,
        name,
        data.length,
        hash,
        page,
      );
      try {
        writeFileSync(path(id), data, { mode: 0o600, flag: 'wx' });
        db.prepare('UPDATE ai_session_files SET expires=? WHERE id=?').run(expires, id);
      } catch (e) {
        remove(id);
        throw e;
      }
      return { id, name, hash, size: data.length, expires, page };
    },
  );
  function requireFile(req: FastifyRequest) {
    const { file } = authorize(req);
    const found = list(req).find((v) => v.id === file);
    if (!found) fail(410, 'AI_FILE_EXPIRED', '文件已过期或清除，请重新选择');
    return found;
  }
  app.get(url + '/:file', (req, reply) => {
    const f = requireFile(req);
    const stat = lstatSync(path(f.id), { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size !== f.size)
      fail(410, 'AI_FILE_EXPIRED', '原文件不可用，请重新选择');
    const data = readFileSync(path(f.id));
    if (fingerprint(data) !== f.hash) fail(409, 'AI_FILE', '文件已变化，请重新选择');
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('Content-Disposition', 'attachment')
      .header('X-Content-Type-Options', 'nosniff')
      .type('application/octet-stream')
      .send(data);
  });
  app.delete(url + '/:file', (req) => {
    remove(requireFile(req).id);
    return { ok: true };
  });
  return sweep;
}
