import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { diffLines } from 'diff';
import { z } from 'zod';
import type { OrganizeInput, OrganizationAction } from '../../../shared/organization-contracts.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { webPrincipal } from '../../../packages/core/knowledge/core.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { workspaceReadSync } from '../../../packages/core/workspace/gate.js';
import {
  prepareOrganization,
  readBody,
  type FileChange,
} from '../../../packages/core/organization/plan.js';
import {
  moveAuthority,
  moveFingerprint,
  privateMoves,
  type MoveApproval,
} from '../../../packages/core/organization/move-approval.js';
import { toDooId } from '../../../shared/to-doo-contracts.js';
import { hash, type Runtime } from './evidence.js';

const principal = { ...webPrincipal, scopes: [...webPrincipal.scopes, 'knowledge:organize'] };
type Move = {
  action: Extract<OrganizationAction, { type: 'move_note' }>;
  from: string;
  to: string;
};
type Selection = {
  owner: string;
  scope: string;
  expires: number;
  libraryId: string;
  structureRevision: string;
  moves: Move[];
  batch?: string;
};
const selectionInput = z.strictObject({
  selection: z.uuid(),
  ids: z.array(toDooId).min(1).max(12),
});
const applyInput = z.strictObject({ requestId: z.uuid(), undoOf: z.uuid().optional() });
const stale = () => fail(409, 'AI_EXPIRED', '目录审批已过期或资料库已变化，请重新预览');
const tooLarge = () => fail(413, 'AI_MOVE_LARGE', '关联笔记或改动过多，请缩小移动范围后重新核对');
const expired = (record: { expires: number }) => record.expires <= Date.now();

export function registerMoveApprovals(
  app: FastifyInstance,
  db: AppDatabase,
  runtime: () => Runtime,
  binding: (() => string) | undefined,
  owner: (req: FastifyRequest) => string,
) {
  const selections = new Map<string, Selection>();
  const reviews = new Map<string, { input: OrganizeInput; approval: MoveApproval }>();
  const sweep = () => {
    for (const [id, item] of selections) if (expired(item)) selections.delete(id);
    for (const [id, item] of reviews) if (expired(item.approval)) reviews.delete(id);
  };
  app.addHook('onClose', async () => {
    selections.clear();
    reviews.clear();
  });
  function authority() {
    const current = moveAuthority(runtime().config, db);
    if (binding && binding() !== current.binding) stale();
    return current;
  }
  function select(
    user: string,
    context: { libraryId: string; structureRevision: string },
    moves: Move[],
    ticket?: string,
  ) {
    if (selections.size >= 80) selections.delete(selections.keys().next().value!);
    const key = randomUUID();
    selections.set(key, {
      owner: hash(user),
      scope: authority().scope,
      expires: Date.now() + 15 * 60000,
      libraryId: context.libraryId,
      structureRevision: context.structureRevision,
      moves,
      batch: ticket ? hash(ticket) : undefined,
    });
    return key;
  }

  // The exact set of incoming references depends on the combination of moves.
  // Plan once for the checked selection, using the same planner as the worker.
  app.post(
    '/api/ai/move-review',
    {
      bodyLimit: 8192,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req) => {
      const user = hash(owner(req));
      const { selection, ids } = selectionInput.parse(req.body);
      sweep();
      return workspaceReadSync(db, { kind: 'ai.approval.move-review' }, () => {
        const current = authority();
        const batch = selections.get(selection);
        if (!batch || batch.owner !== user || batch.scope !== current.scope) return stale();
        const selected = batch.moves.filter((m) => ids.includes(m.action.noteId));
        if (
          selected.length !== ids.length ||
          new Set(ids).size !== ids.length ||
          new Set(selected.map((m) => m.to)).size !== ids.length
        )
          fail(409, 'AI_MOVE_SCOPE', '请选择不重复的笔记和目标路径');
        if (reviews.size >= 48) fail(429, 'AI_REVIEW_LIMIT', '待确认的目录变更多，请稍后重试');
        const requestId = randomUUID();
        const input: OrganizeInput = {
          requestId: 'ai-move-' + requestId,
          libraryId: batch.libraryId,
          expectedStructureRevision: batch.structureRevision,
          actions: selected.map((m) => m.action),
        };
        const rt = runtime();
        rt.notes.scan();
        const manifest = prepareOrganization(rt.config, db, principal, input, randomUUID());
        const files = privateMoves(db, current.binding, manifest);
        for (const m of selected)
          if (!files.some((f) => f.id === m.action.noteId && f.from === m.from && f.to === m.to))
            fail(409, 'AI_STALE', '笔记或目录已变化，请重新预览');
        if (files.length > 128) return tooLarge();
        let size = 0;
        const changes = files.map((file) => {
          let delta = '';
          if (file.afterContent !== undefined) {
            const before = readBody(rt.config, file.from);
            if (before.hash !== file.before.hash)
              fail(409, 'AI_STALE', '关联笔记已变化，请重新预览');
            size += before.evidence.size + Buffer.byteLength(file.afterContent);
            if (size > 8 * 1024 * 1024) return tooLarge();
            const diff = diffLines(before.content, file.afterContent, {
              maxEditLength: 512,
              timeout: 80,
            });
            if (!diff) return tooLarge();
            delta = diff
              .filter((d) => d.added || d.removed)
              .map((d) =>
                d.value
                  .replace(/\n$/, '')
                  .split('\n')
                  .map((s) => (d.added ? '+ ' : '− ') + s)
                  .join('\n'),
              )
              .join('\n');
          }
          return { id: file.id, from: file.from, to: file.to, delta };
        });
        if (Buffer.byteLength(JSON.stringify(changes)) > 512 * 1024) return tooLarge();
        const approval: MoveApproval = {
          owner: user,
          scope: current.scope,
          expires: batch.expires,
          batch: batch.batch,
          ...moveFingerprint(manifest, files),
        };
        reviews.set(requestId, { input, approval });
        return { requestId, changes, expires: approval.expires };
      });
    },
  );

  // Look up committed or pending work independently of the short-lived preview
  // cache. A dropped HTTP response never requires resubmitting to learn status.
  function lookup(user: string, requestId: string, undoOf?: string) {
    const stored = db
      .prepare(
        `SELECT o.id,j.payload,j.undo_of FROM operations o JOIN organization_jobs j ON j.id=o.id
       WHERE o.principal=? AND o.client_id=? AND o.kind=? AND o.request_id=?`,
      )
      .get(
        principal.id,
        principal.clientId,
        undoOf ? 'organization.undo' : 'organization.organize',
        'ai-move-' + requestId,
      ) as { id: string; payload: string; undo_of: string | null } | undefined;
    if (!stored) return;
    const approval = JSON.parse(stored.payload).moveApproval as MoveApproval | undefined;
    if (!approval || approval.owner !== user || approval.scope !== authority().scope)
      return stale();
    if ((stored.undo_of ?? undefined) !== undoOf)
      fail(409, 'IDEMPOTENCY_CONFLICT', '请求已绑定其他目录操作');
    return runtime().knowledge.organization.operation(principal, { operationId: stored.id });
  }
  app.post('/api/ai/move-status', { bodyLimit: 1024 }, async (req) => {
    const user = hash(owner(req));
    const { requestId, undoOf } = applyInput.parse(req.body);
    return { operation: lookup(user, requestId, undoOf) ?? null };
  });
  app.post('/api/ai/move-apply', { bodyLimit: 1024 }, async (req) => {
    const user = hash(owner(req));
    const { requestId, undoOf } = applyInput.parse(req.body);
    const previous = lookup(user, requestId, undoOf);
    if (previous) return { operation: previous };
    const service = runtime().knowledge.organization;
    if (undoOf) {
      const previous = db
        .prepare(
          'SELECT request_id FROM operations WHERE id=? AND principal=? AND client_id=? AND kind=?',
        )
        .pluck()
        .get(undoOf, principal.id, principal.clientId, 'organization.organize');
      if (
        typeof previous !== 'string' ||
        !previous.startsWith('ai-move-') ||
        lookup(user, previous.slice('ai-move-'.length))?.operationId !== undoOf
      )
        return stale();
      return service.undo(principal, { operationId: undoOf, requestId: 'ai-move-' + requestId });
    }
    sweep();
    const review = reviews.get(requestId);
    if (!review || review.approval.owner !== user || review.approval.scope !== authority().scope)
      return stale();
    const result = await service.submit(principal, review.input, undefined, review.approval);
    reviews.delete(requestId);
    return result;
  });
  // A move and its inverse publish new files. Only accept the changed revision
  // for metadata undo if both committed journals prove this exact transition.
  function restored(
    user: string,
    ticket: string,
    plan: { id: string; path: string; version: string; after: string },
    version: string,
    expires: number,
  ) {
    const row = db
      .prepare(
        `SELECT before.value AS source, after.value AS restored
       FROM organization_jobs m JOIN organization_jobs u ON m.undo_id=u.id AND u.undo_of=m.id
       JOIN json_each(m.manifest,'$.objects') before JOIN json_each(u.manifest,'$.objects') after
       WHERE m.created_at>=? AND m.status='succeeded' AND u.status='succeeded'
       AND json_extract(m.payload,'$.moveApproval.batch')=?
       AND json_extract(m.payload,'$.moveApproval.owner')=?
       AND json_extract(m.payload,'$.moveApproval.scope')=?
       AND json_extract(before.value,'$.id')=? AND json_extract(after.value,'$.id')=?
       AND json_extract(before.value,'$.before.mtime')=? AND json_extract(after.value,'$.published.mtime')=?
       LIMIT 1`,
      )
      .get(
        expires - 15 * 60000,
        hash(ticket),
        hash(user),
        authority().scope,
        plan.id,
        plan.id,
        plan.version,
        version,
      ) as { source: string; restored: string } | undefined;
    if (!row) return false;
    const from = JSON.parse(row.source) as FileChange;
    const to = JSON.parse(row.restored) as FileChange;
    return (
      from.note &&
      to.note &&
      from.from === plan.path &&
      to.to === plan.path &&
      from.to === to.from &&
      from.before.hash === hash(plan.after) &&
      to.afterHash === from.before.hash &&
      from.afterHash === to.before.hash
    );
  }
  return { select, sweep, restored, scope: () => authority().scope };
}
