import type { AppDatabase } from '../../../packages/core/db.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import type { AiPacket, AiTurn } from '../../../shared/ai-contracts.js';
import { hash } from './evidence.js';

type Active = {
  scope: string;
  ctl: AbortController;
  text: string;
  progress?: Extract<AiPacket, { progress: unknown }>['progress'];
};
export function answerRecovery(db: AppDatabase, binding: () => string) {
  // Only IDs and status survive a restart. Never retain an unfinished prompt or partial response on disk.
  db.exec(`CREATE TABLE IF NOT EXISTS ai_answer_jobs(id TEXT PRIMARY KEY,scope TEXT NOT NULL,state TEXT NOT NULL,
      thread TEXT,seq INTEGER,expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ai_answer_expiry ON ai_answer_jobs(expires);`);
  const active = new Map<string, Active>();
  const key = (owner: string) => hash(JSON.stringify([owner, binding()]));
  const sweep = () => db.prepare('DELETE FROM ai_answer_jobs WHERE expires<=?').run(Date.now());
  function start(owner: string, id: string, ctl: AbortController) {
    const scope = key(owner);
    db.prepare("INSERT INTO ai_answer_jobs VALUES(?,?,'running',NULL,NULL,?)").run(
      id,
      scope,
      Date.now() + 86400000,
    );
    const job: Active = { scope, ctl, text: '' };
    active.set(id, job);
    return {
      packet(item: AiPacket) {
        if ('delta' in item) job.text = (job.text + item.delta).slice(0, 48000);
        if ('progress' in item) job.progress = item.progress;
      },
      commit(thread: string) {
        db.prepare(
          `UPDATE ai_answer_jobs SET state='done',thread=?,seq=(SELECT count FROM ai_threads WHERE owner=? AND id=?) WHERE id=? AND scope=?`,
        ).run(thread, owner, thread, id, scope);
      },
      finish() {
        active.delete(id);
        db.prepare(
          "UPDATE ai_answer_jobs SET state='incomplete' WHERE id=? AND state='running'",
        ).run(id);
      },
    };
  }
  function read(owner: string, id: string) {
    const scope = key(owner),
      job = active.get(id);
    if (job && job.scope === scope)
      return { state: 'running', text: job.text, progress: job.progress };
    const row = db
      .prepare(
        `SELECT j.state,j.thread,a.data FROM ai_answer_jobs j
        LEFT JOIN ai_thread_libraries l ON l.scope=j.scope AND l.thread=j.thread AND l.owner=?
        LEFT JOIN ai_turns a ON a.owner=l.owner AND a.thread=l.thread AND a.seq=j.seq
        WHERE j.id=? AND j.scope=? AND j.expires>?`,
      )
      .get(owner, id, scope, Date.now()) as
      | { state: string; thread: string; data: string | null }
      | undefined;
    if (!row) return;
    if (row.state !== 'done') return { state: 'incomplete' };
    if (!row.data) fail(410, 'AI_EXPIRED', '原会话已不可用');
    return { state: 'done', conversation: row.thread, turn: JSON.parse(row.data) as AiTurn };
  }
  function cancel(owner: string, id: string) {
    const job = active.get(id);
    if (job?.scope !== key(owner)) fail(409, 'AI_FINISHED', '请求已结束或不可用，请核对会话。');
    job.ctl.abort();
    return { ok: true };
  }
  return {
    start,
    read,
    cancel,
    sweep,
    stop: () => {
      for (const job of active.values()) job.ctl.abort();
    },
  };
}
