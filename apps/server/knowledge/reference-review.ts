import { setImmediate as yieldToRequests } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../../../shared/contracts.js';
import { parseDiagramDocument } from '../../../shared/diagram-document.js';
import { boundDiagramSources } from '../../../shared/diagram-portability.js';
import { whiteboardId } from '../../../shared/whiteboard.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { text } from '../../../packages/core/errors.js';
import { assertRoot } from '../../../packages/core/indexing/reconcile.js';
import { safePath } from '../../../packages/core/files.js';
import type { NoteService } from '../../../packages/core/notes.js';
import { localReference, references } from '../../../packages/core/render.js';
import {
  destinations, internalFileNavigation, internalNoteNavigation, nativeLinks,
} from '../../../packages/core/portable-delivery/paths.js';
import { assetService } from '../../../packages/core/assets.js';

export function registerReferenceReview(
  app: FastifyInstance,
  db: AppDatabase,
  getConfig: () => AppConfig,
  notes: NoteService,
) {
  app.get<{ Querystring: { path?: string; subtree?: string } }>('/api/library-files/references', async (req, reply) => {
    const config = getConfig();
    const target = text(req.query.path, '文件路径', 2001);
    const subtree = req.query.subtree === '1';
    return reviewReferences(config,db,notes,target,subtree,()=>req.raw.aborted||reply.raw.destroyed);
  });
}

export async function reviewReferences(config:AppConfig,db:AppDatabase,notes:NoteService,target:string,subtree=false,cancelled=()=>false){

    assertRoot(config, db);
    safePath(config.knowledgeRoot, target, 'asset');
    notes.scan();
    const prefix = subtree ? target + '/' : '';
    const matchesPath = (path: string | undefined) => !!path && (path === target || (!!prefix && path.startsWith(prefix)));
    const ids = (table: 'notes' | 'assets') => new Set((db.prepare(
      `SELECT id FROM ${table} WHERE (path=? OR (?<>'' AND substr(path,1,length(?))=?))${table === 'notes' ? ' AND active=1' : ''}`,
    ).all(target, prefix, prefix, prefix) as { id: string }[]).map(({ id }) => id));
    const targetIds = ids('notes'), assetIds = ids('assets');
    const candidates = db.prepare('SELECT id,path FROM notes WHERE active=1 AND path<>? ORDER BY path LIMIT 1001')
      .all(target) as { id: string; path: string }[];
    const assets = assetService(config, db, notes);
    const matches: { id: string; title: string; relativePath: string }[] = [];
    let incomplete = candidates.length > 1000;
    let bytes = 0;

    function pointsAtTarget(base: string, url: string, native = false) {
      if (matchesPath(localReference(base, url)) ||
          matchesPath(internalFileNavigation(url, config.origin)?.path)) return true;
      const targetId = internalNoteNavigation(url, config.origin)?.noteId;
      if ((targetId && targetIds.has(targetId)) ||
          (native && whiteboardId(url) && targetIds.has(url))) return true;
      try {
        const resource = new URL(url, config.origin);
        const id = /^\/api\/assets\/([^/]+)$/.exec(resource.pathname)?.[1];
        return resource.origin === new URL(config.origin).origin && !!id && assetIds.has(id);
      } catch { return false; }
    }

    for (const candidate of candidates.slice(0, 1000)) {
      if (cancelled()) { incomplete = true; break; }
      if (bytes > 64 * 1024 * 1024) {
        incomplete = true;
        break;
      }
      try {
        const { relativePath, title, content } = notes.getNote(candidate.id);
        bytes += Buffer.byteLength(content);
        let urls: string[];
        try { urls = destinations(content).map(({ url }) => url); }
        catch { incomplete = true; urls = references(content); }
        const parsed = parseDiagramDocument(content);
        const scenePaths = [
          ...(parsed.status === 'diagram' && parsed.primary.source.format === 'excalidraw'
            ? [parsed.primary.source.path] : []),
          ...boundDiagramSources(content).filter((group) => group.kind === 'excalidraw')
            .map((group) => group.sourcePath),
          ...urls.filter((url) => /\.excalidraw(?:[?#]|$)/i.test(url)),
        ].map((url) => localReference(relativePath, url)).filter((path): path is string => !!path);
        const scenes = new Set(scenePaths);
        let matched = urls.some((url) => pointsAtTarget(relativePath, url));
        for (const scene of scenes) {
          if (matched) break;
          if (bytes > 64 * 1024 * 1024) { incomplete = true; break; }
          try {
            const resource = assets.file(scene);
            const source = (resource.sourceBytes || resource.bytes).toString('utf8');
            bytes += Buffer.byteLength(source);
            for (const link of nativeLinks(source)) {
              if (pointsAtTarget(scene, link, true)) { matched = true; break; }
              const nested = localReference(scene, link);
              if (nested && /\.excalidraw$/i.test(nested)) scenes.add(nested);
            }
          } catch { incomplete = true; }
        }
        if (matched) matches.push({ id: candidate.id, title: title.slice(0, 256), relativePath });
      } catch { incomplete = true; }
      await yieldToRequests();
    }
    return { matches, incomplete };
}
