import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDatabase } from '../../../packages/core/db.js';
import {
  syncDirectoryCatalog,
  directoryByPath,
} from '../../../packages/core/organization/catalog.js';
import { folderPath } from './models.js';
import { workspaceReadSync, workspaceWriteSync } from '../../../packages/core/workspace/gate.js';
import { fail, KnowledgeError } from '../../../packages/core/knowledge/errors.js';
import { readDocumentProperties, updateDocumentProperties } from '../../../shared/frontmatter.js';
import { toDooId } from '../../../shared/to-doo-contracts.js';
import { hash, type Runtime } from './evidence.js';
import { registerMoveApprovals } from './move-approvals.js';

const change = z.strictObject({
  id: toDooId,
  path: z.string().max(2048),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(80)).max(15),
});
type Plan = {
  id: string;
  path: string;
  before: string;
  after: string;
  version: string;
  status: 'pending' | 'saved' | 'restored';
  requestId: string;
  undoId: string;
};
type Approval = {
  scope: string;
  owner: string;
  expires: number;
  items: Map<string, Plan>;
  size: number;
};
const target = z.strictObject({
  ticket: z.uuid(),
  id: toDooId,
  op: z.enum(['save', 'undo', 'status']),
});

export function proposalContent(
  content: string,
  input: Pick<z.infer<typeof change>, 'title' | 'tags'>,
) {
  const metadata = readDocumentProperties(content);
  if (metadata.error) fail(409, 'AI_PROPERTIES', metadata.error);
  const tags = metadata.properties.find((v) => v.key === 'tags');
  if (
    tags &&
    input.tags.length &&
    (!tags.editable ||
      (tags.value != null &&
        typeof tags.value !== 'string' &&
        (!Array.isArray(tags.value) || tags.value.some((x) => typeof x !== 'string'))))
  )
    fail(409, 'AI_PROPERTIES', '标签结构不兼容，请在原文中核对');
  const prior = tags?.value;
  const merged = [
    ...new Set([...(Array.isArray(prior) ? prior : prior ? [prior] : []), ...input.tags]),
  ];
  const update = updateDocumentProperties(content, {
    title: input.title,
    ...(input.tags.length ? { tags: merged } : {}),
  });
  if (!update.ok) fail(409, 'AI_PROPERTIES', update.message);
  if (update.markdown === content) fail(409, 'AI_NO_CHANGES', '无需修改');
  return update.markdown;
}
export function registerApprovals(
  app: FastifyInstance,
  db: AppDatabase,
  runtime: () => Runtime,
  binding: (() => string) | undefined,
  owner: (req: FastifyRequest) => string,
) {
  const cache = new Map<string, Approval>();
  const moving = registerMoveApprovals(app, db, runtime, binding, owner);
  const sweep = () => {
    moving.sweep();
    for (const [key, item] of cache) if (item.expires <= Date.now()) cache.delete(key);
  };
  const scope = moving.scope;
  const shared = (path: string) =>
    binding &&
    db
      .prepare(
        "SELECT 1 FROM resource_sites WHERE binding=? AND (expiresAt IS NULL OR expiresAt>?) AND substr(?,1,length(folder)+1)=folder||'/' LIMIT 1",
      )
      .get(binding(), Date.now(), path);
  function verify(id: string, path: string) {
    const doc = runtime().notes.getNote(id);
    if (doc.relativePath !== path || (doc.documentType && doc.documentType !== 'markdown'))
      fail(409, 'AI_STALE', '资料路径或格式已变化');
    if (doc.shared || shared(path))
      fail(409, 'AI_PUBLISHED', '笔记已分享或位于公开目录，请单独核对');
    return doc;
  }
  app.post(
    '/api/ai/move-preview',
    { bodyLimit: 65536, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const current = owner(req);
      const input = z
        .strictObject({
          ticket: z.uuid().optional(),
          items: z
            .array(
              change
                .pick({ id: true, path: true, hash: true })
                .extend({ folder: folderPath.refine(Boolean) }),
            )
            .min(1)
            .max(12),
        })
        .parse(req.body);
      sweep();
      return workspaceReadSync(db, { kind: 'ai.approval.move-preview' }, () => {
        const context = syncDirectoryCatalog(runtime().config, db);
        const batch = input.ticket ? cache.get(input.ticket) : undefined;
        const moves = [],
          skipped: string[] = [];
        for (const item of input.items) {
          try {
            const doc = verify(item.id, item.path);
            const previous = batch?.items.get(item.id);
            if (
              hash(doc.content) !== item.hash &&
              !(
                batch &&
                batch.owner === current &&
                batch.scope === scope() &&
                previous?.status === 'saved' &&
                previous.path === item.path &&
                hash(previous.before) === item.hash &&
                previous.after === doc.content &&
                previous.version === doc.modifiedAt
              )
            )
              fail(409, 'AI_STALE', '来源已变化，请重新生成建议');
            const name = item.path.split('/').at(-1)!,
              destination = item.folder + '/' + name;
            if (destination === item.path) continue;
            const directory = directoryByPath(db, item.folder);
            if (!directory) fail(409, 'AI_FOLDER', '建议目录尚不存在，请先创建后重新核对');
            if (shared(destination)) fail(409, 'AI_PUBLISHED', '目标目录已公开，请单独核对');
            if (db.prepare('SELECT id FROM notes WHERE active=1 AND path=?').get(destination))
              fail(409, 'AI_FOLDER', '建议目录已有同名笔记');
            const action = {
              type: 'move_note' as const,
              noteId: item.id,
              fileName: name,
              toDirectoryId: directory.id,
              expectedModifiedAt: doc.modifiedAt,
              expectedContentHash: hash(doc.content),
            };
            moves.push({ action, from: item.path, to: destination });
          } catch (e) {
            skipped.push(
              item.path + ' · ' + (e instanceof KnowledgeError ? e.message : '当前笔记暂不可用'),
            );
          }
        }
        const linkedTicket =
          batch?.owner === current && batch.scope === scope() ? input.ticket : undefined;
        const selection = moves.length
          ? moving.select(current, context, moves, linkedTicket)
          : undefined;
        return { ...context, moves, skipped, selection };
      });
    },
  );
  app.post(
    '/api/ai/approvals',
    { bodyLimit: 128 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req) => {
      const current = owner(req);
      const input = z.strictObject({ items: z.array(change).min(1).max(12) }).parse(req.body);
      sweep();
      return workspaceReadSync(db, { kind: 'ai.approval.preview' }, () => {
        const approval: Approval = {
          scope: scope(),
          owner: current,
          expires: Date.now() + 15 * 60000,
          items: new Map(),
          size: 0,
        };
        const skipped: string[] = [];
        for (const proposal of input.items) {
          if (approval.items.has(proposal.id)) continue;
          try {
            const doc = verify(proposal.id, proposal.path);
            if (hash(doc.content) !== proposal.hash) fail(409, 'AI_STALE', '来源版本已变化');
            const after = proposalContent(doc.content, proposal);
            const size = Buffer.byteLength(doc.content) + Buffer.byteLength(after);
            if (approval.size + size > 8 * 1024 * 1024)
              fail(413, 'AI_LARGE', '本批次内容过大，请缩小范围');
            approval.items.set(proposal.id, {
              id: proposal.id,
              path: proposal.path,
              before: doc.content,
              after,
              version: doc.modifiedAt,
              status: 'pending',
              requestId: randomUUID(),
              undoId: randomUUID(),
            });
            approval.size += size;
          } catch (e) {
            skipped.push(
              proposal.path + ' · ' + (e instanceof KnowledgeError ? e.message : '文件暂不可用'),
            );
          }
        }
        const ticket = randomUUID();
        if (approval.items.size) {
          let size = approval.size;
          for (const entry of cache.values()) size += entry.size;
          if (cache.size >= 40 || size > 24 * 1024 * 1024)
            fail(429, 'AI_REVIEW_LIMIT', '已有多批修改待核对，请关闭旧预览或稍后再试');
          cache.set(ticket, approval);
        }
        return {
          ticket,
          skipped,
          items: [...approval.items.values()].map(({ id, path, before, after }) => ({
            id,
            path,
            before,
            after,
          })),
        };
      });
    },
  );
  app.post('/api/ai/approvals/apply', { bodyLimit: 1024 }, async (req) => {
    const current = owner(req);
    const { ticket, id, op } = target.parse(req.body);
    sweep();
    const batch = cache.get(ticket),
      plan = batch?.items.get(id);
    if (!batch || !plan || batch.owner !== current || batch.scope !== scope())
      fail(409, 'AI_EXPIRED', '核对已过期或资料库已变更，请查看笔记历史');
    return workspaceWriteSync(db, { kind: 'ai.approval.apply' }, () => {
      if (
        op === 'status' ||
        (op === 'save' && plan.status !== 'pending') ||
        (op === 'undo' && plan.status === 'restored')
      )
        return { status: plan.status };
      if (op === 'undo' && plan.status !== 'saved') fail(409, 'AI_STATE', '尚未保存这项修改');
      const doc = verify(id, plan.path);
      const undo = op === 'undo';
      if (
        doc.content !== (undo ? plan.after : plan.before) ||
        (doc.modifiedAt !== plan.version &&
          !(undo && moving.restored(current, ticket, plan, doc.modifiedAt, batch.expires)))
      )
        fail(409, 'AI_STALE', '版本已变化，请核对原文');
      const result = runtime().notes.saveNote(
        id,
        undo ? plan.before : plan.after,
        doc.modifiedAt,
        undo ? plan.undoId : plan.requestId,
      );
      plan.version = result.modifiedAt;
      plan.status = undo ? 'restored' : 'saved';
      return { status: plan.status };
    });
  });
  app.delete('/api/ai/approvals/:id', async (req) => {
    const id = z.strictObject({ id: z.uuid() }).parse(req.params).id;
    if (cache.get(id)?.owner === owner(req)) cache.delete(id);
    return { ok: true };
  });
  app.addHook('onClose', async () => {
    cache.clear();
  });
  return sweep;
}
