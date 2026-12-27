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
import type { officeSearchIndex } from '../../../packages/core/office/search.js';
import type { OfficeAudit } from '../../../shared/office-audit.js';
import { officeIdPattern } from '../../../packages/core/office/documents.js';
import { workspaceReadSync } from '../../../packages/core/workspace/gate.js';
import { z } from 'zod';
import type { AuditReport } from '../../../shared/studio.js';

export function registerAudit(
  app: FastifyInstance,
  db: AppDatabase,
  config: () => AppConfig,
  notes: NoteService,
  index: () => ReturnType<typeof officeSearchIndex>,
) {
  const action = z.strictObject({
    id: z.string().regex(officeIdPattern),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
    retry: z.boolean().default(false),
  });
  app.post(
    '/api/library-files/audit/office',
    { bodyLimit: 2048, config: { rateLimit: { max: 40, timeWindow: '1 minute' } } },
    (req) => {
      if (!(req as typeof req & { ownerId?: string }).ownerId) throw new HttpError(401, '需要登录');
      const data = action.parse(req.body);
      return workspaceReadSync(db, { kind: 'office.audit' }, () => {
        const source = config();
        assertRoot(source, db);
        if (source.indexing?.enabled === false) throw new HttpError(409, '当前知识库未启用索引');
        return data.retry ? index().retry(data.id, data.hash) : index().audit(data.id, data.hash);
      });
    },
  );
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
      if (assets.length > 10000) {
        report.partial = true;
        report.issues.push({ path: '附件', reason: '超过 10000 项，未核对其余附件引用' });
      }
      const refs = new Map<string, Set<string>>();
      let budget = 128 * 1024 * 1024;
      const indexed = db.prepare(
        'SELECT content_hash,text_indexed_hash,conflict FROM document_state WHERE note_id=?',
      );
      for (const entry of entries) {
        if (reply.raw.destroyed || report.scanned >= 10000 || report.issues.length >= 2000) {
          report.partial = true;
          report.issues.push({
            path: entry.path,
            reason:
              '达到检查数量或问题上限，从此项起还有 ' +
              (entries.length - report.scanned) +
              ' 项未检查',
          });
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
              report.issues.push({
                path,
                reason: '达到 128 MiB 内容检查上限，当前及后续笔记未检查引用',
              });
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
              const skip = hash
                ? undefined
                : stat.size > 32 * 1024 * 1024
                  ? '超过 32 MiB 单文件摘要上限'
                  : '超出本轮 128 MiB 检查预算';
              let status: OfficeAudit | undefined;
              if (entry.type === 'office') {
                status =
                  source.indexing?.enabled === false
                    ? { id: entry.id, status: 'disabled', reason: '当前知识库未启用索引' }
                    : index().audit(entry.id, hash);
                if (status.status !== 'ready') report.partial = true;
              }
              report.files.push({
                path,
                skip,
                index: status,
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
