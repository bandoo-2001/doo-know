import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { workspaceRead } from '../../../packages/core/workspace/gate.js';
import { toDooDate, toDooId, type ToDooService } from '../../../shared/to-doo-contracts.js';
import type { NoteTask, NoteTaskPage } from '../../../shared/note-tasks.js';

const query = z.union([
  z.object({ noteId: toDooId, offset: z.number().int().min(0).default(0) }).strict(),
  z.object({ q: z.string().trim().min(1).max(256), offset: z.int().min(0).default(0) }).strict(),
  z
    .object({
      from: toDooDate,
      to: toDooDate,
      start: z.string().datetime(),
      end: z.string().datetime(),
    })
    .strict(),
]);

// Owner UI only. Use the verified local projection and never send a full task
// snapshot, source text or attachment metadata to the command palette.
export function registerNoteTasks(
  app: FastifyInstance,
  db: AppDatabase,
  service: () => ToDooService,
) {
  app.post('/api/to-doo/note-tasks', async (req): Promise<NoteTaskPage> => {
    const input = query.parse(req.body);
    return workspaceRead(db, { kind: 'to-doo.note-tasks' }, async () => {
      const current = service();
      if (!current.getVersion) throw Error('当前 To Doo 服务无法核对数据版本');
      const version = current.getVersion();
      const period = 'from' in input;
      const note = 'noteId' in input;
      const limit = period ? 100 : note ? 50 : 10;
      // Rank before LIMIT. Otherwise ten recent descriptions can hide an
      // exact task title, especially when the exact match is already done.
      const relevance =
        'q' in input
          ? `CASE WHEN lower(title)=lower(@q) THEN 0 WHEN instr(lower(title),lower(@q))=1 THEN 1
           WHEN instr(lower(title),lower(@q))>0 THEN 2 ELSE 3 END,`
          : '';
      const clause = note
        ? "(json_extract(t.data,'$.source.noteId')=@noteId OR EXISTS (SELECT 1 FROM json_each(t.data,'$.noteRefs') r WHERE json_extract(r.value,'$.noteId')=@noteId))"
        : 'q' in input
          ? "(instr(lower(json_extract(t.data,'$.title')),lower(@q)) OR instr(lower(json_extract(t.data,'$.description')),lower(@q)) OR instr(lower(json_extract(o.data,'$.titleOverride')),lower(@q)))"
          : `((json_extract(o.data,'$.status')='done' AND json_extract(o.data,'$.completedAt')>=@start AND json_extract(o.data,'$.completedAt')<@end)
       OR (json_extract(o.data,'$.status') IN ('todo','doing','blocked') AND (
       json_extract(o.data,'$.scheduledDate') BETWEEN @from AND @to OR
       json_extract(o.data,'$.due.date') BETWEEN @from AND @to OR
       o.id IN (SELECT json_extract(b.data,'$.occurrenceId') FROM todo_entities b WHERE b.kind='timeBlock' AND json_extract(b.data,'$.deletedAt') IS NULL AND json_extract(b.data,'$.start.date') BETWEEN @from AND @to))))`;
      // For a recurring definition show the earliest unfinished occurrence,
      // or its most recent finished occurrence. Period reports count instances.
      const rows = db
        .prepare(
          `WITH matches AS (
       SELECT t.id task,o.id occurrence,o.revision,
        coalesce(json_extract(o.data,'$.titleOverride'),json_extract(t.data,'$.title')) title,
        json_extract(t.data,'$.listId') list,json_extract(o.data,'$.status') status,
        coalesce(json_extract(o.data,'$.scheduledDate'),json_extract(o.data,'$.due.date')) date,
        json_extract(o.data,'$.updatedAt') updated,
        ${note ? "CASE WHEN json_extract(t.data,'$.source.noteId')=@noteId THEN json_extract(t.data,'$.source.startLineHint') END sourceLine, CASE WHEN json_extract(t.data,'$.source.noteId')=@noteId THEN substr(json_extract(t.data,'$.source.quote'),1,512) END quote" : 'NULL sourceLine,NULL quote'}
       FROM todo_entities t JOIN todo_entities o ON o.kind='occurrence' AND json_extract(o.data,'$.taskId')=t.id
       WHERE t.kind='task' AND json_extract(t.data,'$.deletedAt') IS NULL AND json_extract(t.data,'$.archivedAt') IS NULL
       AND json_extract(o.data,'$.deletedAt') IS NULL AND json_extract(o.data,'$.status') NOT IN ('cancelled','skipped') AND ${clause}
     ), ranked AS (
       SELECT *,row_number() OVER (PARTITION BY ${period ? 'occurrence' : 'task'} ORDER BY status='done', CASE WHEN status!='done' THEN date END, updated DESC, occurrence) rn FROM matches
     )
     SELECT task,title,list,occurrence,revision,status,date,sourceLine,quote,
       count(*) OVER () total,sum(status='done') OVER () done FROM ranked WHERE rn=1
     ORDER BY ${relevance} status='done',updated DESC,occurrence LIMIT @limit OFFSET @offset`,
        )
        .all({ ...input, limit, offset: period ? 0 : input.offset }) as (NoteTask & {
        total: number;
        done: number;
      })[];
      const schedule = period
        ? (db
            .prepare(
              `
        SELECT json_extract(b.data,'$.start.date') date, json_extract(b.data,'$.start.time') time,
          coalesce(nullif(json_extract(b.data,'$.title'),''),json_extract(o.data,'$.titleOverride'),json_extract(t.data,'$.title'),'日程') title
        FROM todo_entities b
        LEFT JOIN todo_entities o ON o.kind='occurrence' AND o.id=json_extract(b.data,'$.occurrenceId')
        LEFT JOIN todo_entities t ON t.kind='task' AND t.id=json_extract(o.data,'$.taskId')
        WHERE b.kind IN ('timeBlock','calendarEvent') AND json_extract(b.data,'$.deletedAt') IS NULL
          AND json_extract(b.data,'$.start.date') BETWEEN ? AND ?
          AND (json_extract(b.data,'$.occurrenceId') IS NULL OR
            (t.id IS NOT NULL AND json_extract(t.data,'$.deletedAt') IS NULL AND json_extract(t.data,'$.archivedAt') IS NULL
             AND json_extract(o.data,'$.deletedAt') IS NULL AND json_extract(o.data,'$.status') NOT IN ('cancelled','skipped')))
        ORDER BY date,time,b.id LIMIT 101
      `,
            )
            .all(input.from, input.to) as NoteTaskPage['schedule'])
        : undefined;
      return {
        schedule,
        version,
        total: rows[0]?.total ?? 0,
        done: rows[0]?.done ?? 0,
        items: rows.map(({ total, done, ...row }) => row),
      };
    });
  });
}
