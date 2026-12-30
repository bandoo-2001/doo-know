import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { calendarDay } from './models.js';
import type { Bookmark, StudyCard, Activity } from '../../../shared/assistant-records.js';

const ref = { thread: z.uuid(), turnId: z.uuid() };
const revision = z.int().nonnegative();
const card = z.strictObject({
  ...ref,
  revision,
  question: z.string().trim().min(1).max(4000),
  detail: z.string().trim().max(6000),
  due: z.iso.date(),
  mastered: z.boolean(),
});
const record = z.strictObject({
  ...ref,
  requestId: z.string().regex(/^[0-9a-z_-]{1,128}$/i),
  kind: z.enum([
    'note',
    'topic',
    'blog',
    'task',
    'plan',
    'undo',
    'edit',
    'meeting',
    'organize',
    'move',
  ]),
  label: z.string().trim().min(1).max(300),
  state: z.enum(['check', 'done', 'skipped', 'failed']),
  resource: z.string().max(256).optional(),
});
const keySchema = z.object({ key: z.string().regex(/^(media-[a-f0-9]{64}|voice-[a-f0-9-]{36})$/) });
const progress = z.strictObject({
  revision,
  offset: z.int().min(0).max(100000000),
  stamps: z.array(z.int().nonnegative().max(100000000)).max(128),
});
export function registerRecords(
  app: FastifyInstance,
  db: AppDatabase,
  owner: (req: FastifyRequest) => string,
  scope: (user: string) => string,
  receipt: (id: string) => string | undefined,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_study_cards(owner TEXT,thread TEXT,seq INTEGER,revision INTEGER NOT NULL,question TEXT,detail TEXT,due TEXT,mastered INTEGER,
      PRIMARY KEY(owner,thread,seq),FOREIGN KEY(owner,thread,seq) REFERENCES ai_turns(owner,thread,seq) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS ai_activity(owner TEXT,thread TEXT,seq INTEGER,requestId TEXT,kind TEXT,label TEXT,state TEXT,resource TEXT,at INTEGER,
      PRIMARY KEY(owner,thread,seq,requestId,kind),FOREIGN KEY(owner,thread,seq) REFERENCES ai_turns(owner,thread,seq) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS ai_positions(scope TEXT,key TEXT,revision INTEGER,offset INTEGER,stamps TEXT,updated INTEGER,PRIMARY KEY(scope,key));
  `);
  const seqOf = (user: string, thread: string, turnId: string) => {
    const seq = db
      .prepare(
        `SELECT a.seq FROM ai_turns a JOIN ai_thread_libraries l ON a.owner=l.owner AND a.thread=l.thread
      WHERE a.owner=? AND a.thread=? AND l.scope=? AND json_extract(a.data,'$.id')=?`,
      )
      .pluck()
      .get(user, thread, scope(user), turnId);
    if (typeof seq !== 'number') fail(404, 'AI_TURN', '未找到此知识库里的原回答');
    return seq;
  };
  const join = ` JOIN ai_thread_libraries l ON c.thread=l.thread AND c.owner=l.owner
     JOIN ai_turns a ON c.thread=a.thread AND c.owner=a.owner AND c.seq=a.seq `;
  const list = (user: string) => {
    const items = db
      .prepare(
        `SELECT c.thread,c.seq,json_extract(a.data,'$.id') turnId,o.topic, c.question,c.detail,c.due,c.mastered,c.revision
      FROM ai_study_cards c ${join} LEFT JOIN ai_thread_options o ON c.owner=o.owner AND c.thread=o.thread
      WHERE c.owner=? AND l.scope=? ORDER BY c.mastered,c.due,c.seq`,
      )
      .all(user, scope(user)) as StudyCard[];
    return { day: calendarDay(), items: items.map((i) => ({ ...i, mastered: !!i.mastered })) };
  };
  app.get('/api/ai/cards', (req) => list(owner(req)));
  app.get('/api/ai/alerts', (req) => {
    const user = owner(req);
    return db
      .prepare(
        `SELECT c.thread,c.due,c.revision,c.seq,substr(c.question,1,100) question FROM ai_study_cards c
          JOIN ai_thread_libraries l ON l.thread=c.thread AND l.owner=c.owner WHERE l.scope=? AND c.owner=? AND c.due<=? AND c.mastered=0
          ORDER BY c.due,c.thread,c.seq LIMIT 500`,
      )
      .all(scope(user), user, calendarDay());
  });
  app.post('/api/ai/cards', { bodyLimit: 50000 }, (req) => {
    const user = owner(req),
      v = card.parse(req.body);
    return db
      .transaction(() => {
        const seq = seqOf(user, v.thread, v.turnId);
        const old = db
          .prepare('SELECT revision FROM ai_study_cards WHERE owner=? AND thread=? AND seq=?')
          .pluck()
          .get(user, v.thread, seq);
        if ((old ?? 0) !== v.revision) fail(409, 'AI_CARD', '复习记录已更新，请刷新。');
        if (!old && list(user).items.length >= 500)
          fail(409, 'AI_LIMIT', '本库最多 500 条，请先整理复习记录。');
        db.prepare('INSERT OR REPLACE INTO ai_study_cards VALUES(?,?,?,?,?,?,?,?)').run(
          user,
          v.thread,
          seq,
          v.revision + 1,
          v.question,
          v.detail,
          v.due,
          Number(v.mastered),
        );
        return list(user);
      })
      .immediate();
  });
  app.delete('/api/ai/cards', (req) => {
    const user = owner(req),
      v = z.strictObject({ ...ref, revision }).parse(req.body);
    const result = db
      .prepare('DELETE FROM ai_study_cards WHERE owner=? AND thread=? AND seq=? AND revision=?')
      .run(user, v.thread, seqOf(user, v.thread, v.turnId), v.revision);
    if (!result.changes) fail(409, 'AI_CARD', '复习记录已经变化，请刷新。');
    return list(user);
  });
  app.post('/api/ai/activity', { bodyLimit: 4096 }, (req) => {
    const user = owner(req),
      v = record.parse(req.body),
      seq = seqOf(user, v.thread, v.turnId);
    db.prepare(
      `INSERT INTO ai_activity VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,thread,seq,requestId,kind)
      DO UPDATE SET state=excluded.state,resource=excluded.resource,at=excluded.at,label=excluded.label WHERE ai_activity.state!='done'`,
    ).run(
      user,
      v.thread,
      seq,
      v.requestId,
      v.kind,
      v.label,
      v.state,
      v.resource ?? null,
      Date.now(),
    );
    return { ok: true };
  });
  app.get('/api/ai/activity', (req) => {
    const user = owner(req),
      { thread, offset } = z
        .object({
          thread: z.uuid().optional(),
          offset: z.coerce.number().int().nonnegative().default(0),
        })
        .parse(req.query);
    const items = db
      .prepare(
        `SELECT c.thread,c.seq,json_extract(a.data,'$.id') turnId,c.kind,c.requestId,c.label,c.state,c.at,c.resource
       FROM ai_activity c ${join} WHERE c.owner=@user AND l.scope=@scope AND (@thread IS NULL OR c.thread=@thread) ORDER BY c.at DESC,c.rowid DESC LIMIT 101 OFFSET @offset`,
      )
      .all({ user, thread: thread ?? null, offset, scope: scope(user) }) as Activity[];

    for (const item of items)
      if (item.kind === 'task' && item.requestId.startsWith('ai-' + item.turnId + '-')) {
        const id = receipt(item.requestId);
        if (typeof id === 'string') {
          item.state = 'done';
          item.resource = id;
        }
      }
    return { items: items.slice(0, 100), more: items.length > 100 };
  });
  const path = '/api/ai/positions/:key';
  function position(req: FastifyRequest) {
    const user = owner(req),
      { key } = keySchema.parse(req.params);
    if (
      key.startsWith('voice-') &&
      !db
        .prepare(
          `SELECT 1 FROM ai_turns t JOIN ai_thread_libraries l ON t.owner=l.owner AND t.thread=l.thread WHERE l.scope=? AND t.owner=? AND json_extract(t.data,'$.id')=?`,
        )
        .get(scope(user), user, key.slice(6))
    )
      fail(404, 'AI_TURN', '回答不可用');
    const row = db
      .prepare('SELECT * FROM ai_positions WHERE scope=? AND key=?')
      .get(scope(user), key) as
      | { revision: number; offset: number; stamps: string; updated: number }
      | undefined;
    const result: Bookmark = {
      key,
      revision: row?.revision ?? 0,
      offset: row?.offset ?? 0,
      stamps: row ? JSON.parse(row.stamps) : [],
      updated: row?.updated ?? 0,
    };
    return result;
  }
  app.get(path, position);
  app.put(path, { bodyLimit: 4096 }, (req) =>
    db
      .transaction(() => {
        const v = progress.parse(req.body),
          old = position(req),
          s = scope(owner(req));
        if (v.revision !== old.revision)
          fail(409, 'AI_PROGRESS', '其他设备已更新进度，请先读取新位置。');
        db.prepare('INSERT OR REPLACE INTO ai_positions VALUES(?,?,?,?,?,?)').run(
          s,
          old.key,
          v.revision + 1,
          v.offset,
          JSON.stringify(v.stamps),
          Date.now(),
        );
        db.prepare(
          'DELETE FROM ai_positions WHERE scope=? AND key IN (SELECT key FROM ai_positions WHERE scope=? ORDER BY updated DESC,rowid DESC LIMIT -1 OFFSET 1000)',
        ).run(s, s);
        return position(req);
      })
      .immediate(),
  );
}
