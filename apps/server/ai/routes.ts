import { sessionFiles } from './session-files.js';
import { registerRecords } from './records.js';
import { answerRecovery } from './answer-recovery.js';
import { scheduleRuns } from './schedule-runs.js';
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
import { hash } from './evidence.js';
import { quietNow, scheduleNames, schedulePrompts } from '../../../shared/assistant-study.js';
import { companionScope, registerMaterials } from './materials.js';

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
  const sweepApprovals = registerApprovals(app, db, runtime, studioBinding, owner);
  registerKnowledgeReview(app, db, runtime);
  registerOfficeCitations(app, db, runtime);
  const history = aiHistory(db, () => runtime().config.knowledgeRoot, studioBinding);
  const ai = assistant(db, runtime, models, history, studioBinding);
  const options = {
    bodyLimit: 256 * 1024,
    config: { rateLimit: { max: 40, timeWindow: '1 minute' } },
  };
  const library = (user: string) =>
    hash(JSON.stringify([user, studioBinding?.() ?? runtime().config.knowledgeRoot]));
  const sweepFiles = sessionFiles(app, db, owner, library);
  registerRecords(app, db, owner, library, (id) => runtime().toDoo.getReceipt?.(id)?.ids[0]);
  const runs = scheduleRuns(db);
  app.get('/api/ai/memories', (req) => ai.memories.list(owner(req)));
  app.post('/api/ai/memories', options, (req) => ai.memories.change(owner(req), req.body));
  app.get('/api/ai/topics', (req) => history.study.topics(owner(req)));
  app.get('/api/ai/evaluation', (req) => history.study.report(owner(req)));
  app.put('/api/ai/conversations/:id/review', options, (req) =>
    history.study.rate(owner(req), id.parse(req.params).id, req.body),
  );
  registerMaterials(app, models, owner, studioBinding);
  app.get('/api/ai/settings', (req) => {
    const user = owner(req);
    return { ...models.state(user), runs: runs.list(user, 0, 32) };
  });
  app.get('/api/ai/schedule-results', (req) =>
    runs.list(owner(req), offset.parse(req.query).offset),
  );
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
  app.post('/api/ai/preview', { ...options, bodyLimit: 6 * 1024 * 1024 }, (req) => {
    const user = owner(req);
    const raw = req.body as Record<string, unknown> | null;
    if (raw && Object.hasOwn(raw, 'expectedScope')) {
      const { expectedScope, ...input } = raw;
      if (expectedScope !== companionScope(req, user, studioBinding?.()))
        fail(409, 'AI_CHANGED', '登录或知识库已变化，请重新连接侧栏');
      return ai.prepare(user, input);
    }
    return ai.prepare(user, raw);
  });
  const recovery = answerRecovery(db, studioBinding ?? (() => runtime().config.knowledgeRoot));
  app.get(
    '/api/ai/answer/:id',
    { config: { rateLimit: { max: 140, timeWindow: '1 minute' } } },
    (req, reply) => {
      const user = owner(req),
        key = id.parse(req.params).id;
      reply.header('Cache-Control', 'private, no-store');
      return recovery.read(user, key) ?? ai.receipt(user, key);
    },
  );
  app.post('/api/ai/answer/:id/cancel', options, (req) =>
    recovery.cancel(owner(req), id.parse(req.params).id),
  );
  app.post('/api/ai/answer', options, (req, reply) => {
    const ctl = new AbortController(),
      stream = new PassThrough();
    const user = owner(req);
    const { background, ...request } = z
      .object({ id: z.uuid(), background: z.boolean().optional() })
      .passthrough()
      .parse(req.body);
    const keep = background && ai.canResume(user, request.id);
    let job: ReturnType<typeof recovery.start> | undefined,
      closed = false;
    function send(packet: AiPacket) {
      job?.packet(packet);
      if (!closed && !ctl.signal.aborted) stream.write(JSON.stringify(packet) + '\n');
    }
    // send validates authorization and at-most-once use synchronously before its first await.
    const task = ai.send(
      user,
      request,
      ctl.signal,
      send,
      (thread) => job?.commit(thread),
      () => {
        if (keep) job = recovery.start(user, request.id, ctl);
      },
    );
    reply.raw.once('close', () => {
      closed = true;
      if (!reply.raw.writableFinished && !keep) ctl.abort();
    });
    void task
      .catch((e) =>
        send({ error: e instanceof KnowledgeError ? e.message : '回答未完成，请重新预览' }),
      )
      .finally(() => {
        job?.finish();
        stream.end();
      });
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
  app.put('/api/ai/conversations/:id', options, (req) =>
    history.update(owner(req), id.parse(req.params).id, req.body),
  );
  app.post('/api/ai/conversations/:id/branch', options, (req) =>
    history.branch(owner(req), id.parse(req.params).id, req.body),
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
    sweepFiles();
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
    const run = runs.begin(user, s, day ?? calendarDay(), !!day, retryOf);
    executing.add(s.id);
    try {
      if (!models.resolve(user, s.model).c.local) fail(403, 'AI_LOCAL', '定时任务仅支持本机模型');
      const preview = await ai.prepare(user, {
        job: s.job,
        question: s.briefing
          ? scheduleNames[s.briefing] + ' · ' + schedulePrompts[s.briefing]
          : '定时生成' + aiJobs[s.job],
        scope: s.folder ? 'folder' : 'library',
        folder: s.folder,
        model: s.model,
        includeMemory: false,
        includeTasks: s.includeTasks,
        includeHistory: false,
        temporary: false,
      });
      if (!preview.local) fail(403, 'AI_LOCAL', '定时任务仅支持本机模型');
      const scope = hash(studioBinding?.() ?? runtime().config.knowledgeRoot);
      const digest = hash(
        JSON.stringify([
          s.job,
          s.briefing,
          s.folder,
          s.model,
          s.includeTasks,
          preview.sources.map((x) => [x.kind, x.path, x.location, x.text]),
        ]),
      );
      if (run.skipIfSame(scope, digest)) return undefined;
      await ai.send(
        user,
        { id: preview.id, selected: preview.sources.map((s) => s.index) },
        stop.signal,
        () => {},
        (thread) => run.complete(thread, scope, digest),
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
    const { version, retryOf } = z
      .strictObject({ version: z.int(), retryOf: z.uuid().optional() })
      .parse(req.body);
    if (current.version !== version) fail(409, 'AI_CHANGED', '设置已变化，请重新加载');
    const s = current.preferences.schedules.find((s) => s.id === key);
    if (!s) fail(404, 'AI_SCHEDULE', '定时任务已移除');
    const runId = await execute(user, s, undefined, retryOf);
    return { ok: true, runId };
  });
  async function tick(now = new Date()) {
    sweepApprovals();
    ai.sweep();
    recovery.sweep();
    sweepFiles();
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
        quietNow(now.toTimeString().slice(0, 5), s.quietFrom, s.quietTo) ||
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
        if (!(await execute(user, s, day))) continue;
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
      recovery.stop();
      models.stop();
      await active;
    },
  };
}
