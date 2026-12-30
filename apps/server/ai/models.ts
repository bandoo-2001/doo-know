import { createHash, randomUUID, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail, KnowledgeError } from '../../../packages/core/knowledge/errors.js';
import {
  aiVendors,
  aiCapabilities,
  defaultUsdCny,
  maxAiModels,
  quotePrices,
  type AiPreferences,
  type AiConnection,
  type AiState,
} from '../../../shared/ai-contracts.js';
import { invokeProvider, endpoint, maxTokens, estimate, inputEstimate } from './providers.js';
import { priceFor as priceOf, reserveFor, canSeePictures } from '../../../shared/ai-materials.js';
import { fetchCatalog } from './catalog.js';
import { cloudModel, modelName } from './model-info.js';

export const folderPath = z
  .string()
  .trim()
  .max(1024)
  .refine(
    (v) =>
      !v ||
      !v
        .split('/')
        .some((s) => !s || s === '.' || s === '..' || s.includes('\\') || s.includes('\0')),
  );
const modelId = z.string().max(320);
const price = z.number().min(0).max(100000);
const name = z.string().trim().min(1).max(80);
const model = z
  .object({
    name: modelName,
    label: z.string().trim().max(80),
    inputPrice: price,
    outputPrice: price,
    capabilities: z
      .array(z.enum(Object.keys(aiCapabilities) as (keyof typeof aiCapabilities)[]))
      .max(4)
      .optional(),
    quote: z
      .object({
        source: z.enum(['api', 'reference']),
        currency: z.enum(['USD', 'CNY']),
        input: price,
        output: price,
      })
      .strict()
      .optional(),
  })
  .strict();
const version = z.int().nonnegative();
const connection = z
  .object({
    version,
    id: z.uuid().optional(),
    name,
    provider: z.enum(Object.keys(aiVendors) as (keyof typeof aiVendors)[]),
    baseUrl: z.string().trim().max(2048),
    models: z.array(model).min(1).max(maxAiModels),
    chatModel: modelName.optional(),
    catalogNames: z.array(modelName).max(1500).optional(),
    usdCny: z.number().min(0.01).max(100).optional(),
    remoteAllowed: z.boolean(),
    apiKey: z
      .string()
      .regex(/^[!-~]{1,4096}$/)
      .nullable()
      .optional(),
  })
  .strict();
const listInput = connection.pick({
  id: true,
  version: true,
  provider: true,
  baseUrl: true,
  apiKey: true,
});
const schedule = z
  .object({
    id: z.uuid(),
    job: z.enum(['weekly', 'plan', 'organize', 'review']),
    model: modelId,
    folder: folderPath,
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    weekday: z.int().min(-1).max(6),
    briefing: z.enum(['morning', 'evening', 'revisit', 'stale']).optional(),
    quietFrom: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    quietTo: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
      .optional(),
    changesOnly: z.boolean().optional(),
    enabled: z.boolean(),
    includeTasks: z.boolean(),
  })
  .strict();
const prefs = z
  .object({
    roles: z
      .object({ chat: modelId, edit: modelId, tasks: modelId, knowledge: modelId, graph: modelId })
      .strict(),
    privateFolders: z.array(folderPath.refine(Boolean)).max(128),
    monthlyBudget: z.number().min(0).max(1e6),
    memory: z.string().max(4000),
    schedules: z
      .array(
        schedule.refine(
          (s) =>
            !!s.quietFrom === !!s.quietTo &&
            (!s.quietFrom || s.quietFrom !== s.quietTo) &&
            (!s.briefing ||
              s.job ===
                ({ morning: 'plan', evening: 'plan', revisit: 'review', stale: 'review' } as const)[
                  s.briefing
                ]),
        ),
      )
      .max(16),
  })
  .strict();
const defaults: AiPreferences = {
  roles: { chat: '', edit: '', tasks: '', knowledge: '', graph: '' },
  privateFolders: [],
  memory: '',
  monthlyBudget: 0,
  schedules: [],
};
export function calendarDay(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}
export function aiModels(db: AppDatabase, secret: string) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS ai_prefs(owner TEXT PRIMARY KEY,version INTEGER NOT NULL,prefs TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS ai_catalog_baseline(owner TEXT,id TEXT,names TEXT NOT NULL,PRIMARY KEY(owner,id));' +
      'CREATE TABLE IF NOT EXISTS ai_connections(owner TEXT,id TEXT,config TEXT NOT NULL,secret TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(owner,id));' +
      'CREATE TABLE IF NOT EXISTS ai_usage(id TEXT PRIMARY KEY,owner TEXT,month TEXT,model TEXT,input INTEGER,output INTEGER,cost REAL,estimated INTEGER);' +
      'CREATE INDEX IF NOT EXISTS ai_usage_month ON ai_usage(owner,month);' +
      'CREATE TABLE IF NOT EXISTS ai_timings(id TEXT PRIMARY KEY,elapsed INTEGER NOT NULL,outcome TEXT NOT NULL,label TEXT NOT NULL);' +
      'CREATE TABLE IF NOT EXISTS ai_runs(owner TEXT,id TEXT,day TEXT,status TEXT,PRIMARY KEY(owner,id,day))',
  );
  const key = createHash('sha256').update('dooknow:ai:credential:v1\0').update(secret).digest();
  function encrypt(value: string, binding: string) {
    if (!value) return '';
    if (secret.length < 16) fail(503, 'AI_KEY', '请先设置实例密钥');
    const iv = randomBytes(12),
      c = createCipheriv('aes-256-gcm', key, iv);
    c.setAAD(Buffer.from(binding));
    const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
  }
  function decrypt(value: string, binding: string) {
    if (!value) return '';
    try {
      const data = Buffer.from(value, 'base64'),
        c = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      c.setAAD(Buffer.from(binding));
      c.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([c.update(data.subarray(28)), c.final()]).toString('utf8');
    } catch {
      return fail(503, 'AI_KEY', '无法读取凭据，请重新填写密钥');
    }
  }
  function config(owner: string) {
    const row = db.prepare('SELECT version,prefs FROM ai_prefs WHERE owner=?').get(owner) as
      | { version: number; prefs: string }
      | undefined;
    return {
      version: row?.version ?? 0,
      preferences: (row ? JSON.parse(row.prefs) : structuredClone(defaults)) as AiPreferences,
    };
  }
  function state(owner: string): AiState {
    const month = calendarDay().slice(0, 7);
    return {
      ...config(owner),
      month,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      connections: (
        db.prepare('SELECT config FROM ai_connections WHERE owner=? ORDER BY rowid').all(owner) as {
          config: string;
        }[]
      ).map((c) => JSON.parse(c.config)),
      usage: db
        .prepare(
          'SELECT model,count(*) calls,sum(input) input,sum(output) output,sum(cost) cost,sum(estimated) estimated FROM ai_usage WHERE owner=? AND month=? GROUP BY model ORDER BY calls DESC',
        )
        .all(owner, month) as AiState['usage'],
      runs: db
        .prepare(
          'SELECT id,day,status FROM ai_runs WHERE owner=? ORDER BY day DESC,rowid DESC LIMIT 32',
        )
        .all(owner) as AiState['runs'],
    };
  }
  const binding = (owner: string, c: AiConnection) =>
    JSON.stringify([owner, c.id, c.provider, c.baseUrl]);
  const row = (owner: string, id: string) =>
    db
      .prepare('SELECT config,secret,revision FROM ai_connections WHERE owner=? AND id=?')
      .get(owner, id) as { config: string; secret: string; revision: string } | undefined;
  function resolve(owner: string, id: string) {
    const slash = id.indexOf('/'),
      stored = row(owner, id.slice(0, slash));
    if (!stored) fail(404, 'AI_CONNECTION', '请先配置模型连接');
    const c = JSON.parse(stored.config) as AiConnection;
    const m = c.models.find((m) => m.name === id.slice(slash + 1));
    if (!m) fail(404, 'AI_MODEL', '模型已变化，请重新选择');
    return { c, m, revision: stored.revision, label: c.name + ' · ' + (m.label || m.name) };
  }
  function update(owner: string, expected: number, change: (p: AiPreferences) => void) {
    db.transaction(() => {
      const current = config(owner);
      if (expected !== current.version) fail(409, 'AI_CONFLICT', '设置已变化，请刷新后重试');
      const p = current.preferences;
      change(p);
      for (const [k, id] of Object.entries(p.roles)) {
        if (!id || (k === 'graph' && id === 'off')) continue;
        const { c } = resolve(owner, id);
        if (k === 'graph' && !c.local) fail(400, 'AI_LOCAL', '图谱后台仅支持本机 Ollama');
      }
      if (new Set(p.schedules.map((s) => s.id)).size !== p.schedules.length)
        fail(400, 'AI_SCHEDULE', '定时任务编号重复');
      for (const s of p.schedules)
        if (!resolve(owner, s.model).c.local) fail(400, 'AI_LOCAL', '定时任务仅支持本机 Ollama');
      db.prepare('INSERT OR REPLACE INTO ai_prefs VALUES(?,?,?)').run(
        owner,
        expected + 1,
        JSON.stringify(p),
      );
    }).immediate();
    return state(owner);
  }
  function save(owner: string, body: unknown) {
    const input = connection.parse(body),
      id = input.id ?? randomUUID();
    return update(owner, input.version, (p) => {
      const previous = row(owner, id);
      if (input.id && !previous) fail(404, 'AI_CONNECTION', '找不到原连接');
      if (!input.id && state(owner).connections.length >= 24)
        fail(400, 'AI_LIMIT', '最多配置 24 个连接');
      if (new Set(input.models.map((m) => m.name)).size !== input.models.length)
        fail(400, 'AI_MODEL', '同一连接不能重复添加模型');
      const url = endpoint(input.provider, input.baseUrl);
      if (url.local && input.models.some((m) => cloudModel.test(m.name)))
        fail(400, 'AI_CLOUD', '本机连接不能使用云端模型');
      if (input.chatModel && !input.models.some((m) => m.name === input.chatModel))
        fail(400, 'AI_DEFAULT', '默认模型必须属于当前连接且已选中');
      for (const m of input.models) {
        if (m.quote) {
          const converted = quotePrices(m.quote, input.usdCny ?? defaultUsdCny);
          m.inputPrice = price.parse(converted.inputPrice);
          m.outputPrice = price.parse(converted.outputPrice);
        }
      }
      const c: AiConnection = {
        id,
        name: input.name,
        provider: input.provider,
        ...url,
        models: input.models,
        usdCny: input.usdCny,
        remoteAllowed: input.remoteAllowed,
        keySet: false,
      };
      const aad = binding(owner, c);
      const same = previous && binding(owner, JSON.parse(previous.config)) === aad;
      const encrypted =
        input.apiKey !== undefined ? encrypt(input.apiKey ?? '', aad) : same ? previous.secret : '';
      if (!encrypted && !['ollama', 'compatible'].includes(c.provider))
        fail(400, 'AI_CREDENTIAL', '请填写此服务的 API Key，变更地址后需要重新填写');
      if (!same && previous?.secret && input.apiKey === undefined)
        fail(400, 'AI_CREDENTIAL', '变更地址或协议后请重新填写密钥或明确清空');
      c.keySet = !!encrypted;
      if (state(owner).connections.some((x) => x.id !== id && x.name === c.name))
        fail(409, 'AI_NAME', '请用不同的连接名称区分服务商或账号');
      const revision = same && previous.secret === encrypted ? previous.revision : randomUUID();
      db.prepare('INSERT OR REPLACE INTO ai_connections VALUES(?,?,?,?,?)').run(
        owner,
        id,
        JSON.stringify(c),
        encrypted,
        revision,
      );
      if (input.catalogNames?.length) {
        const ids = Array.from(new Set(input.catalogNames));
        db.prepare('INSERT OR REPLACE INTO ai_catalog_baseline VALUES(?,?,?)').run(
          owner,
          id,
          JSON.stringify(ids),
        );
      } else if (previous?.revision !== revision) {
        db.prepare('DELETE FROM ai_catalog_baseline WHERE owner=? AND id=?').run(owner, id);
      }
      if (!c.local && !c.remoteAllowed) {
        if (p.roles.chat.startsWith(id + '/')) p.roles.chat = '';
      } else if (input.chatModel) p.roles.chat = id + '/' + input.chatModel;
      else if (!p.roles.chat) p.roles.chat = id + '/' + c.models[0].name;
    });
  }
  function remove(owner: string, id: string, expected: number) {
    return update(owner, version.parse(expected), (p) => {
      if (!db.prepare('DELETE FROM ai_connections WHERE owner=? AND id=?').run(owner, id).changes)
        fail(404, 'AI_CONNECTION', '连接已删除');
      db.prepare('DELETE FROM ai_catalog_baseline WHERE owner=? AND id=?').run(owner, id);
      for (const key of Object.keys(p.roles) as (keyof AiPreferences['roles'])[])
        if (p.roles[key].startsWith(id + '/')) p.roles[key] = key === 'graph' ? 'off' : '';
      p.schedules = p.schedules.filter((s) => !s.model.startsWith(id + '/'));
    });
  }
  function preferences(owner: string, body: unknown) {
    const input = z.object({ version, preferences: prefs }).strict().parse(body);
    return update(owner, input.version, (p) => Object.assign(p, input.preferences));
  }
  const stopping = new AbortController();
  let reading = 0;
  async function discover(owner: string, body: unknown, signal: AbortSignal) {
    const input = listInput.parse(body);
    const checkVersion = () => {
      if (config(owner).version !== input.version)
        fail(409, 'AI_CONFLICT', '连接设置已变化，请重新打开。');
    };
    checkVersion();
    const { baseUrl, local } = endpoint(input.provider, input.baseUrl);
    const stored = input.id ? row(owner, input.id) : undefined;
    if (input.id && !stored) fail(404, 'AI_CONNECTION', '连接不存在');
    let token = input.apiKey ?? '';
    if (stored?.secret && input.apiKey === undefined) {
      const old = JSON.parse(stored.config) as AiConnection;
      if (old.provider !== input.provider || old.baseUrl !== baseUrl)
        fail(400, 'AI_CREDENTIAL', '变更地址或协议后需要重新填写密钥');
      token = decrypt(stored.secret, binding(owner, old));
    }
    if (!token && !['ollama', 'compatible'].includes(input.provider))
      fail(400, 'AI_CREDENTIAL', '请先输入 API Key');
    if (reading >= 3) fail(429, 'AI_BUSY', '正在读取其他模型列表，请稍后重试。');
    reading++;
    try {
      const result = await fetchCatalog(
        input.provider,
        baseUrl,
        local,
        token,
        AbortSignal.any([signal, stopping.signal, AbortSignal.timeout(20000)]),
      );
      checkVersion();
      if (stored && input.apiKey === undefined) {
        const saved = JSON.parse(stored.config) as AiConnection;
        if (saved.provider === input.provider && saved.baseUrl === baseUrl) {
          const baseline = db
            .prepare('SELECT names FROM ai_catalog_baseline WHERE owner=? AND id=?')
            .get(owner, input.id) as { names: string } | undefined;
          if (baseline) {
            const known = new Set<string>(JSON.parse(baseline.names));
            result.newNames = result.items.map((m) => m.name).filter((name) => !known.has(name));
          }
        }
      }
      return result;
    } finally {
      reading--;
    }
  }
  let active = 0;
  async function call(
    owner: string,
    id: string,
    args: {
      system: string;
      user: string;
      signal?: AbortSignal;
      onText?: (chunk: string) => void;
      test?: boolean;
      schema?: unknown;
      images?: string[];
      localOnly?: boolean;
    },
  ) {
    const { c, m } = resolve(owner, id);
    if (args.localOnly && !c.local) fail(403, 'AI_LOCAL', '此操作只允许本机模型');
    if (!c.local && !c.remoteAllowed && !args.test)
      fail(403, 'AI_PERMISSION', '请在连接设置中允许发送核对过的内容');
    if (active >= 3 || stopping.signal.aborted)
      fail(429, 'AI_BUSY', '模型正在处理其他请求，请稍后重试');
    const token = decrypt(row(owner, c.id)!.secret, binding(owner, c));
    const limit = args.test ? 128 : maxTokens;
    const request = randomUUID(),
      month = calendarDay().slice(0, 7);
    if (args.images?.length && !canSeePictures(c.provider, m))
      fail(400, 'AI_VISION', '所选模型不支持图片，请核对模型能力');
    const input = inputEstimate(args);
    if (input > 70000) fail(413, 'AI_LIMIT', '请减少片段数量');
    const reserve = reserveFor(m, input, limit);
    db.transaction(() => {
      const cap = config(owner).preferences.monthlyBudget;
      if (cap > 0 && !c.local && (!m.inputPrice || !m.outputPrice))
        fail(400, 'AI_RATE', '已开启预算，请先填写该模型的输入和输出单价');
      const { spent } = db
        .prepare('SELECT coalesce(sum(cost),0) spent FROM ai_usage WHERE owner=? AND month=?')
        .get(owner, month) as { spent: number };
      if (cap && reserve > 0 && spent + reserve > cap)
        fail(429, 'AI_BUDGET', '本轮预留费用超出月度预算，未调用模型');
      db.prepare('INSERT INTO ai_usage VALUES(?,?,?,?,?,?,?,1)').run(
        request,
        owner,
        month,
        c.name + ' · ' + m.name,
        input,
        0,
        reserve,
      );
    }).immediate();
    const signal = AbortSignal.any([
      stopping.signal,
      AbortSignal.timeout(120000),
      ...(args.signal ? [args.signal] : []),
    ]);
    const started = performance.now();
    let outcome = 'success';
    active++;
    let generated = '',
      usage = { input: 0, output: 0, cost: 0, estimated: true };
    try {
      const result = await invokeProvider({
        connection: c,
        name: m.name,
        key: token,
        system: args.system,
        user: args.user,
        images: args.images,
        signal,
        limit,
        schema: args.schema,
        onText: (chunk) => {
          generated += chunk;
          args.onText?.(chunk);
        },
      });
      usage = {
        input: result.input,
        output: result.output,
        cost: priceOf(m, result.input, result.output),
        estimated: result.estimated,
      };
      return { ...usage, text: result.text };
    } catch (e) {
      outcome = args.signal?.aborted
        ? 'cancelled'
        : signal.aborted
          ? 'timeout'
          : e instanceof KnowledgeError
            ? e.code
            : 'provider';
      if (generated)
        usage = {
          input,
          output: estimate(generated),
          cost: priceOf(m, input, estimate(generated)),
          estimated: true,
        };
      if (e instanceof KnowledgeError) throw e;
      return fail(
        502,
        'AI_NETWORK',
        signal.aborted ? '请求超时或已取消' : '连接模型失败，请检查地址和网络',
      );
    } finally {
      active--;
      db.prepare('INSERT INTO ai_timings(id,elapsed,outcome,label) VALUES(?,?,?,?)').run(
        request,
        Math.round(performance.now() - started),
        outcome,
        c.name + ' · ' + (m.label || m.name),
      );
      db.prepare('UPDATE ai_usage SET input=?,output=?,cost=?,estimated=? WHERE id=?').run(
        usage.input,
        usage.output,
        usage.cost,
        Number(usage.estimated),
        request,
      );
    }
  }
  function graph() {
    const owner = (db.prepare('SELECT id FROM user LIMIT 1').get() as { id: string } | undefined)
      ?.id;
    if (!owner) return;
    const p = config(owner).preferences;
    const id = p.roles.graph;
    if (!id) return p.privateFolders.length ? { mode: 'shield' as const } : undefined;
    if (id === 'off') return { mode: 'off' as const };
    const { c, m, revision } = resolve(owner, id);
    return {
      mode: 'bound' as const,
      revision,
      baseUrl: c.baseUrl,
      name: m.name,
      keySet: c.keySet,
      invoke: (system: string, user: string, schema: unknown, signal?: AbortSignal) =>
        call(owner, id, { system, user, schema, signal, localOnly: true }),
    };
  }
  return {
    state,
    discover,
    config,
    save,
    remove,
    preferences,
    resolve,
    call,
    graph,
    stop: () => stopping.abort(),
  };
}
export type Models = ReturnType<typeof aiModels>;
