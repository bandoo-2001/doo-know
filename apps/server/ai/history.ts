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
import { studyTools } from './study.js';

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
    kind: z.enum([
      'note',
      'selection',
      'tasks',
      'memory',
      'history',
      'office',
      'project',
      'material',
    ]),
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
    exactLine: z.boolean().optional(),
    startLine: z.int().positive().optional(),
    taskId: toDooId.optional(),
    occurrenceId: toDooId.optional(),
    hash: z.string().max(128).optional(),
  })
  .strict();
const turn = z
  .object({
    research: z.array(z.string().max(300)).min(2).max(4).optional(),
    elapsedMs: z.int().nonnegative().optional(),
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
            parentSlot: z.int().min(0).max(28).optional(),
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
  const study = studyTools(db, currentScope);
  db.exec(`CREATE TABLE IF NOT EXISTS ai_thread_options (
    owner TEXT NOT NULL, thread TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
    topic TEXT, revision INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(owner,thread),
    FOREIGN KEY(owner,thread) REFERENCES ai_threads(owner,id) ON DELETE CASCADE
  )`);
  const threadFields = `SELECT t.id,t.title,t.updated,t.count,o.pinned,o.topic AS topicNote,o.revision
     FROM ai_threads t LEFT JOIN ai_thread_options o ON o.owner=t.owner AND o.thread=t.id
     LEFT JOIN ai_thread_libraries l ON t.owner=l.owner AND t.id=l.thread`;
  function mapped(row: AiThread) {
    return {
      ...row,
      pinned: !!row.pinned,
      revision: row.revision ?? 0,
      topicNote: row.topicNote ?? undefined,
    };
  }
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
        `${threadFields}
        WHERE t.owner=? AND t.id=? AND (l.scope IS NULL OR l.scope=?)`,
      )
      .get(owner, id, currentScope(owner)) as AiThread | undefined;
    if (!thread) fail(404, 'AI_THREAD', '会话不存在，请新建会话');
    return mapped(thread);
  };
  function list(owner: string, offset: number) {
    const rows = db
      .prepare(
        `${threadFields}
         WHERE t.owner=? AND (l.scope IS NULL OR l.scope=?)
         ORDER BY coalesce(o.pinned,0) DESC,t.updated DESC,t.id LIMIT 31 OFFSET ?`,
      )
      .all(owner, currentScope(owner), offset) as AiThread[];
    return rows.map(mapped);
  }
  function requireBound(owner: string, id: string) {
    if (
      !db
        .prepare('SELECT 1 FROM ai_thread_libraries WHERE owner=? AND thread=? AND scope=?')
        .get(owner, id, currentScope(owner))
    )
      fail(409, 'AI_SCOPE', '无法确认会话所属知识库，请新建对话');
  }
  function update(owner: string, id: string, raw: unknown) {
    const patch = z
      .strictObject({
        revision: z.int().nonnegative(),
        pinned: z.boolean().optional(),
        title: z.string().trim().min(1).max(160).optional(),
        topicNote: toDooId.nullable().optional(),
      })
      .parse(raw);
    return db
      .transaction(() => {
        const current = info(owner, id);
        requireBound(owner, id);
        if (current.revision !== patch.revision)
          fail(409, 'AI_CHANGED', '会话设置已变化，请刷新再试');
        if (patch.topicNote) {
          if (
            !db
              .prepare("SELECT 1 FROM notes WHERE id=? AND active=1 AND lower(path) LIKE '%.md'")
              .get(patch.topicNote)
          )
            fail(409, 'AI_TOPIC', '专题笔记已移动或不可用');
          if (
            db
              .prepare(
                "SELECT 1 FROM ai_turns WHERE owner=? AND thread=? AND json_type(data,'$.project')='object' LIMIT 1",
              )
              .get(owner, id)
          )
            fail(409, 'AI_TOPIC', '项目对话保持原有范围，请在普通会话中关联专题');
        }
        if (patch.title)
          db.prepare('UPDATE ai_threads SET title=? WHERE owner=? AND id=?').run(
            patch.title,
            owner,
            id,
          );
        db.prepare(
          `INSERT INTO ai_thread_options(owner,thread,pinned,topic,revision) VALUES(?,?,?,?,?)
        ON CONFLICT(owner,thread) DO UPDATE SET pinned=excluded.pinned,topic=excluded.topic,revision=excluded.revision`,
        ).run(
          owner,
          id,
          Number(patch.pinned ?? current.pinned),
          patch.topicNote === undefined ? (current.topicNote ?? null) : patch.topicNote,
          patch.revision + 1,
        );
        return info(owner, id);
      })
      .immediate();
  }
  function branch(owner: string, id: string, raw: unknown) {
    const { turnId } = z.strictObject({ turnId: z.uuid() }).parse(raw);
    return db
      .transaction(() => {
        const original = info(owner, id);
        requireBound(owner, id);
        const seq = db
          .prepare(
            "SELECT seq FROM ai_turns WHERE owner=? AND thread=? AND json_extract(data,'$.id')=?",
          )
          .pluck()
          .get(owner, id, turnId) as number | undefined;
        if (!seq) fail(409, 'AI_CHANGED', '原回答不可用，请重新打开');
        const total = db
          .prepare(
            'SELECT sum(length(cast(data as blob))) FROM ai_turns WHERE owner=? AND thread=? AND seq<=?',
          )
          .pluck()
          .get(owner, id, seq) as number;
        if (total > maxArchive || seq > 2000) fail(413, 'AI_LONG', '对话过长，请先把重点存为笔记');
        const next = randomUUID();
        db.prepare('INSERT INTO ai_threads VALUES(?,?,?,?,?)').run(
          owner,
          next,
          ('分支 · ' + original.title).slice(0, 160),
          new Date().toISOString(),
          seq,
        );
        bindThread(owner, next);
        // A branch copies text and citations, never actionable approvals or task proposals.
        const rows = db
          .prepare(
            'SELECT seq,data,context FROM ai_turns WHERE owner=? AND thread=? AND seq<=? ORDER BY seq',
          )
          .all(owner, id, seq) as { seq: number; data: string; context: string }[];
        const put = db.prepare('INSERT INTO ai_turns VALUES(?,?,?,?,?)');
        for (const row of rows) {
          const copy: AiTurn = {
            ...JSON.parse(row.data),
            id: randomUUID(),
            tasks: [],
            proposals: undefined,
            meeting: undefined,
          };
          put.run(owner, next, row.seq, row.context, JSON.stringify(copy));
        }
        if (original.topicNote)
          db.prepare('INSERT INTO ai_thread_options(owner,thread,topic) VALUES(?,?,?)').run(
            owner,
            next,
            original.topicNote,
          );
        return { id: next };
      })
      .immediate();
  }
  function page(owner: string, id: string, before: number) {
    const thread = info(owner, id);
    const messages = db
      .prepare(
        `SELECT a.data,a.seq,r.feedback,r.pending,r.revision FROM ai_turns a
           LEFT JOIN ai_answer_reviews r ON r.owner=a.owner AND r.thread=a.thread AND r.seq=a.seq
           WHERE a.owner=? AND a.thread=? AND a.seq<? ORDER BY a.seq DESC LIMIT 20`,
      )
      .all(owner, id, before) as { data: string; seq: number }[];
    const start = messages.at(-1)?.seq ?? 1;
    return {
      thread,
      before: start > 1 ? start : undefined,
      turns: messages.reverse().map((m) => {
        const item = JSON.parse(m.data) as AiTurn;
        if (
          item.job === 'tasks' &&
          !item.meeting &&
          db
            .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todo_transactions'")
            .get()
        ) {
          const prefix = 'ai-' + item.id + '-';
          const done = db
            .prepare(
              `SELECT tx.request_id request, t.id, json_extract(t.data,'$.title') title,json_extract(t.data,'$.parentTaskId') parent
           FROM todo_transactions tx JOIN todo_entities t ON t.kind='task' AND t.id=json_extract(tx.data,'$.ids[0]')
           WHERE tx.request_id GLOB ? AND json_extract(t.data,'$.deletedAt') IS NULL`,
            )
            .all(prefix + '[0-9]*') as {
            request: string;
            id: string;
            title: string;
            parent?: string;
          }[];
          item.completedTasks = done
            .map(({ request, ...t }) => ({ ...t, slot: Number(request.slice(prefix.length)) }))
            .filter((t) => Number.isInteger(t.slot) && t.slot >= 0 && t.slot < 30);
        }
        const row = m as typeof m & {
          feedback?: NonNullable<AiTurn['review']>['feedback'];
          revision?: number;
          pending?: number;
        };
        if (row.revision)
          item.review = {
            feedback: row.feedback || undefined,
            revision: row.revision,
            pending: !!row.pending,
          };
        return item;
      }),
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
      db.prepare('DELETE FROM ai_thread_options WHERE owner=? AND thread=?').run(owner, id);
      db.prepare('DELETE FROM ai_answer_reviews WHERE owner=? AND thread=?').run(owner, id);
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
  return {
    list,
    page,
    info,
    recent,
    append,
    remove,
    publish,
    restore,
    snapshots,
    update,
    branch,
    study,
  };
}
export type History = ReturnType<typeof aiHistory>;
