import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../../../packages/core/db.js';
import type { AiSchedule, AiScheduleRun } from '../../../shared/ai-contracts.js';
import { fail, KnowledgeError } from '../../../packages/core/knowledge/errors.js';

/** ai_runs remains the once-per-day scheduler gate, including across upgrades.
 * Each manual run or retry owns a separate result, bound only on a successful thread commit. */
export function scheduleRuns(db: AppDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_schedule_results (
      runId TEXT PRIMARY KEY, owner TEXT NOT NULL, id TEXT NOT NULL, day TEXT NOT NULL,
      job TEXT NOT NULL, folder TEXT NOT NULL, time TEXT NOT NULL, startedAt TEXT NOT NULL,
      mode TEXT NOT NULL, state TEXT NOT NULL, status TEXT NOT NULL, threadId TEXT, retryOf TEXT
    );
    CREATE INDEX IF NOT EXISTS ai_schedule_history ON ai_schedule_results(owner,day DESC,id);
    CREATE UNIQUE INDEX IF NOT EXISTS ai_run_retry ON ai_schedule_results(owner,retryOf) WHERE retryOf IS NOT NULL;
    CREATE TABLE IF NOT EXISTS ai_schedule_inputs(owner TEXT NOT NULL, schedule TEXT NOT NULL,
      scope TEXT NOT NULL, digest TEXT NOT NULL,PRIMARY KEY(owner,schedule,scope));
  `);
  function list(owner: string, offset = 0, limit = 31) {
    // Old rows have no reliable thread ID. Never infer identity from a user-editable title.
    return db
      .prepare(
        `
      SELECT r.runId,r.id,r.day,r.job,r.folder,r.time,r.startedAt,r.mode,r.state,r.status,t.id AS threadId,r.retryOf
      FROM ai_schedule_results r LEFT JOIN ai_threads t ON t.owner=r.owner AND t.id=r.threadId
      WHERE r.owner=?
      UNION ALL
      SELECT NULL,id,day,NULL,NULL,NULL,NULL,'legacy','legacy',status,NULL,NULL
      FROM ai_runs old WHERE old.owner=? AND NOT EXISTS(
        SELECT 1 FROM ai_schedule_results r WHERE r.owner=old.owner AND r.id=old.id AND r.day=old.day AND r.mode='scheduled'
      )
      ORDER BY day DESC,startedAt DESC,runId DESC,id ASC LIMIT ? OFFSET ?
    `,
      )
      .all(owner, owner, limit, offset) as AiScheduleRun[];
  }
  function begin(owner: string, s: AiSchedule, day: string, scheduled: boolean, retryOf?: string) {
    const runId = randomUUID();
    db.transaction(() => {
      if (
        retryOf &&
        !db
          .prepare(
            `SELECT 1 FROM ai_schedule_results WHERE runId=? AND owner=? AND id=? AND state='failed'`,
          )
          .get(retryOf, owner, s.id)
      )
        fail(409, 'AI_RETRY', '原执行记录已变化，请刷新结果');
      const result = db
        .prepare(
          `INSERT OR IGNORE INTO ai_schedule_results(runId,owner,id,day,job,folder,time,startedAt,mode,state,status,retryOf)
        VALUES(?,?,?,?,?,?,?,?,?,'running','运行中',?)`,
        )
        .run(
          runId,
          owner,
          s.id,
          day,
          s.job,
          s.folder,
          s.time,
          new Date().toISOString(),
          scheduled ? 'scheduled' : retryOf ? 'retry' : 'manual',
          retryOf ?? null,
        );
      if (!result.changes) fail(409, 'AI_RETRY', '已经重试过本次执行，请核对最新结果');
    }).immediate();
    return {
      runId,
      skipIfSame(scope: string, digest: string) {
        if (!scheduled || !s.changesOnly) return false;
        const previous = db
          .prepare('SELECT digest FROM ai_schedule_inputs WHERE owner=? AND schedule=? AND scope=?')
          .pluck()
          .get(owner, s.id, scope);
        if (previous !== digest) return false;
        db.prepare(
          "UPDATE ai_schedule_results SET state='skipped',status='内容无变化，已跳过' WHERE runId=? AND state='running'",
        ).run(runId);
        db.prepare(
          "UPDATE ai_runs SET status='内容无变化，已跳过' WHERE owner=? AND id=? AND day=?",
        ).run(owner, s.id, day);
        return true;
      },
      complete(threadId: string, scope?: string, digest?: string) {
        const updated = db
          .prepare(
            `UPDATE ai_schedule_results SET threadId=?,state='success',status='已生成' WHERE owner=? AND runId=? AND state='running'`,
          )
          .run(threadId, owner, runId);
        if (!updated.changes) fail(409, 'AI_CHANGED', '执行状态已变化，未保存本次结果');
        if (scheduled && scope && digest)
          db.prepare(
            `INSERT INTO ai_schedule_inputs VALUES(?,?,?,?)
          ON CONFLICT(owner,schedule,scope) DO UPDATE SET digest=excluded.digest`,
          ).run(owner, s.id, scope, digest);
      },
      reject(e: unknown) {
        const status = e instanceof KnowledgeError ? e.message : '未完成，请检查本机模型或资料范围';
        db.prepare(
          `UPDATE ai_schedule_results SET state='failed',status=? WHERE owner=? AND runId=? AND state='running'`,
        ).run(status, owner, runId);
      },
    };
  }
  return { list, begin };
}
