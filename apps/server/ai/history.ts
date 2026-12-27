import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import {
  listKnowledgeDataDirectories,
  readKnowledgeDataFile,
  writeKnowledgeDataFile,
} from '../../../packages/core/knowledge-data.js';
import { workspaceReadSync, workspaceWriteSync } from '../../../packages/core/workspace/gate.js';
import { aiJobs, type AiThread, type AiTurn } from '../../../shared/ai-contracts.js';
import { toDooDate, toDooId } from '../../../shared/to-doo-contracts.js';
import { projectSchema } from './projects.js';
import { folderPath } from './models.js';

export const proposal = z
  .object({
    source: z.int().positive(),
    title: z.string().trim().min(1).max(160),
    tags: z.array(z.string().trim().min(1).max(80)).max(15),
    folder: folderPath.default(''),
    related: z.array(z.int().positive()).max(12).default([]),
  })
  .strict();

const source = z
  .object({
    index: z.int().min(1).max(32),
    title: z.string().max(1024),
    kind: z.enum(['note', 'selection', 'tasks', 'memory', 'history', 'office', 'project']),
    officeId: toDooId.optional(),
    segment: z.int().nonnegative().optional(),
    cell: z
      .string()
      .regex(/^[A-Z]{1,3}[1-9][0-9]{0,6}$/)
      .optional(),
    location: z.string().max(256).optional(),
    noteId: toDooId.optional(),
    path: z.string().max(2048).optional(),
    line: z.int().positive().optional(),
    hash: z.string().max(128).optional(),
  })
  .strict();
const turn = z
  .object({
    project: projectSchema.optional(),
    meeting: z.boolean().optional(),
    id: z.uuid(),
    created: z.iso.datetime(),
    model: z.string().max(340),
    job: z.enum(Object.keys(aiJobs) as (keyof typeof aiJobs)[]),
    question: z.string().max(4000),
    answer: z.string().max(48000),
    sources: z.array(source).max(32),
    citations: z.array(z.int().positive()).max(32),
    tasks: z
      .array(
        z
          .object({
            title: z.string().min(1).max(256),
            date: toDooDate.optional(),
            source: z.int().positive().optional(),
          })
          .strict(),
      )
      .max(30),
    proposals: z.array(proposal).max(12).optional(),
    warning: z.string().max(2048),
    input: z.int().nonnegative(),
    output: z.int().nonnegative(),
    cost: z.number().nonnegative(),
    estimated: z.boolean(),
  })
  .strict();
const archive = z
  .object({
    format: z.literal(1),
    title: z.string().min(1).max(160),
    turns: z.array(turn).min(1).max(2000),
  })
  .strict();
const location = 'apps/assistant/conversations';
const archivePath = (id: string) => location + '/' + z.uuid().parse(id) + '/conversation.json';
const maxArchive = 16 * 1024 * 1024;
function libraryKey(owner: string, binding: string) {
  return createHash('sha256')
    .update(JSON.stringify([owner, binding]))
    .digest('hex');
}
export function aiHistory(db: AppDatabase, root: () => string, binding?: () => string) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS ai_threads(owner TEXT,id TEXT,title TEXT,updated TEXT,count INTEGER,PRIMARY KEY(owner,id));' +
      'CREATE INDEX IF NOT EXISTS ai_threads_updated ON ai_threads(owner,updated DESC,id);' +
      'CREATE TABLE IF NOT EXISTS ai_turns(owner TEXT,thread TEXT,seq INTEGER,context TEXT,data TEXT,PRIMARY KEY(owner,thread,seq));',
  );
  // Do not infer ownership from thread titles, schedule names or note paths.
  // Existing source-free conversations can be attributed only on a first binding.
  db.transaction(() => {
    if (
      db
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='ai_thread_libraries' AND type='table'")
        .get()
    )
      return;
    db.exec(`CREATE TABLE ai_thread_libraries(
      owner TEXT NOT NULL,thread TEXT NOT NULL,scope TEXT NOT NULL,
      PRIMARY KEY(owner,thread),
      FOREIGN KEY(owner,thread) REFERENCES ai_threads(owner,id) ON DELETE CASCADE
    )`);
    const initial = db
      .prepare('SELECT knowledge_root FROM platform_settings WHERE id=1 AND binding_version=1')
      .pluck()
      .get();
    if (typeof initial !== 'string') return;
    const fill = db.prepare(
      'INSERT INTO ai_thread_libraries SELECT owner,id,? FROM ai_threads WHERE owner=?',
    );
    for (const { owner } of db.prepare('SELECT DISTINCT owner FROM ai_threads').all() as {
      owner: string;
    }[])
      fill.run(libraryKey(owner, JSON.stringify([initial, 1])), owner);
  }).immediate();
  const currentScope = (owner: string) => libraryKey(owner, binding?.() ?? root());
  function bindThread(owner: string, thread: string) {
    db.prepare('INSERT INTO ai_thread_libraries(owner,thread,scope) VALUES(?,?,?)').run(
      owner,
      thread,
      currentScope(owner),
    );
  }
  const info = (owner: string, id: string) => {
    const thread = db
      .prepare(
        `SELECT t.id,t.title,t.updated,t.count FROM ai_threads t
        LEFT JOIN ai_thread_libraries l ON t.owner=l.owner AND t.id=l.thread
        WHERE t.owner=? AND t.id=? AND (l.scope IS NULL OR l.scope=?)`,
      )
      .get(owner, id, currentScope(owner)) as AiThread | undefined;
    if (!thread) fail(404, 'AI_THREAD', '会话不存在，请新建会话');
    return thread;
  };
  function list(owner: string, offset: number) {
    return db
      .prepare(
        `SELECT t.id,t.title,t.updated,t.count FROM ai_threads t
         LEFT JOIN ai_thread_libraries l ON t.owner=l.owner AND t.id=l.thread
         WHERE t.owner=? AND (l.scope IS NULL OR l.scope=?)
         ORDER BY t.updated DESC,t.id LIMIT 31 OFFSET ?`,
      )
      .all(owner, currentScope(owner), offset) as AiThread[];
  }
  function page(owner: string, id: string, before: number) {
    const thread = info(owner, id);
    const messages = db
      .prepare(
        'SELECT data,seq FROM ai_turns WHERE owner=? AND thread=? AND seq<? ORDER BY seq DESC LIMIT 20',
      )
      .all(owner, id, before) as { data: string; seq: number }[];
    const start = messages.at(-1)?.seq ?? 1;
    return {
      thread,
      before: start > 1 ? start : undefined,
      turns: messages.reverse().map((m) => JSON.parse(m.data) as AiTurn),
    };
  }
  function recent(owner: string, id: string, context: string) {
    const rows = db
      .prepare(
        'SELECT data,context FROM ai_turns WHERE owner=? AND thread=? ORDER BY seq DESC LIMIT 3',
      )
      .all(owner, id) as { data: string; context: string }[];
    const previous: AiTurn[] = [];
    for (const row of rows) {
      if (row.context !== context) break;
      previous.unshift(JSON.parse(row.data));
    }
    return previous;
  }
  function append(
    owner: string,
    target: string | undefined,
    expected: number,
    context: string,
    message: AiTurn,
    onCommit?: (id: string) => void,
  ) {
    const id = target ?? randomUUID();
    db.transaction(() => {
      if (!target) {
        db.prepare('INSERT INTO ai_threads VALUES(?,?,?,?,0)').run(
          owner,
          id,
          message.question.slice(0, 80),
          message.created,
        );
        bindThread(owner, id);
      } else {
        const saved = db
          .prepare('SELECT scope FROM ai_thread_libraries WHERE owner=? AND thread=?')
          .pluck()
          .get(owner, id);
        if (saved && saved !== currentScope(owner))
          fail(409, 'AI_CHANGED', '会话所属的知识库已切换，请开始新对话');
      }
      if (
        !db
          .prepare(
            'UPDATE ai_threads SET updated=?,count=count+1 WHERE owner=? AND id=? AND count=?',
          )
          .run(message.created, owner, id, expected).changes
      )
        fail(409, 'AI_CHANGED', '会话已变化，回答未追加，请重新打开');
      db.prepare('INSERT INTO ai_turns VALUES(?,?,?,?,?)').run(
        owner,
        id,
        expected + 1,
        context,
        JSON.stringify(message),
      );
      onCommit?.(id);
    }).immediate();
    return id;
  }
  function remove(owner: string, id: string) {
    db.transaction(() => {
      info(owner, id);
      db.prepare('DELETE FROM ai_thread_libraries WHERE owner=? AND thread=?').run(owner, id);
      db.prepare('DELETE FROM ai_turns WHERE owner=? AND thread=?').run(owner, id);
      db.prepare('DELETE FROM ai_threads WHERE owner=? AND id=?').run(owner, id);
    }).immediate();
  }
  // Export immutable, manually requested snapshots only. Never trust an imported
  // turn as model context or import connection, scheduler or billing state.
  function publish(owner: string, id: string) {
    return workspaceWriteSync(db, { kind: 'ai.archive' }, () => {
      const thread = info(owner, id);
      const size = db
        .prepare(
          'SELECT sum(length(cast(data as blob))) bytes FROM ai_turns WHERE owner=? AND thread=?',
        )
        .get(owner, id) as { bytes: number };
      if (size.bytes > maxArchive || thread.count > 2000)
        fail(413, 'AI_ARCHIVE', '会话过长，请使用完整加密备份');
      const rows = db
        .prepare('SELECT data FROM ai_turns WHERE owner=? AND thread=? ORDER BY seq')
        .all(owner, id) as { data: string }[];
      const raw = JSON.stringify(
        archive.parse({
          format: 1,
          title: thread.title,
          turns: rows.map((r) => JSON.parse(r.data)),
        }),
      );
      if (Buffer.byteLength(raw) > maxArchive)
        fail(413, 'AI_ARCHIVE', '会话过长，请使用完整加密备份');
      const digest = createHash('sha256').update(raw).digest('hex');
      const file = archivePath(id);
      const previous = readKnowledgeDataFile(root(), file, maxArchive);
      if (previous) {
        if (previous.toString() === raw) return { id };
        const old = archive.parse(JSON.parse(previous.toString()));
        if (
          old.turns.length > rows.length ||
          old.turns.some(
            (t, i) => JSON.stringify(t) !== JSON.stringify(turn.parse(JSON.parse(rows[i].data))),
          )
        )
          fail(409, 'AI_CONFLICT', '库内有不同版本，已保留原文件');
      }
      writeKnowledgeDataFile(
        root(),
        file,
        raw,
        previous ? createHash('sha256').update(previous).digest('hex') : null,
      );
      return { id, digest };
    });
  }
  function snapshots(offset: number) {
    return workspaceReadSync(db, { kind: 'ai.archives' }, () =>
      listKnowledgeDataDirectories(root(), location)
        .filter((v) => z.uuid().safeParse(v).success)
        .slice(offset, offset + 31)
        .map((id) => {
          try {
            const doc = load(id);
            return {
              id,
              title: doc.title,
              updated: doc.turns.at(-1)!.created,
              count: doc.turns.length,
            };
          } catch {
            return { id, title: '归档无法读取', updated: '', count: 0 };
          }
        }),
    );
  }
  function load(id: string) {
    const data = readKnowledgeDataFile(root(), archivePath(id), maxArchive);
    if (!data) fail(404, 'AI_ARCHIVE', '未找到归档');
    try {
      return archive.parse(JSON.parse(data.toString()));
    } catch {
      return fail(400, 'AI_ARCHIVE', '归档格式无效');
    }
  }
  function restore(owner: string, id: string) {
    return workspaceReadSync(db, { kind: 'ai.restore' }, () => {
      const doc = load(id);
      const thread = randomUUID();
      db.transaction(() => {
        db.prepare('INSERT INTO ai_threads VALUES(?,?,?,?,?)').run(
          owner,
          thread,
          doc.title,
          new Date().toISOString(),
          doc.turns.length,
        );
        bindThread(owner, thread);
        const insert = db.prepare('INSERT INTO ai_turns VALUES(?,?,?,?,?)');
        for (const [i, item] of doc.turns.entries())
          insert.run(owner, thread, i + 1, '', JSON.stringify({ ...item, id: randomUUID() }));
      }).immediate();
      return { id: thread };
    });
  }
  return { list, page, info, recent, append, remove, publish, restore, snapshots };
}
export type History = ReturnType<typeof aiHistory>;
