import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, type FileHandle } from 'node:fs/promises';
import { extname, join } from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import { validName } from '../../../packages/core/files.js';
import { workspaceRead, workspaceWrite } from '../../../packages/core/workspace/gate.js';
import type { HostConfig } from '../../../shared/platform-contracts.js';
import type { ResourcePreview, ResourcePublication } from '../../../shared/folder-views.js';
import { openDirectory } from '../platform/storage.js';
import { registerKnowledgeReadBarrier } from './read-barrier.js';
import { fileDisposition } from './library-files.js';

const types = new Map(
  Object.entries({
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    js: 'text/javascript',
    mjs: 'text/javascript',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    pdf: 'application/pdf',
    txt: 'text/plain',
    csv: 'text/csv',
    json: 'application/json',
    zip: 'application/zip',
    docx: 'application/octet-stream',
    xlsx: 'application/octet-stream',
    pptx: 'application/octet-stream',
  }),
);
const mime = (file: string) => types.get(extname(file).slice(1).toLowerCase());
const blocked = new Set(['_doo-data', '_doo-assets', '99-system', '90-archive', 'node_modules']);
const allowed = (part: string) => validName(part) && !blocked.has(part.toLowerCase());
const folderInput = z
  .string()
  .min(1)
  .max(1000)
  .refine((path) => path.split('/').every(allowed));
const descriptor = (dir: FileHandle) => '/proc/self/fd/' + dir.fd;
const identity = async (dir: FileHandle) => {
  const s = await dir.stat({ bigint: true });
  return [s.dev, s.ino, s.birthtimeNs].join(':');
};
type Site = Omit<ResourcePublication, 'entry' | 'listing'> & {
  identity: string;
  binding: string;
  listing: number;
};
type Source = { root: string; binding: string };
const unavailable = () => new HttpError(404, '发布目录不存在或已变化');

async function directory(source: Source, folder: string) {
  try {
    return await openDirectory(join(source.root, folderInput.parse(folder)));
  } catch {
    throw unavailable();
  }
}

// Preview and live reads use the same name, file type and link restrictions.
async function preview(source: Source, folder: string) {
  const dir = await directory(source, folder);
  const files: ResourcePreview['files'] = [];
  let entries = 0,
    excluded = 0;
  const digest = createHash('sha256');
  async function visit(handle: FileHandle, prefix: string, depth: number) {
    const names = await opendir(descriptor(handle));
    const sorted: string[] = [];
    for await (const item of names) {
      if (++entries > 5000 || depth > 32) throw new HttpError(413, '目录过大，请选择更小的子目录');
      sorted.push(item.name);
    }
    for (const name of sorted.sort()) {
      if (!allowed(name)) {
        excluded++;
        continue;
      }
      const path = prefix + name;
      const child = await open(
        join(descriptor(handle), name),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      ).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ELOOP' || error.code === 'ENXIO') return null;
        throw new HttpError(409, '目录变化或文件无法读取，请重新核对');
      });
      if (!child) {
        excluded++;
        continue;
      }
      try {
        const info = await child.stat({ bigint: true });
        if (info.isDirectory()) await visit(child, path + '/', depth + 1);
        else if (info.isFile() && info.nlink === 1n && mime(name)) {
          files.push({ path, bytes: Number(info.size) });
          digest.update(
            JSON.stringify([path, String(info.ino), String(info.size), String(info.mtimeNs)]),
          );
        } else excluded++;
      } finally {
        await child.close();
      }
    }
  }
  try {
    const key = await identity(dir);
    digest.update(JSON.stringify([source.binding, folder, key]));
    await visit(dir, '', 0);
    return { files, excluded, revision: digest.digest('hex'), identity: key };
  } finally {
    await dir.close();
  }
}

async function readFile(dir: FileHandle, parts: string[]) {
  let current = dir;
  try {
    for (const name of parts.slice(0, -1)) {
      const next = await open(
        join(descriptor(current), name),
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      if (current !== dir) await current.close();
      current = next;
    }
    const file = await open(
      join(descriptor(current), parts.at(-1)!),
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1) throw unavailable();
      return { file, size: info.size };
    } catch (error) {
      await file.close();
      throw error;
    }
  } finally {
    if (current !== dir) await current.close();
  }
}

async function describe(source: Source, site: Site): Promise<ResourcePublication> {
  const { folder, slug, id, expiresAt } = site;
  const listing = !!site.listing;
  const info = { folder, slug, id, expiresAt, listing };
  if (expiresAt !== null && expiresAt <= Date.now()) return { ...info, entry: 'expired' };
  try {
    const dir = await directory(source, folder);
    try {
      if ((await identity(dir)) !== site.identity) return { ...info, entry: 'unavailable' };
      const home = await readFile(dir, ['index.html']).catch(() => undefined);
      if (home) await home.file.close();
      return { ...info, entry: home ? 'home' : listing ? 'listing' : 'files' };
    } finally {
      await dir.close();
    }
  } catch {
    return { ...info, entry: 'unavailable' };
  }
}

export function registerResourcePublication(
  app: FastifyInstance,
  db: AppDatabase,
  config: HostConfig,
  getSource: () => Source,
  checkSession: (request: FastifyRequest) => void,
) {
  const isolated = !!config.resourceOrigin;
  const base = isolated ? config.resourceOrigin + '/' : '/api/public/resources/';
  db.exec(
    'CREATE TABLE IF NOT EXISTS resource_sites (id TEXT PRIMARY KEY, binding TEXT NOT NULL, folder TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, identity TEXT NOT NULL, listing INTEGER NOT NULL, expiresAt INTEGER, UNIQUE(binding,folder))',
  );
  if (!db.prepare("SELECT 1 FROM pragma_table_info('resource_sites') WHERE name='expiresAt'").get())
    db.exec('ALTER TABLE resource_sites ADD COLUMN expiresAt INTEGER');
  const activeSite = db.prepare(
    'SELECT * FROM resource_sites WHERE slug=? AND (expiresAt IS NULL OR expiresAt>?)',
  );
  const lookup = (slug: string) => activeSite.get(slug, Date.now()) as Site | undefined;
  app.get('/api/resource-sites', async () => {
    const source = getSource();
    const sites = db
      .prepare('SELECT * FROM resource_sites WHERE binding=? ORDER BY slug')
      .all(source.binding) as Site[];
    const items: ResourcePublication[] = [];
    for (const site of sites) items.push(await describe(source, site));
    return { base, isolated, items };
  });
  app.post('/api/resource-sites/preview', async (req) => {
    const { folder } = z.object({ folder: folderInput }).parse(req.body);
    return workspaceRead(db, { kind: 'resources.preview' }, async () => {
      const { files, excluded, revision } = await preview(getSource(), folder);
      return { files, excluded, revision };
    });
  });
  app.post('/api/resource-sites', async (req) => {
    const { folder, slug, listing, revision, days } = z
      .object({
        folder: folderInput,
        slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/),
        listing: z.boolean(),
        days: z.union([z.literal(1), z.literal(7), z.literal(30)]).nullish(),
        revision: z.string().length(64),
      })
      .parse(req.body);
    return workspaceWrite(db, { kind: 'resources.publish' }, async () => {
      const source = getSource();
      const result = await preview(source, folder);
      if (!result.files.length) throw new HttpError(400, '没有可发布的文件');
      if (result.revision !== revision || getSource().binding !== source.binding)
        throw new HttpError(409, '目录已变化，请重新预览后发布');
      checkSession(req);
      const id = randomUUID();
      if (
        !db
          .prepare(
            'INSERT OR IGNORE INTO resource_sites(id,binding,folder,slug,identity,listing,expiresAt) VALUES(?,?,?,?,?,?,?)',
          )
          .run(
            id,
            source.binding,
            folder,
            slug,
            result.identity,
            Number(listing),
            days ? Date.now() + days * 86_400_000 : null,
          ).changes
      )
        throw new HttpError(409, '路径或目录已发布，请核对发布列表');
      return { id };
    });
  });
  app.delete<{ Params: { id: string } }>('/api/resource-sites/:id', async (req) =>
    workspaceWrite(db, { kind: 'resources.stop' }, async () => {
      checkSession(req);
      db.prepare('DELETE FROM resource_sites WHERE id=? AND binding=?').run(
        req.params.id,
        getSource().binding,
      );
      return { ok: true };
    }),
  );
  async function serve(req: FastifyRequest, reply: FastifyReply) {
    const { slug, '*': path = '' } = req.params as { slug: string; '*'?: string };
    const missing = () => reply.code(404).type('text/plain').send('资源不存在或已停用');
    reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Robots-Tag', 'noindex, nofollow')
      .header(
        'Content-Security-Policy',
        isolated
          ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
          : "sandbox; default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
    if (
      !/^[a-z0-9][a-z0-9-]{0,47}$/.test(slug) ||
      req.headers['service-worker'] ||
      (db.prepare('SELECT active FROM maintenance WHERE id=1').get() as { active: number }).active
    )
      return missing();
    const site = lookup(slug);
    if (!site) return missing();
    try {
      const source = getSource();
      if (source.binding !== site.binding) return missing();
      const dir = await directory(source, site.folder);
      try {
        if ((await identity(dir)) !== site.identity) return missing();
        if (!path && !req.url.split('?')[0].endsWith('/'))
          return reply.redirect((isolated ? '/' : base) + slug + '/');
        const names = (path.endsWith('/') || !path ? path + 'index.html' : path).split('/');
        const type = mime(names.at(-1)!);
        if (!type || names.length > 33 || !names.every(allowed)) return missing();
        const opened = await readFile(dir, names).catch(() => undefined);
        if (!opened) {
          if (path || !site.listing) return missing();
          const index = await preview(source, site.folder);
          if (index.identity !== site.identity || lookup(slug)?.id !== site.id) return missing();
          const links = index.files.map(
            ({ path }) =>
              '<li><a href="' +
              path.split('/').map(encodeURIComponent).join('/') +
              '">' +
              path.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') +
              '</a></li>',
          );
          return reply
            .type('text/html; charset=utf-8')
            .send(
              '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>' +
                slug +
                '</title><h1>' +
                slug +
                '</h1><ul>' +
                links.join('') +
                '</ul>',
            );
        }
        const { file, size } = opened;
        if (lookup(slug)?.id !== site.id) {
          await file.close();
          return missing();
        }
        const download =
          type === 'application/octet-stream' ||
          type === 'application/zip' ||
          (!isolated && ['application/pdf', 'text/javascript', 'image/svg+xml'].includes(type));
        if (download) reply.header('Content-Disposition', fileDisposition(names.at(-1)!));
        const mediaType =
          type.startsWith('text/') || type === 'application/json' ? type + '; charset=utf-8' : type;
        reply
          .type(download ? 'application/octet-stream' : mediaType)
          .header('Content-Length', size);
        if (req.method === 'HEAD' || size === 0) {
          await file.close();
          return reply.send(Buffer.alloc(0));
        }
        return reply.send(file.createReadStream({ start: 0, end: size - 1 }));
      } finally {
        await dir.close();
      }
    } catch {
      return missing();
    }
  }
  if (!isolated) {
    app.get(base + ':slug', serve);
    app.get(base + ':slug/*', serve);
    return;
  }
  const origin = new URL(config.resourceOrigin!);
  if (
    origin.origin !== config.resourceOrigin ||
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.hostname === new URL(config.origin).hostname ||
    !Number.isInteger(config.resourcePort) ||
    config.resourcePort! < 1 ||
    config.resourcePort! > 65535
  )
    throw Error('独立资源域名必须与主站使用不同主机名，并指定资源监听端口');
  const resources = Fastify({ logger: false });
  registerKnowledgeReadBarrier(resources, db, undefined, true);
  resources.addHook('onRequest', async (req, reply) => {
    if (req.headers.host !== origin.host) return reply.code(404).send();
  });
  resources.get('/:slug', serve);
  resources.get('/:slug/*', serve);
  app.addHook('onReady', async () => {
    await resources.listen({ host: '127.0.0.1', port: config.resourcePort! });
  });
  app.addHook('onClose', async () => {
    await resources.close();
  });
}
