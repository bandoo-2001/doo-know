import type { FastifyInstance } from 'fastify';
import { setImmediate as tick } from 'node:timers/promises';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { AppDatabase } from '../../../packages/core/db.js';
import type { NoteService } from '../../../packages/core/notes.js';
import type { AppConfig, TreeEntry } from '../../../shared/contracts.js';
import { safePath } from '../../../packages/core/files.js';
import { assertRoot } from '../../../packages/core/indexing/reconcile.js';
import { isDooAssetPath } from '../../../shared/storage-paths.js';
import { references, localReference } from '../../../packages/core/render.js';
import { HttpError } from '../../../packages/core/errors.js';
import type { AuditReport } from '../../../shared/studio.js';

export function registerAudit(
  app: FastifyInstance,
  db: AppDatabase,
  config: () => AppConfig,
  notes: NoteService,
) {
  let running = false;
  app.get('/api/library-files/audit', async (req, reply) => {
    if (running) throw new HttpError(409, '正在检查，请稍后再试');
    running = true;
    try {
      const source = config();
      assertRoot(source, db);
      const report: AuditReport = { files: [], issues: [], partial: false, scanned: 0 };
      const entries: TreeEntry[] = [];
      function add(list: TreeEntry[]) {
        for (const entry of list)
          if (entry.type === 'folder') add(entry.children || []);
          else entries.push(entry);
      }
      add(notes.tree((req as any).ownerId, true));
      const paths = new Set(entries.map((e) => e.path));
      const assets = db.prepare('SELECT id,path FROM assets ORDER BY path LIMIT 10001').all() as {
        id: string;
        path: string;
      }[];
      const byId = new Map(assets.map((a) => [a.id, a.path]));
      const byPath = new Map<string, string>();
      for (const asset of assets) {
        if (!isDooAssetPath(asset.path)) continue;
        try {
          safePath(source.knowledgeRoot, asset.path, 'asset');
        } catch {
          continue;
        }
        byPath.set(asset.path, asset.id);
        if (!paths.has(asset.path)) {
          entries.push({ type: 'file', name: asset.path.split('/').at(-1)!, path: asset.path });
          paths.add(asset.path);
        }
      }
      if (assets.length > 10000) report.partial = true;
      const refs = new Map<string, Set<string>>();
      let budget = 128 * 1024 * 1024;
      const indexed = db.prepare(
        'SELECT content_hash,text_indexed_hash,conflict FROM document_state WHERE note_id=?',
      );
      for (const entry of entries) {
        if (reply.raw.destroyed || report.scanned >= 10000 || report.issues.length >= 2000) {
          report.partial = true;
          break;
        }
        if (report.scanned++ % 32 === 0) await tick();
        const path = entry.path;
        try {
          if (entry.type === 'note' && entry.id) {
            const doc = notes.getNote(entry.id);
            budget -= Buffer.byteLength(doc.content);
            if (budget < 0) {
              report.partial = true;
              break;
            }
            const state = indexed.get(entry.id) as
              | { content_hash: string; text_indexed_hash: string; conflict: number }
              | undefined;
            if (
              source.indexing?.enabled !== false &&
              (!state ||
                state.conflict ||
                !state.text_indexed_hash ||
                state.content_hash !== state.text_indexed_hash)
            )
              report.issues.push({ path, reason: '索引待更新或版本冲突' });
            for (const url of references(doc.content)) {
              const direct = /^\/api\/assets\/([\w-]+)(?:[?#]|$)/.exec(url);
              const target = direct ? byId.get(direct[1]) : localReference(path, url);
              if (direct && !target) {
                report.issues.push({ path, reason: '附件标识无法定位' });
                continue;
              }
              if (!target) continue;
              if (!refs.has(target)) refs.set(target, new Set());
              refs.get(target)!.add(path);
              if (!paths.has(target)) {
                try {
                  safePath(source.knowledgeRoot, target, target.endsWith('.md') ? 'note' : 'asset');
                } catch {
                  report.issues.push({ path, reason: '引用不可用 · ' + target });
                  if (report.issues.length >= 2000) break;
                }
              }
            }
          } else {
            const handle = await open(
              safePath(source.knowledgeRoot, path, 'asset'),
              constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            );
            try {
              const stat = await handle.stat();
              if (!stat.isFile() || stat.nlink > 1) throw Error();
              let hash: string | undefined;
              if (stat.size <= budget && stat.size <= 32 * 1024 * 1024) {
                budget -= stat.size;
                const digest = createHash('sha256');
                for await (const chunk of handle.createReadStream({
                  autoClose: false,
                  end: stat.size,
                }))
                  digest.update(chunk);
                hash = digest.digest('hex');
              } else report.partial = true;
              report.files.push({
                path,
                assetId: byPath.get(path),
                size: stat.size,
                date: stat.mtime.toISOString(),
                hash,
                refs: [],
              });
            } finally {
              await handle.close();
            }
          }
        } catch {
          report.partial = true;
          report.issues.push({ path, reason: '未能核验文件，请检查大小、格式和访问权限' });
        }
      }
      for (const file of report.files) file.refs = Array.from(refs.get(file.path) || []);
      return report;
    } finally {
      running = false;
    }
  });
}
