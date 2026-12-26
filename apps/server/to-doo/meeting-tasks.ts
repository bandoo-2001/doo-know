import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import { safePath } from '../../../packages/core/files.js';
import { workspaceWriteSync } from '../../../packages/core/workspace/gate.js';
import { webPrincipal } from '../../../packages/core/knowledge/core.js';
import { readableSourceVersion } from '../../../packages/core/knowledge/published-note-source.js';
import { readOfficeDocument } from '../../../packages/core/office/documents.js';
import {
  toDooDate,
  toDooId,
  type ToDooService,
  type ToDooTask,
} from '../../../shared/to-doo-contracts.js';

const hash = (...values: unknown[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex');
const normalized = (title: string) =>
  title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const itemSchema = z.strictObject({
  slot: z.int().min(0).max(29),
  title: z.string().trim().min(1).max(256),
  date: toDooDate.optional(),
  source: z
    .strictObject({
      kind: z.enum(['note', 'selection', 'office']),
      id: toDooId,
      hash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .optional(),
      line: z.int().positive().optional(),
    })
    .optional(),
});
type Item = z.infer<typeof itemSchema>;
const common = { turn: z.uuid() };
const approved = {
  ...common,
  scope: z.string().regex(/^[0-9a-f]{64}$/),
  minutesId: toDooId.nullable(),
  item: itemSchema,
};
const schema = z.discriminatedUnion('action', [
  z.strictObject({ ...common, action: z.literal('review'), items: z.array(itemSchema).max(30) }),
  z.strictObject({ ...approved, action: z.literal('create') }),
  z.strictObject({ ...approved, action: z.literal('link'), taskId: toDooId, revision: toDooId }),
]);
const conflict = (message: string) => new HttpError(409, message);
function references(task: ToDooTask, id: string) {
  return task.source?.noteId === id || task.noteRefs.some((ref) => ref.noteId === id);
}

// To Doo owns the tasks, their statuses and all command receipts. This small
// owner-only index remembers explicit choices per proposal, never model text.
export function registerMeetingTasks(
  app: FastifyInstance,
  db: AppDatabase,
  getService: () => ToDooService,
  binding: () => string,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meeting_task_refs(
      scope TEXT NOT NULL, turn TEXT NOT NULL, slot INTEGER NOT NULL,
      source TEXT NOT NULL, task TEXT NOT NULL,
      PRIMARY KEY(scope,turn,slot));
    CREATE INDEX IF NOT EXISTS meeting_source_tasks ON meeting_task_refs(scope,source,task);
  `);
  function notePath(id: string) {
    const path = db.prepare('SELECT path FROM notes WHERE id=? AND active=1').pluck().get(id);
    if (typeof path !== 'string') throw conflict('会议笔记已移动或删除，请重新核对原文');
    return path;
  }
  function minutesFor(scope: string, turn: string) {
    const prefix = 'meeting-note-' + hash(scope, turn) + '-';
    const records = db
      .prepare(
        `SELECT request_id,status,result FROM operations
      WHERE principal=? AND client_id=? AND kind='create' AND request_id GLOB ?
      ORDER BY rowid DESC`,
      )
      .all(webPrincipal.id, webPrincipal.clientId, prefix + '*') as {
      request_id: string;
      status: string;
      result: string | null;
    }[];
    const saved = records.find((r) => r.status === 'succeeded');
    if (saved?.result) {
      const id = toDooId.parse(JSON.parse(saved.result).id);
      return {
        noteRequest: saved.request_id,
        minutes: { id, title: basename(notePath(id), '.md') },
      };
    }
    const pending = records.find((r) => !['failed', 'cancelled'].includes(r.status));
    return { noteRequest: pending?.request_id ?? prefix + records.length, minutes: null };
  }
  app.post('/api/to-doo/meeting-tasks', async (req) => {
    const owner = (req as FastifyRequest & { ownerId?: string }).ownerId;
    if (!owner) throw new HttpError(401, '需要登录');
    const input = schema.parse(req.body);
    return workspaceWriteSync(db, { kind: 'to-doo.meeting-tasks' }, () => {
      const service = getService();
      const { datasetId, settings } = service.snapshot({ kind: 'settings', limit: 1 });
      const workspace = binding(),
        scope = hash(owner, workspace, datasetId);
      const { turn } = input;
      if (input.action !== 'review' && input.scope !== scope)
        throw conflict('知识库或待办数据集已切换，请重新核对');
      const { minutes, noteRequest } = minutesFor(scope, turn);
      if (input.action !== 'review' && input.minutesId !== (minutes?.id ?? null))
        throw conflict('会议纪要已经变化，请刷新关联后重新核对');
      const taskById = (id: string) => service.getEntity('task', id) as ToDooTask | undefined;
      const sourceFor = (item: Item) =>
        item.source ?? (minutes ? { kind: 'note' as const, id: minutes.id } : undefined);
      function keyFor(item: Item) {
        const from = sourceFor(item);
        return from ? (from.kind === 'office' ? 'office:' : 'note:') + from.id : '';
      }
      function brief(task: ToDooTask) {
        const instance = db
          .prepare(
            `SELECT json_extract(data,'$.status') status,
          json_extract(data,'$.due.date') due FROM todo_entities
          WHERE kind='occurrence' AND json_extract(data,'$.taskId')=?
          AND json_extract(data,'$.deletedAt') IS NULL
          ORDER BY CASE json_extract(data,'$.status') WHEN 'done' THEN 1 WHEN 'cancelled' THEN 2 WHEN 'skipped' THEN 2 ELSE 0 END,
          json_extract(data,'$.updatedAt') DESC LIMIT 1`,
          )
          .get(task.id) as { status: string; due: string | null } | undefined;
        return {
          id: task.id,
          revision: task.revision,
          title: task.title,
          status: task.archivedAt ? 'archived' : instance?.status || 'unknown',
          date: instance?.due ?? null,
          linked: !!minutes && references(task, minutes.id),
        };
      }
      const pool = new Map<string, ToDooTask[]>();
      function candidates(item: Item) {
        const source = keyFor(item);
        if (!source) return [];
        if (!pool.has(source)) {
          const records = db
            .prepare(
              `SELECT t.data FROM todo_entities t
            WHERE t.kind='task' AND json_extract(t.data,'$.deletedAt') IS NULL AND
              ((@note IS NOT NULL AND (json_extract(t.data,'$.source.noteId')=@note OR
                EXISTS(SELECT 1 FROM json_each(t.data,'$.noteRefs') ref WHERE json_extract(ref.value,'$.noteId')=@note))) OR
              (@note IS NULL AND t.id IN (SELECT task FROM meeting_task_refs WHERE scope=@scope AND source=@source)))
            ORDER BY json_extract(t.data,'$.updatedAt') DESC`,
            )
            .pluck()
            .all({
              scope,
              source,
              note: source.startsWith('note:') ? source.slice(5) : null,
            }) as string[];
          pool.set(
            source,
            records.map((raw) => JSON.parse(raw) as ToDooTask),
          );
        }
        const title = normalized(item.title);
        return pool.get(source)!.filter((t) => normalized(t.title) === title);
      }
      function assigned(item: Item) {
        const ref = db
          .prepare('SELECT source,task FROM meeting_task_refs WHERE scope=? AND turn=? AND slot=?')
          .get(scope, turn, item.slot) as { source: string; task: string } | undefined;
        if (ref) {
          if (ref.source !== keyFor(item)) throw conflict('任务来源与先前确认的条目不同，请核对');
          const task = taskById(ref.task);
          if (!task || task.deletedAt)
            throw conflict('此前确认的任务已删除，请在 To Doo 中核对或恢复');
          if (ref.source.startsWith('note:') && !references(task, ref.source.slice(5)))
            throw conflict('已跟进的任务取消了原始笔记关联，请在 To Doo 中核对');
          return task;
        }
        // Recover the original AI task workflow for an existing conversation.
        const old = service.getReceipt('ai-' + turn + '-' + item.slot)?.ids[0];
        if (old && item.source && item.source.kind !== 'office') {
          const task = taskById(old);
          if (task && !task.deletedAt && references(task, item.source.id)) return task;
        }
      }
      function review(item: Item) {
        const { slot } = item;
        try {
          const task = assigned(item);
          if (task) return { slot, task: brief(task) };
          const same = candidates(item);
          return { slot, matches: same.slice(0, 10).map(brief), total: same.length };
        } catch (e) {
          if (e instanceof HttpError) return { slot, warning: e.message };
          throw e;
        }
      }
      if (input.action === 'review')
        return { scope, minutes, noteRequest, items: input.items.map(review) };
      const { item } = input;
      const source = sourceFor(item);
      if (!source) throw conflict('该事项没有可核对的来源，请先把会议纪要存为笔记');
      const sourceKey = keyFor(item);
      const [root] = JSON.parse(workspace) as [string];
      const refs: ToDooTask['noteRefs'] = [];
      const from = item.source;
      if (source.kind === 'office') {
        if (!/^file-[0-9a-f]{64}$/.test(source.id)) throw conflict('办公文档标识无效');
        const current = readOfficeDocument(root, source.id);
        if (from?.hash && from.hash !== current.digest)
          throw conflict('会议文档已修改，请重新提取或核对');
      } else {
        const path = notePath(source.id);
        const file = safePath(root, path, 'note');
        if (from?.hash && readableSourceVersion(db, { file }).contentHash !== from.hash)
          throw conflict('会议原文已修改，请重新提取或核对');
        refs.push({
          noteId: source.id,
          role: 'source',
          title: ('会议来源 · ' + basename(path, '.md')).slice(0, 256),
        });
      }
      if (minutes && minutes.id !== source.id)
        refs.push({
          noteId: minutes.id,
          role: 'material',
          title: ('会议纪要 · ' + minutes.title).slice(0, 256),
        });
      const previous = assigned(item);
      if (input.action === 'create' && previous) {
        const current = brief(previous);
        if (
          normalized(current.title) !== normalized(item.title) ||
          current.date !== (item.date || null)
        )
          throw conflict('该事项已有任务，名称或日期与当前输入不同。请刷新后核对，原任务未被改写');
        return { task: current, replayed: true };
      }
      const same = candidates(item);
      if (input.action === 'create' && same.length)
        return { matches: same.slice(0, 10).map(brief), total: same.length };
      let task: ToDooTask | undefined;
      if (input.action === 'create') {
        // The same meeting and normalized action share a durable creation key
        // even across two simultaneous extractions or an interrupted response.
        const requestId = 'meeting-create-' + hash(scope, sourceKey, normalized(item.title));
        const issued = service.getReceipt(requestId);
        if (issued)
          throw conflict('同一事项曾经创建，但任务已删除、改名或取消关联，请核对后再操作');
        const result = service.command({
          requestId,
          action: 'create_task',
          payload: {
            title: item.title,
            due: item.date ? { date: item.date, time: null, timeZone: settings.timeZone } : null,
            noteRefs: refs,
            ...(source.kind === 'office'
              ? { description: '会议资料 · /?file=' + source.id }
              : {
                  source: {
                    noteId: source.id,
                    contentHash: from?.hash ?? null,
                    draft: source.kind === 'selection',
                    quote: '',
                    startLineHint: from?.line,
                  },
                }),
          },
        });
        task = taskById(result.ids[0]);
      } else {
        if (previous ? previous.id !== input.taskId : !same.some((t) => t.id === input.taskId))
          throw conflict('选择的任务与当前来源或事项不匹配，请刷新关联');
        task = taskById(input.taskId);
        if (!task || task.deletedAt || task.archivedAt)
          throw conflict('待办已移除或归档，未修改原任务');
        const missing = refs.filter((r) => !references(task!, r.noteId));
        if (missing.length) {
          if (task.revision !== input.revision)
            throw conflict('任务已被修改，请刷新后重新核对关联');
          if (task.noteRefs.length + missing.length > 100)
            throw conflict('此任务的关联资料已满，请先整理');
          service.command({
            action: 'update_task',
            requestId:
              'meeting-link-' + hash(scope, turn, item.slot, task.id, task.revision, minutes?.id),
            payload: {
              id: task.id,
              expectedRevision: task.revision,
              patch: { noteRefs: [...task.noteRefs, ...missing] },
            },
          });
          task = taskById(task.id);
        } else if (!previous && task.revision !== input.revision)
          throw conflict('任务已被修改，请刷新后重新核对关联');
      }
      if (!task || task.deletedAt) throw conflict('无法确认任务写入结果，请刷新关联');
      db.prepare(
        'INSERT OR IGNORE INTO meeting_task_refs(scope,turn,slot,source,task) VALUES(?,?,?,?,?)',
      ).run(scope, turn, item.slot, sourceKey, task.id);
      if (assigned(item)?.id !== task.id) throw conflict('此条目已有其他关联，请刷新后核对');
      return { task: brief(task) };
    });
  });
}
