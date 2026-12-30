export const aiVendors = {
  responses: ['OpenAI · Responses', 'https://api.openai.com/v1'],
  openai: ['OpenAI · Chat Completions', 'https://api.openai.com/v1'],
  deepseek: ['DeepSeek', 'https://api.deepseek.com'],
  qwen: ['通义千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  anthropic: ['Claude', 'https://api.anthropic.com/v1'],
  gemini: ['Gemini', 'https://generativelanguage.googleapis.com/v1beta'],
  moonshot: ['Kimi', 'https://api.moonshot.cn/v1'],
  zhipu: ['智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4'],
  ark: ['豆包 · 火山方舟', 'https://ark.cn-beijing.volces.com/api/v3'],
  siliconflow: ['硅基流动', 'https://api.siliconflow.cn/v1'],
  openrouter: ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ollama: ['Ollama', 'http://127.0.0.1:11434'],
  compatible: ['OpenAI 兼容接口', ''],
} as const;
export type AiVendor = keyof typeof aiVendors;
export const aiJobs = {
  ask: '知识问答',
  chat: '自由对话',
  polish: '润色',
  expand: '扩写',
  translate: '翻译',
  explain: '解释',
  tasks: '提取待办',
  plan: '今日计划',
  weekly: '周报复盘',
  organize: '整理笔记',
  review: '知识审查',
  blog: '博客草稿',
} as const;
export type AiJob = keyof typeof aiJobs;
export const aiRoles = {
  chat: '问答与对话',
  edit: '编辑与写作',
  tasks: 'To Doo 与复盘',
  knowledge: '整理与审查',
  graph: '知识图谱',
} as const;
export type AiRole = keyof typeof aiRoles;
export const aiRole = (job: AiJob): AiRole =>
  ['tasks', 'plan', 'weekly'].includes(job)
    ? 'tasks'
    : ['review', 'organize'].includes(job)
      ? 'knowledge'
      : ['ask', 'chat'].includes(job)
        ? 'chat'
        : 'edit';
export const aiCapabilities = {
  text: '文本',
  vision: '视觉',
  reasoning: '推理',
  tools: '工具',
} as const;
export type AiCapability = keyof typeof aiCapabilities;
export interface ModelQuote {
  source: 'api' | 'reference';
  currency: 'CNY' | 'USD';
  input: number;
  output: number;
}
export interface CatalogItem {
  name: string;
  label: string;
  capabilities: AiCapability[];
  quote?: ModelQuote;
}
export interface ModelCatalog {
  items: CatalogItem[];
  newNames?: string[];
  filtered: number;
  partial: boolean;
  recommended?: string;
}
export const maxAiModels = 40;
export const defaultUsdCny = 7;
export function quotePrices(quote: ModelQuote, usdCny: number) {
  const rate = quote.currency === 'USD' ? usdCny : 1;
  return {
    inputPrice: Number((quote.input * rate).toFixed(8)),
    outputPrice: Number((quote.output * rate).toFixed(8)),
  };
}
export interface AiModel {
  name: string;
  label: string;
  inputPrice: number;
  outputPrice: number;
  capabilities?: AiCapability[];
  quote?: ModelQuote;
}
export interface AiConnection {
  id: string;
  provider: AiVendor;
  name: string;
  baseUrl: string;
  models: AiModel[];
  remoteAllowed: boolean;
  keySet: boolean;
  local: boolean;
  usdCny?: number;
}
export function modelOptions(connections: AiConnection[]) {
  return connections.flatMap((c) =>
    c.models.map((m) => ({
      value: c.id + '/' + m.name,
      label: c.name + ' · ' + (m.label || m.name),
      local: c.local,
      enabled: c.local || c.remoteAllowed,
    })),
  );
}
export type AiSchedule = {
  briefing?: keyof typeof import('./assistant-study.js').schedulePrompts;
  quietFrom?: string;
  quietTo?: string;
  changesOnly?: boolean;
  id: string;
  job: 'plan' | 'weekly' | 'organize' | 'review';
  model: string;
  folder: string;
  time: string;
  weekday: number;
  enabled: boolean;
  includeTasks: boolean;
};
export interface AiPreferences {
  roles: Record<AiRole, string>;
  privateFolders: string[];
  monthlyBudget: number;
  memory: string;
  schedules: AiSchedule[];
}
export interface AiUsage {
  model: string;
  calls: number;
  input: number;
  output: number;
  cost: number;
  estimated: number;
}
export interface AiScheduleRun {
  id: string;
  day: string;
  status: string;
  runId?: string | null;
  job?: AiSchedule['job'] | null;
  folder?: string | null;
  time?: string | null;
  startedAt?: string | null;
  mode?: 'scheduled' | 'manual' | 'retry' | 'legacy';
  state?: 'running' | 'success' | 'failed' | 'skipped' | 'legacy';
  threadId?: string | null;
  retryOf?: string | null;
}
export interface AiState {
  version: number;
  connections: AiConnection[];
  preferences: AiPreferences;
  month: string;
  usage: AiUsage[];
  runs: AiScheduleRun[];
  timeZone: string;
}
export type AiScope = 'library' | 'folder' | 'note' | 'picked' | 'selection' | 'none';
export type ProjectFocus = {
  id: string;
  period: 'all' | 'day' | 'week' | 'month';
  date: string;
  journal: boolean;
  timeZone?: string;
};
export type AiLaunch = {
  excerpt?: import('./ai-materials.js').AiMaterial;
  project?: ProjectFocus;
  includeTasks?: boolean;
  meeting?: boolean;
  threadId?: string;
  job: AiJob;
  question: string;
  noteIds: string[];
  history?: boolean;
};
export interface AiInput {
  passage?: { id: string; part: number; hash: string };
  taskPicks?: string[];
  report?: import('./assistant-study.js').ReportPeriod;
  includeFocus?: boolean;
  research?: import('./assistant-study.js').ResearchPlan;
  summarize?: boolean;
  memories?: import('./assistant-study.js').MemoryRef[];
  materials?: import('./ai-materials.js').AiMaterial[];
  meeting?: boolean;
  project?: ProjectFocus;
  question: string;
  job: AiJob;
  model: string;
  scope: AiScope;
  folder?: string;
  noteId?: string;
  noteIds?: string[];
  selection?: string;
  line?: number;
  includeTasks: boolean;
  includeMemory: boolean;
  includeHistory: boolean;
  temporary: boolean;
  conversation?: string;
  compare?: string;
}
export type AiSource = {
  index: number;
  kind: 'note' | 'selection' | 'tasks' | 'memory' | 'history' | 'office' | 'project' | 'material';
  image?: string;
  retained?: string;
  startLine?: number;
  taskId?: string;
  occurrenceId?: string;
  exactLine?: boolean;
  officeId?: string;
  location?: string;
  cell?: string;
  segment?: number;
  title: string;
  text: string;
  noteId?: string;
  path?: string;
  line?: number;
  hash?: string;
};
export type AiCitation = Omit<AiSource, 'text' | 'image'>;
export interface AiPreview {
  coverage?: { id: string; title: string; hash: string; total: number; parts: number[] }[];
  research?: import('./assistant-study.js').ResearchPlan & { reserve: number };
  summarize?: boolean;
  id: string;
  model: string;
  destination: string;
  local: boolean;
  question: string;
  job: AiJob;
  sources: AiSource[];
  warning: string;
  temporary: boolean;
  inputEstimate: number;
  tokenParts?: { base: number; sources: number[]; units?: { bases: number[]; sources: number[] } };
  pricing?: { inputPrice: number; outputPrice: number; remaining?: number };
}
export interface AiTask {
  parentSlot?: number;
  title: string;
  date?: string;
  source?: number;
}
export interface AiOrganization {
  source: number;
  title: string;
  tags: string[];
  folder: string;
  related: number[];
}
export interface AiTurn {
  completedTasks?: { slot: number; id: string; title: string; parent?: string }[];
  research?: string[];
  elapsedMs?: number;
  review?: import('./assistant-study.js').AnswerReview;
  meeting?: boolean;
  project?: ProjectFocus;
  id: string;
  created: string;
  model: string;
  job: AiJob;
  question: string;
  answer: string;
  sources: AiCitation[];
  citations: number[];
  tasks: AiTask[];
  warning: string;
  proposals?: AiOrganization[];
  input: number;
  output: number;
  cost: number;
  estimated: boolean;
}
export interface AiHistoryHit {
  threadId: string;
  title: string;
  seq: number;
  turnId: string;
  created: string;
  question: string;
  answer: string;
}
export type AiHistoryPage = { items: AiHistoryHit[]; more: boolean };
export interface AiThread {
  pinned?: boolean;
  topicNote?: string;
  revision?: number;
  id: string;
  title: string;
  updated: string;
  count: number;
}
export type AiPacket =
  | { progress: { step: number; total: number; question: string } }
  | { delta: string }
  | { done: AiTurn; conversation?: string }
  | { error: string };
export type KnowledgeTopic = { key: string; line: number; count: number };
export type KnowledgeFact = { id: string; line: number; quote: string; key: string; value: string };
export interface KnowledgeReview {
  duplicates?: { left: string; right: string }[];
  docs: { id: string; topics: KnowledgeTopic[]; partial: boolean }[];
  issues: {
    id: string;
    line: number;
    quote: string;
    kind: '长期未更新' | '待补充' | '已过标注日期' | '同名字段取值不同';
    other?: KnowledgeFact;
  }[];
  skipped: string[];
}

// Calendar-date arithmetic is independent of DST. Instants are first projected into the selected zone.
export function projectPeriod(focus: Pick<ProjectFocus, 'period' | 'date'>) {
  if (focus.period === 'all') return undefined;
  const start = new Date(focus.date + 'T00:00:00Z');
  if (!Number.isFinite(start.valueOf()) || start.toISOString().slice(0, 10) !== focus.date)
    return undefined;
  if (focus.period === 'week') start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  if (focus.period === 'month') start.setUTCDate(1);
  const end = new Date(start);
  if (focus.period === 'week') end.setUTCDate(start.getUTCDate() + 6);
  if (focus.period === 'month') end.setUTCMonth(start.getUTCMonth() + 1, 0);
  return { first: start.toISOString().slice(0, 10), last: end.toISOString().slice(0, 10) };
}
