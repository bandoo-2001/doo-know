import { scheduleRuns } from './schedule-runs.js';
import { registerToolDesigner } from './tool-designer.js';
import { registerApprovals } from './approvals.js';
import { registerKnowledgeReview } from './knowledge-review.js';
import { PassThrough } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { aiJobs, type AiPacket, type AiSchedule } from '../../../shared/ai-contracts.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail, KnowledgeError } from '../../../packages/core/knowledge/errors.js';
import { calendarDay, type Models } from './models.js';
import { registerOfficeCitations } from './citations.js';
import { searchHistory } from './history-search.js';
import { aiHistory } from './history.js';
import { assistant } from './assistant.js';
import type { Runtime } from './evidence.js';

const id = z.object({ id: z.uuid() });
const offset = z.object({ offset: z.coerce.number().int().min(0).default(0) });
function owner(req: FastifyRequest) {
  const value = (req as FastifyRequest & { ownerId?: string }).ownerId;
  if (!value) fail(401, 'AI_SESSION', '请重新登录');
  return value;
}
export function registerAi(
  app: FastifyInstance,
  db: AppDatabase,
  runtime: () => Runtime,
  models: Models,
  studioBinding?: () => string,
) {
  registerToolDesigner(app,models,owner);
  const sweepApprovals = registerApprovals(app, db, runtime, studioBinding, owner);
  registerKnowledgeReview(app, db, runtime);
  registerOfficeCitations(app, db, runtime);
  const history = aiHistory(db, () => runtime().config.knowledgeRoot, studioBinding);
  const ai = assistant(db, runtime, models, history, studioBinding);
  const options = {
    bodyLimit: 256 * 1024,
    config: { rateLimit: { max: 40, timeWindow: '1 minute' } },
  };
  const runs = scheduleRuns(db);
  app.get('/api/ai/settings', (req) => {
    const user=owner(req);
    return {...models.state(user),runs:runs.list(user,0,32)};
  });
  app.get('/api/ai/schedule-results',(req)=>runs.list(owner(req),offset.parse(req.query).offset));
  app.put('/api/ai/settings', options, (req) => models.preferences(owner(req), req.body));
  app.put('/api/ai/connections', { ...options, bodyLimit: 512 * 1024 }, (req) =>
    models.save(owner(req), req.body),
  );
  app.post(
    '/api/ai/models',
    { bodyLimit: 16384, config: { rateLimit: { max: 24, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const ctl = new AbortController();
      const cancel = () => ctl.abort();
      reply.raw.once('close', cancel);
      try {
        return await models.discover(owner(req), req.body, ctl.signal);
      } finally {
        reply.raw.removeListener('close', cancel);
      }
    },
  );
  app.delete('/api/ai/connections/:id', (req) => {
    const { version } = z.object({ version: z.int() }).parse(req.body);
    return models.remove(owner(req), id.parse(req.params).id, version);
  });
  app.post('/api/ai/test', options, async (req) => {
    const { model } = z
      .object({ model: z.string().max(320) })
      .strict()
      .parse(req.body);
    const result = await models.call(owner(req), model, {
      system: 'Reply briefly.',
      user: 'Reply OK. Synthetic test.',
      test: true,
    });
    return { ok: true, input: result.input, output: result.output };
  });
  app.post('/api/ai/preview', options, (req) => ai.prepare(owner(req), req.body));
  app.post('/api/ai/answer', options, (req, reply) => {
    const ctl = new AbortController(),
      stream = new PassThrough();
    function send(packet: AiPacket) {
      if (!ctl.signal.aborted) stream.write(JSON.stringify(packet) + '\n');
    }
    const task = ai.send(owner(req), req.body, ctl.signal, send);
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) ctl.abort();
    });
    void task
      .catch((e) =>
        send({ error: e instanceof KnowledgeError ? e.message : '回答未完成，请重新预览' }),
      )
      .finally(() => stream.end());
    return reply
      .type('application/x-ndjson; charset=utf-8')
      .header('X-Accel-Buffering', 'no')
      .send(stream);
  });
  app.post('/api/ai/history/search', { ...options, bodyLimit: 4096 }, (req) =>
    searchHistory(db, owner(req), req.body, runtime().config.knowledgeRoot, studioBinding),
  );
  app.get('/api/ai/conversations', (req) =>
    history.list(owner(req), offset.parse(req.query).offset),
  );
  app.get('/api/ai/conversations/:id', (req) => {
    const { before } = z
      .object({ before: z.coerce.number().int().positive().default(2147483647) })
      .parse(req.query);
    return history.page(owner(req), id.parse(req.params).id, before);
  });
  app.delete('/api/ai/conversations/:id', (req) => {
    const name = owner(req),
      key = id.parse(req.params).id;
    if ((req.query as { temporary?: string }).temporary !== '1') history.remove(name, key);
    ai.forget(name, key);
    return { ok: true };
  });
  app.post('/api/ai/conversations/:id/archive', options, (req) =>
    history.publish(owner(req), id.parse(req.params).id),
  );
  app.get('/api/ai/archives', (req) => history.snapshots(offset.parse(req.query).offset));
  app.post('/api/ai/archives/:id/restore', options, (req) =>
    history.restore(owner(req), id.parse(req.params).id),
  );

  const stop = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined, active: Promise<void> | undefined;
  const executing = new Set<string>();
  async function execute(user: string, s: AiSchedule, day?: string, retryOf?: string) {
    if (executing.has(s.id)) fail(409, 'AI_RUNNING', '该任务正在执行');
    const run = runs.begin(user,s,day??calendarDay(),!!day,retryOf);
    executing.add(s.id);
    try {
      if (!models.resolve(user, s.model).c.local) fail(403, 'AI_LOCAL', '定时任务仅支持本机模型');
      const preview = await ai.prepare(user, {
        job: s.job,
        question: '定时生成' + aiJobs[s.job],
        scope: s.folder ? 'folder' : 'library',
        folder: s.folder,
        model: s.model,
        includeMemory: false,
        includeTasks: s.includeTasks,
        includeHistory: false,
        temporary: false,
      });
      if (!preview.local) fail(403, 'AI_LOCAL', '定时任务仅支持本机模型');
      await ai.send(
        user,
        { id: preview.id, selected: preview.sources.map((s) => s.index) },
        stop.signal,
        () => {},
        run.complete,
      );
      return run.runId;
    } catch (error) {
      run.reject(error);
      throw error;
    } finally {
      executing.delete(s.id);
    }
  }
  app.post('/api/ai/schedules/:id/run', options, async (req) => {
    const user = owner(req),
      key = id.parse(req.params).id;
    const current = models.config(user);
    const { version, retryOf } = z.strictObject({ version: z.int(), retryOf: z.uuid().optional() }).parse(req.body);
    if (current.version !== version) fail(409, 'AI_CHANGED', '设置已变化，请重新加载');
    const s = current.preferences.schedules.find((s) => s.id === key);
    if (!s) fail(404, 'AI_SCHEDULE', '定时任务已移除');
    const runId=await execute(user,s,undefined,retryOf);
    return { ok: true,runId };
  });
  async function tick(now = new Date()) {
    sweepApprovals();
    ai.sweep();
    if (
      stop.signal.aborted ||
      db.prepare('SELECT 1 FROM maintenance WHERE id=1 AND active=1').get()
    )
      return;
    const user = (db.prepare('SELECT id FROM user LIMIT 1').get() as { id: string } | undefined)
      ?.id;
    if (!user) return;
    const current = models.config(user);
    for (const s of current.preferences.schedules) {
      if (
        !s.enabled ||
        executing.has(s.id) ||
        (s.weekday !== -1 && s.weekday !== now.getDay()) ||
        s.time > now.toTimeString().slice(0, 5)
      )
        continue;
      if (stop.signal.aborted || models.config(user).version !== current.version) return;
      const day = calendarDay(now);
      if (
        !db.prepare('INSERT OR IGNORE INTO ai_runs VALUES(?,?,?,?)').run(user, s.id, day, '运行中')
          .changes
      )
        continue;
      let status = '已生成，见会话历史';
      try {
        await execute(user, s, day);
      } catch (e) {
        status = e instanceof KnowledgeError ? e.message : '未完成，请检查本机模型或资料范围';
      }
      db.prepare('UPDATE ai_runs SET status=? WHERE owner=? AND id=? AND day=?').run(
        status,
        user,
        s.id,
        day,
      );
    }
  }
  app.addHook('onReady', async () => {
    timer = setInterval(() => {
      if (!active)
        active = tick()
          .catch(() => app.log.warn('AI schedule unavailable'))
          .finally(() => {
            active = undefined;
          });
    }, 60000).unref();
  });
  return {
    tick,
    close: async () => {
      clearInterval(timer);
      stop.abort();
      models.stop();
      await active;
    },
  };
}
