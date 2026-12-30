import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import type { AnswerReview, StudyTopic, ModelReport } from '../../../shared/assistant-study.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { calendarDay } from './models.js';

const feedback = z.strictObject({
  turnId: z.uuid(),
  pending: z.boolean(),
  revision: z.int().nonnegative(),
  feedback: z.enum(['helpful', 'citation', 'incomplete', 'incorrect']).optional(),
});

export function studyTools(db: AppDatabase, scopeOf: (owner: string) => string) {
  db.exec(`CREATE TABLE IF NOT EXISTS ai_answer_reviews(
    owner TEXT NOT NULL,thread TEXT NOT NULL,seq INTEGER NOT NULL,
    feedback TEXT,pending INTEGER NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(owner,thread,seq),
    FOREIGN KEY(owner,thread,seq) REFERENCES ai_turns(owner,thread,seq) ON DELETE CASCADE)`);
  function rate(owner: string, thread: string, raw: unknown): AnswerReview {
    const patch = feedback.parse(raw);
    return db
      .transaction(() => {
        const row = db
          .prepare(
            `SELECT a.seq,coalesce(r.revision,0) revision
        FROM ai_turns a
        JOIN ai_thread_libraries l ON l.owner=a.owner AND l.thread=a.thread
        LEFT JOIN ai_answer_reviews r ON r.owner=a.owner AND r.thread=a.thread AND r.seq=a.seq
        WHERE a.owner=? AND a.thread=? AND l.scope=? AND json_extract(a.data,'$.id')=?`,
          )
          .get(owner, thread, scopeOf(owner), patch.turnId) as
          | { seq: number; revision: number }
          | undefined;
        if (!row) fail(404, 'AI_TURN', '当前知识库中找不到这条回答');
        if (row.revision !== patch.revision)
          fail(409, 'AI_FEEDBACK_CHANGED', '另一页面已更新这条记录，请重新打开会话。');
        const revision = patch.revision + 1;
        db.prepare(
          `INSERT INTO ai_answer_reviews VALUES(?,?,?,?,?,?)
        ON CONFLICT(owner,thread,seq) DO UPDATE SET feedback=excluded.feedback,
        pending=excluded.pending,revision=excluded.revision`,
        ).run(owner, thread, row.seq, patch.feedback ?? null, Number(patch.pending), revision);
        return { feedback: patch.feedback, pending: patch.pending, revision };
      })
      .immediate();
  }
  function topics(owner: string) {
    return db
      .prepare(
        `WITH linked AS (
        SELECT n.id,n.path,t.id threadId,t.updated,t.count turns,
          count(*) OVER(PARTITION BY n.id) count,
          row_number() OVER(PARTITION BY n.id ORDER BY t.updated DESC,t.id) pos
        FROM ai_threads t JOIN ai_thread_options o ON o.owner=t.owner AND o.thread=t.id
        JOIN ai_thread_libraries l ON l.thread=t.id AND l.owner=t.owner
        JOIN notes n ON n.id=o.topic AND n.active=1
        WHERE t.owner=@owner AND l.scope=@scope AND lower(n.path) LIKE '%.md')
        SELECT x.id,x.path,x.count,x.updated,x.threadId,substr(json_extract(a.data,'$.question'),1,160) latest
        FROM linked x JOIN ai_turns a ON a.owner=@owner AND a.thread=x.threadId AND a.seq=x.turns
        WHERE x.pos=1 ORDER BY x.updated DESC,x.id`,
      )
      .all({ owner, scope: scopeOf(owner) }) as StudyTopic[];
  }
  function report(owner: string) {
    const month = calendarDay().slice(0, 7);
    return db
      .prepare(
        `WITH usage AS (
        SELECT u.model model,t.label label,count(*) calls,
          sum(CASE WHEN t.outcome!='success' THEN 1 ELSE 0 END) failed,
          sum(t.outcome='cancelled') cancelled,sum(t.outcome='timeout') timeouts,
          sum(t.outcome NOT IN ('success','cancelled','timeout')) errors,
          avg(t.elapsed) avgMs, sum(u.cost) cost
        FROM ai_usage u JOIN ai_timings t ON t.id=u.id WHERE u.owner=@owner AND u.month=@month
        GROUP BY u.model,t.label
      ), votes AS (
        SELECT json_extract(a.data,'$.model') label,
          sum(CASE WHEN r.feedback='helpful' THEN 1 ELSE 0 END) helpful,
          sum(CASE WHEN r.feedback='citation' THEN 1 ELSE 0 END) citation,
          sum(CASE WHEN r.feedback='incomplete' THEN 1 ELSE 0 END) incomplete,
          sum(CASE WHEN r.feedback='incorrect' THEN 1 ELSE 0 END) incorrect
        FROM ai_answer_reviews r JOIN ai_turns a ON a.owner=r.owner AND a.thread=r.thread AND a.seq=r.seq
        JOIN ai_thread_libraries l ON l.thread=r.thread AND l.owner=r.owner
        WHERE r.owner=@owner AND l.scope=@scope AND strftime('%Y-%m',json_extract(a.data,'$.created'),'localtime')=@month
        GROUP BY label
      )
      SELECT u.label model,sum(u.calls) calls,sum(u.failed) failed,
        sum(u.cancelled) cancelled,sum(u.timeouts) timeouts,sum(u.errors) errors,
        round(sum(u.avgMs*u.calls)/sum(u.calls)) avgMs,sum(u.cost) cost,
        coalesce(v.helpful,0) helpful, coalesce(v.citation,0) citation,
        coalesce(v.incomplete,0) incomplete,coalesce(v.incorrect,0) incorrect
      FROM usage u LEFT JOIN votes v ON v.label=u.label GROUP BY u.label ORDER BY calls DESC`,
      )
      .all({ owner, scope: scopeOf(owner), month }) as ModelReport[];
  }
  return { rate, topics, report };
}
