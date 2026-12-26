import { reviewReferences } from './reference-review.js';
import { studioSchema } from '../../../shared/studio.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  createReadStream,
  createWriteStream,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isDooAssetPath } from '../../../shared/storage-paths.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError, text } from '../../../packages/core/errors.js';
import { safePath, validateRelative } from '../../../packages/core/files.js';
import { assertRoot } from '../../../packages/core/indexing/reconcile.js';
import { workspaceExclusive, workspaceWrite } from '../../../packages/core/workspace/gate.js';
import { isDocument } from '../../../shared/whiteboard.js';
import { portableResourceLimits } from '../../../shared/portable-resource-limits.js';
import type { AppConfig } from '../../../shared/contracts.js';
import type { NoteService } from '../../../packages/core/notes.js';
import { webPrincipal } from '../../../packages/core/knowledge/core.js';
import {
  beginOperation,
  completeOperation,
  existingResult,
} from '../../../packages/core/knowledge/operations.js';
import { syncDirectoryCatalog } from '../../../packages/core/organization/catalog.js';
import {
  prepareOrganization,
  revalidateManifest,
} from '../../../packages/core/organization/plan.js';
import {
  commitOrganization,
  stageOrganization,
} from '../../../packages/core/organization/journal.js';

const maxUploadBytes = portableResourceLimits.ordinaryFileBytes;

function validateFilePath(path: string) {
  validateRelative(path, 'asset');
  if (isDooAssetPath(path)) throw new HttpError(400, '路径不允许');
}

export function libraryFileDestination(root: string, folder: string, name: string) {
  const path = folder ? folder + '/' + name : name;
  validateFilePath(path);
  if (basename(path) !== name || isDocument(name)) throw new HttpError(400, '请输入普通文件名');
  return { path, file: safePath(root, path, 'asset', true) };
}

export function moveLibraryFile(source: string, target: string) {
  try {
    linkSync(source, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new HttpError(409, '目标位置已存在同名项目');
    if ((error as NodeJS.ErrnoException).code === 'EXDEV')
      throw new HttpError(409, '无法跨磁盘移动此文件');
    throw error;
  }
  try {
    unlinkSync(source);
  } catch (error) {
    unlinkSync(target);
    throw error;
  }
}

function archiveLibraryFile(db: AppDatabase, root: string, path: string, file: string) {
  const id = 'file-' + randomUUID();
  const name = basename(path);
  const archive = safePath(root, '90-Archive', 'folder', true);
  const trash = join(archive, '.trash');
  for (const directory of [archive, trash]) {
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (!lstatSync(directory).isDirectory()) throw new HttpError(409, '回收站目录不可用');
  }
  const directory = join(trash, id);
  mkdirSync(directory, { mode: 0o700 });
  try {
    db.prepare('INSERT INTO library_file_trash VALUES(?,?,?,?)').run(id, path, name, Date.now());
    renameSync(file, join(directory, name));
  } catch (error) {
    db.prepare('DELETE FROM library_file_trash WHERE id=?').run(id);
    rmdirSync(directory);
    if ((error as NodeJS.ErrnoException).code === 'EXDEV')
      throw new HttpError(409, '无法跨磁盘移入回收站');
    throw error;
  }
  return { id };
}

export function openLibraryFile(root: string, path: string) {
  validateFilePath(path);
  const file = safePath(root, path, 'asset');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1) throw new HttpError(404, '文件不存在');
    return { file, fd, size: info.size, name: basename(path) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function fileDisposition(name: string, mode: 'attachment' | 'inline' = 'attachment') {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, '_');
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `${mode}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function publishFile(root: string, folder: string, relative: string, staged: string) {
  const parts = relative.split('/');
  const name = parts.pop()!;
  let parent = folder;
  const created: string[] = [];
  try {
    for (const part of parts) {
      parent = parent ? parent + '/' + part : part;
      const target = safePath(root, parent, 'folder', true);
      try {
        mkdirSync(target, { mode: 0o700 });
        created.push(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!lstatSync(safePath(root, parent, 'folder')).isDirectory())
          throw new HttpError(409, '子文件夹路径已被文件占用');
      }
    }
    const path = parent ? parent + '/' + name : name;
    linkSync(staged, safePath(root, path, 'asset', true));
    return { path };
  } catch (error) {
    for (const directory of created.reverse()) {
      try {
        rmdirSync(directory);
      } catch {} // A concurrent upload may already be using it.
    }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new HttpError(409, '同名文件已存在');
    throw error;
  }
}

export function sendLibraryDownload(root: string, path: string, reply: FastifyReply) {
  const { file, fd, size, name } = openLibraryFile(root, path);
  reply
    .type('application/octet-stream')
    .header('Content-Disposition', fileDisposition(name))
    .header('Content-Security-Policy', "default-src 'none'; sandbox")
    .header('Content-Length', size);
  if (!size || reply.request.method === 'HEAD') {
    closeSync(fd);
    return reply.send(Buffer.alloc(0));
  }
  return reply.send(createReadStream(file, { fd, start: 0, end: size - 1 }));
}

type SelectionInput = {
  path?: unknown;
  requestId?: unknown;
  scope?: unknown;
  expectedSize?: unknown;
  expectedDate?: unknown;
  hash?: unknown;
};
type FileVersion = { scope?: string; expectedSize?: number; expectedDate?: string; hash?: string };
function versionFor(body: SelectionInput = {}, requireHash = false): FileVersion {
  const value: FileVersion = {};
  if (requireHash || body.hash !== undefined) {
    const hash = text(body.hash, '文件摘要', 64);
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(400, '文件摘要格式不正确');
    value.hash = hash;
  }
  if (body.expectedSize !== undefined) {
    if (
      typeof body.expectedSize !== 'number' ||
      !Number.isSafeInteger(body.expectedSize) ||
      body.expectedSize < 0
    )
      throw new HttpError(400, '文件大小无效');
    value.expectedSize = body.expectedSize;
  }
  if (body.expectedDate !== undefined) {
    value.expectedDate = text(body.expectedDate, '修改时间', 40);
    if (!Number.isFinite(Date.parse(value.expectedDate))) throw new HttpError(400, '文件时间无效');
  }
  if (body.scope !== undefined) value.scope = text(body.scope, '知识库范围', 64);
  return value;
}
const changed = () =>
  new HttpError(409, '文件已变化，请重新检查', { code: 'LIBRARY_FILE_CHANGED' });
function verifiedFile(root: string, path: string, expected: FileVersion) {
  const { file, fd, size } = openLibraryFile(root, path);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (
      (expected.expectedDate !== undefined &&
        fstatSync(fd).mtime.toISOString() !== expected.expectedDate) ||
      (expected.expectedSize !== undefined && size !== expected.expectedSize)
    )
      throw changed();
    if (expected.hash) {
      if (size > 32 * 1024 * 1024) throw changed();
      const bytes = Buffer.allocUnsafe(Math.min(size, 256 * 1024)),
        digest = createHash('sha256');
      for (let pos = 0; pos < size; ) {
        const n = readSync(fd, bytes, 0, Math.min(size - pos, bytes.length), pos);
        if (!n) throw changed();
        digest.update(bytes.subarray(0, n));
        pos += n;
      }
      if (digest.digest('hex') !== expected.hash) throw changed();
    }
    const end = lstatSync(file, { bigint: true });
    if (
      stat.dev !== end.dev ||
      stat.ino !== end.ino ||
      stat.size !== end.size ||
      stat.ctimeNs !== end.ctimeNs ||
      stat.mtimeNs !== end.mtimeNs ||
      !end.isFile() ||
      end.nlink !== 1n
    )
      throw changed();
    return file;
  } finally {
    closeSync(fd);
  }
}
// The organization journal covers Markdown references. Never invalidate separate
// owners of a path or expose a private file through a published destination.
function protectLinks(db: AppDatabase, binding: string, scope: string, paths: string[]) {
  const active = db
    .prepare(
      'SELECT folder FROM resource_sites WHERE binding=? AND (expiresAt IS NULL OR expiresAt>?)',
    )
    .all(binding, Date.now()) as { folder: string }[];
  for (const site of active)
    if (paths.some((p) => p === site.folder || p.startsWith(site.folder + '/')))
      throw new HttpError(409, '目录「' + site.folder + '」正在发布，请先停止相关发布再整理', {
        code: 'LIBRARY_FILE_PUBLISHED',
      });
  const payload = db
    .prepare('SELECT payload FROM personal_studio WHERE scope=?')
    .pluck()
    .get(scope);
  if (payload === undefined) return;
  let data;
  try {
    data = studioSchema.parse(JSON.parse(String(payload)));
  } catch {
    throw new HttpError(409, '工作台引用无法核对，已保留文件', {
      code: 'STUDIO_REFERENCES_UNKNOWN',
    });
  }
  const names = new Set(paths);
  const ids = new Set(
    paths.map((path) => 'file-' + createHash('sha256').update(path).digest('hex')),
  );
  const viaId = (v: string) => ids.has(v) || (v.startsWith('file:') && ids.has(v.slice(5)));
  function block(owner: string): never {
    throw new HttpError(409, owner + '仍关联该路径，请先解除关联再整理', {
      code: 'LIBRARY_FILE_LINKED',
    });
  }
  for (const p of data.projects)
    if (p.files.some((v) => names.has(v))) block('项目「' + p.name + '」');
  for (const db of data.databases)
    for (const t of db.tables)
      for (const f of t.fields) {
        if (f.kind !== '附件' && f.kind !== '关联') continue;
        const uses = (s: string) => (f.kind === '附件' ? names.has(s) : viaId(s));
        if (uses(f.initial) || t.rows.some((r) => uses(r.cells[f.id] || '')))
          block('数据表「' + db.name + ' / ' + t.name + '」的「' + f.name + '」');
      }
  if (data.reading.some((r) => names.has(r.source) || viaId(r.source))) block('阅读与摘录');
  if (data.edges.some((e) => !e.removedAt && (viaId(e.from) || viaId(e.to)))) block('关系地图');
}
export function registerLibraryFileRoutes(
  app: FastifyInstance,
  db: AppDatabase,
  getConfig: () => AppConfig,
  checkSession: (request: FastifyRequest) => void,
  notes: NoteService,
  binding: () => string = () => JSON.stringify([getConfig().knowledgeRoot, 0]),
) {
  function checkedScope(req: FastifyRequest, expected: FileVersion) {
    checkSession(req);
    const owner = (req as FastifyRequest & { ownerId?: string }).ownerId;
    if (!owner) throw new HttpError(401, '需要登录');
    const current = binding();
    const scope = createHash('sha256')
      .update(JSON.stringify([owner, current]))
      .digest('hex');
    if (expected.scope !== undefined && scope !== expected.scope)
      throw new HttpError(409, '工作台绑定已变化，请重新打开后核对', {
        code: 'STUDIO_SCOPE_CHANGED',
      });
    return { scope, binding: current };
  }

  function root() {
    const { knowledgeRoot } = getConfig();
    assertRoot({ knowledgeRoot }, db);
    return knowledgeRoot;
  }

  app.post<{ Querystring: { folder?: string; path?: string } }>(
    '/api/library-files',
    { bodyLimit: maxUploadBytes + 8192 },
    async (req, reply) => {
      const folder = text(req.query.folder, '目录', 1000);
      const relative = text(req.query.path, '文件路径', 1000);
      validateFilePath(folder ? folder + '/' + relative : relative);
      if (folder) validateFilePath(folder);
      const result = await workspaceWrite(db, { kind: 'library-file.upload' }, async () => {
        const knowledgeRoot = root();
        const target = folder ? safePath(knowledgeRoot, folder, 'folder') : knowledgeRoot;
        if (!lstatSync(target).isDirectory()) throw new HttpError(400, '目标不是目录');
        const staged = join(target, '.dooknow-upload-' + randomUUID());
        try {
          let received = false;
          for await (const part of req.parts({
            limits: { files: 1, fields: 0, fileSize: maxUploadBytes + 1 },
          })) {
            if (part.type !== 'file' || part.fieldname !== 'file')
              throw new HttpError(400, '请选择一个文件');
            await pipeline(part.file, createWriteStream(staged, { flags: 'wx', mode: 0o600 }));
            if (part.file.truncated || part.file.bytesRead > maxUploadBytes)
              throw new HttpError(413, '单个文件不能超过 100 MiB');
            received = true;
          }
          if (!received) throw new HttpError(400, '请选择一个文件');
          checkSession(req);
          root();
          return publishFile(knowledgeRoot, folder, relative, staged);
        } finally {
          try {
            unlinkSync(staged);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      });
      return reply.code(201).send(result);
    },
  );
  app.get<{ Querystring: { path?: string } }>('/api/library-files/download', (req, reply) =>
    sendLibraryDownload(root(), text(req.query.path, '文件路径', 2001), reply),
  );
  app.post<{ Body: SelectionInput }>('/api/library-files/cleanup', async (req) =>
    workspaceExclusive(db, { kind: 'library-file.cleanup', waitMs: 1000 }, async () => {
      const path = text(req.body?.path, '路径', 2001);
      validateFilePath(path);
      if (isDocument(path)) throw new HttpError(400, '仅清理已核对的普通文件');
      const expected = versionFor(req.body, true);
      const context = checkedScope(req, expected),
        config = getConfig();
      const requestId =
        req.body?.requestId === undefined ? undefined : text(req.body.requestId, '请求标识', 128);
      const params = { path, ...expected, scope: context.scope },
        kind = 'library-file.cleanup';
      if (
        requestId !== undefined &&
        db
          .prepare(
            'SELECT 1 FROM operations WHERE principal=? AND client_id=? AND kind=? AND request_id=?',
          )
          .get(webPrincipal.id, webPrincipal.clientId, kind, requestId)
      ) {
        return existingResult(beginOperation(db, webPrincipal, kind, requestId, params).operation);
      }
      const review = await reviewReferences(config, db, notes, path);
      if (review.incomplete || review.matches.length)
        throw new HttpError(409, '仍有引用或部分原文无法检查，已保留文件');
      // Revalidate after yielding to concurrent readers and workspace editors.
      checkedScope(req, params);
      protectLinks(db, context.binding, context.scope, [path]);
      const file = verifiedFile(config.knowledgeRoot, path, expected);
      if (requestId === undefined) return archiveLibraryFile(db, config.knowledgeRoot, path, file);
      return db
        .transaction(() => {
          const recorded = beginOperation(db, webPrincipal, kind, requestId, params);
          if (!recorded.fresh) return existingResult(recorded.operation);
          const result = archiveLibraryFile(db, config.knowledgeRoot, path, file);
          completeOperation(db, recorded.operation.id, result);
          return result;
        })
        .immediate();
    }),
  );
  for (const action of ['move', 'trash'] as const) {
    app.post<{
      Body: SelectionInput & { folder?: unknown; name?: unknown; updateReferences?: unknown };
    }>('/api/library-files/' + action, (req) =>
      workspaceExclusive(db, { kind: 'library-file.' + action, waitMs: 1000 }, async () => {
        const expected = versionFor(req.body);
        const context = checkedScope(req, expected);
        const knowledgeRoot = root();
        const path = text(req.body?.path, '文件路径', 2001);
        if (isDocument(path)) throw new HttpError(400, '请从笔记菜单整理 Markdown 文件');
        if (action === 'move' && req.body?.updateReferences === true) {
          validateFilePath(path);
          const target = libraryFileDestination(
            knowledgeRoot,
            text(req.body.folder, '目录', 1000),
            text(req.body.name, '文件名', 180),
          );
          if (target.path === path) return { path };
          const requestId = text(req.body.requestId, '请求标识', 128);
          const config = getConfig();
          const params = { from: path, to: target.path, ...expected };
          const prior = db
            .prepare(
              "SELECT 1 FROM operations WHERE principal=? AND client_id=? AND kind='library-file.move' AND request_id=?",
            )
            .get(webPrincipal.id, webPrincipal.clientId, requestId);
          if (prior) {
            existingResult(
              beginOperation(db, webPrincipal, 'library-file.move', requestId, params).operation,
            );
            return { path: target.path };
          }
          protectLinks(db, context.binding, context.scope, [path, target.path]);
          verifiedFile(knowledgeRoot, path, expected);
          notes.scan();
          const state = syncDirectoryCatalog(config, db);
          const principal = {
            ...webPrincipal,
            scopes: [...webPrincipal.scopes, 'knowledge:organize'],
          };
          const manifest = prepareOrganization(
            config,
            db,
            principal,
            {
              requestId,
              libraryId: state.libraryId,
              expectedStructureRevision: state.structureRevision,
              actions: [],
            },
            randomUUID(),
            { ordinaryFile: { from: path, to: target.path } },
          );
          // A missing diagram preview is returned before a durable operation starts.
          const operation = beginOperation(
            db,
            webPrincipal,
            'library-file.move',
            requestId,
            params,
          );
          manifest.operationId = operation.operation.id;
          db.prepare(
            'INSERT INTO organization_jobs(id,status,payload,created_at) VALUES(?,?,?,?)',
          ).run(
            manifest.operationId,
            'running',
            JSON.stringify({ principal: webPrincipal, input: {} }),
            Date.now(),
          );
          try {
            stageOrganization(config, db, manifest);
            revalidateManifest(config, db, principal, manifest);
            db.transaction(() => {
              db.prepare("UPDATE organization_jobs SET status='committing' WHERE id=?").run(
                manifest.operationId,
              );
              db.prepare("UPDATE operations SET status='committing' WHERE id=?").run(
                manifest.operationId,
              );
            }).immediate();
            commitOrganization(config, db, manifest);
          } catch (error) {
            const failure = db
              .prepare(
                "UPDATE organization_jobs SET status='failed',error=? WHERE id=? AND status='running'",
              )
              .run((error as { code?: string }).code ?? 'MOVE_FAILED', manifest.operationId);
            if (failure.changes)
              db.prepare("UPDATE operations SET status='failed',error=? WHERE id=?").run(
                JSON.stringify({
                  status: 409,
                  code: (error as { code?: string }).code ?? 'MOVE_FAILED',
                }),
                manifest.operationId,
              );
            throw error;
          }
          return { path: target.path };
        }
        if (action === 'trash') {
          protectLinks(db, context.binding, context.scope, [path]);
          return archiveLibraryFile(
            db,
            knowledgeRoot,
            path,
            verifiedFile(knowledgeRoot, path, expected),
          );
        }
        const target = libraryFileDestination(
          knowledgeRoot,
          text(req.body?.folder, '目录', 1000),
          text(req.body?.name, '文件名', 180),
        );
        if (target.path !== path)
          protectLinks(db, context.binding, context.scope, [path, target.path]);
        const file = verifiedFile(knowledgeRoot, path, expected);
        if (target.path !== path) moveLibraryFile(file, target.file);
        return { path: target.path };
      }),
    );
  }
}
