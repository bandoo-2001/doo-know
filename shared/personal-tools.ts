import { z } from 'zod';
import type { MiniField, MiniRow } from './studio.js';
import { numericKinds, validateField } from './mini-fields.js';

export const writableFieldKinds = ['文本', '数字', '日期', '评分', '网址', '枚举', '进度'] as const;
export const toolThemes = ['青松', '靛蓝', '琥珀', '紫藤', '玫瑰', '海蓝'] as const;
export const toolIcons = [
  'table',
  'book',
  'stats',
  'task',
  'calendar',
  'folder',
  'habits',
  'star',
  'clock',
  'apps',
] as const;
export const measures = ['计数', '合计', '平均', '最大', '最小'] as const;
export const chartTypes = ['柱状图', '折线图', '环形图'] as const;
export const groupUnits = ['原值', '年', '月', '日'] as const;
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\u0000-\u001f]+$/);
const measure = z.strictObject({
  title: label,
  operation: z.enum(measures),
  value: z.string().max(120).default(''),
  unit: z.string().max(12).default(''),
  // Optional equality condition, for example separate income and expense totals.
  where: z.strictObject({ field: label, equals: z.string().min(1).max(120) }).optional(),
});
const chart = measure.extend({
  type: z.enum(chartTypes),
  group: label,
  period: z.enum(groupUnits).default('原值'),
});
export const toolProfileSchema = z.strictObject({
  description: z.string().trim().max(180).default(''),
  theme: z.enum(toolThemes).default('青松'),
  icon: z.enum(toolIcons).default('apps'),
  layout: z.enum(['表格', '卡片']).default('表格'),
  primary: z.string().max(120).default(''),
  metrics: z.array(measure).max(3).default([]),
  charts: z.array(chart).max(4).default([]),
});
const fieldSchema = z.strictObject({
  name: label,
  kind: z.enum(writableFieldKinds).default('文本'),
  required: z.boolean().default(false),
  initial: z.string().max(512).default(''),
  options: z
    .union([
      z.string().max(512),
      z
        .array(label)
        .max(50)
        .transform((values) => values.join(',')),
    ])
    .default(''),
});
export const toolPlanSchema = toolProfileSchema.extend({
  title: label.max(100),
  fields: z.array(fieldSchema).min(1).max(24),
});
export type ToolProfile = z.infer<typeof toolProfileSchema>;
export type ToolMeasure = z.infer<typeof measure>;
export type ToolChart = z.infer<typeof chart>;
export type ToolPlan = z.infer<typeof toolPlanSchema>;
export type ToolData = {
  views?: import('./tool-presentation.js').ToolViewList;
  id: string;
  title: string;
  profile: ToolProfile;
  fields: MiniField[];
  rows: MiniRow[];
  references?: Record<string, number>;
  table: string;
  database: string;
  version: number;
  scope: string;
  studioVersion: number;
  partial: boolean;
};
export type RecordChange =
  | { action: 'create' | 'update'; id: string; values: Record<string, string> }
  | { action: 'delete'; id: string };
export type RecordResult = { studioVersion: number; row?: MiniRow; queued?: number };

type Column = Pick<MiniField, 'name' | 'kind' | 'options'>;
export function defaultProfile(fields: Column[]): ToolProfile {
  const primary = fields.find((f) => f.kind === '文本') ?? fields[0];
  const total = fields.find((f) => numericKinds.has(f.kind));
  const date = fields.find((f) => f.kind === '日期');
  const group =
    fields.find((f) => f.kind === '枚举') || fields.find((f) => f.kind === '评分') || primary;
  const stat: ToolMeasure = total
    ? { operation: '合计', value: total.name, title: total.name + '合计', unit: '' }
    : { operation: '计数', value: '', title: '记录数', unit: '条' };
  const charts: ToolChart[] = [];
  if (group)
    charts.push({
      ...stat,
      group: group.name,
      title: group.name + '分布',
      type: group.kind === '枚举' ? '环形图' : '柱状图',
      period: '原值',
    });
  if (date && date !== group)
    charts.push({
      ...stat,
      group: date.name,
      title: '每月' + stat.title,
      type: '折线图',
      period: '月',
    });
  return toolProfileSchema.parse({ primary: primary?.name, charts, metrics: total ? [stat] : [] });
}
export function profileIssue(profile: ToolProfile, fields: Column[]) {
  const field = (name: string) => fields.find((f) => f.name === name);
  if (!field(profile.primary)) return '请选择记录标题字段';
  for (const m of [...profile.metrics, ...profile.charts]) {
    if (!m.title.trim()) return '请填写指标和图表名称';
    if (m.operation !== '计数' && !numericKinds.has(field(m.value)?.kind ?? '文本'))
      return '「' + m.title + '」需要数值字段';
    if (m.where) {
      const f = field(m.where.field);
      if (
        !f ||
        !m.where.equals.trim() ||
        (f.kind === '枚举' &&
          !f.options
            .split(/[,，]/)
            .map((x) => x.trim())
            .includes(m.where.equals))
      )
        return '「' + m.title + '」的筛选条件与字段不匹配';
    }
  }
  for (const item of profile.charts) {
    const f = field(item.group);
    if (!f || (item.period !== '原值' && f.kind !== '日期'))
      return '「' + item.title + '」的分组字段或日期粒度无效';
  }
  return '';
}
export function planIssue(plan: ToolPlan) {
  const fields = plan.fields.map((field, i) => ({ ...field, id: String(i) }));
  for (const f of fields) {
    const issue = validateField(fields, f);
    if (issue) return f.name + ' · ' + issue;
  }
  return profileIssue(plan, fields);
}
// Normalize once at the model boundary. Both preview and creation consume the same data contract.
export function preparePlan(raw: unknown): ToolPlan {
  const parsed = toolPlanSchema.safeParse(raw);
  if (!parsed.success)
    throw Error('请核对工具名称、字段、图表类型与格式。只支持结构化的工具方案。');
  const plan = parsed.data;
  const defaults = defaultProfile(plan.fields);
  if (!plan.primary) plan.primary = defaults.primary;
  if (!plan.charts.length) plan.charts = defaults.charts;
  if (typeof raw === 'object' && raw && !('metrics' in raw)) plan.metrics = defaults.metrics;
  const problem = planIssue(plan);
  if (problem) throw Error(problem);
  return plan;
}
function readObject(text: string): unknown {
  if (text.length > 60000) throw Error('方案过长，请减少字段或图表数量');
  const json = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw Error('模型没有返回完整的工具方案，请精简需求后重试');
  }
  return parsed;
}
export function readGeneratedPlan(text: string) {
  return preparePlan(readObject(text));
}

// Only this explicitly selected projection may accompany a model request.
// Exclude row IDs, contents, defaults, enum options, HTML, credentials and grants.
export const toolContextSchema = z
  .strictObject({
    mode: z.enum(['bind', 'adjust']),
    fields: z
      .array(z.strictObject({ name: label, kind: z.enum(writableFieldKinds) }))
      .min(1)
      .max(24),
  })
  .refine((v) => new Set(v.fields.map((f) => f.name)).size === v.fields.length);
export type ToolContext = z.infer<typeof toolContextSchema>;
export const toolDeltaSchema = z.strictObject({
  title: label.max(100).optional(),
  description: z.string().trim().max(180).optional(),
  theme: z.enum(toolThemes).optional(),
  icon: z.enum(toolIcons).optional(),
  layout: z.enum(['表格', '卡片']).optional(),
  primary: label.optional(),
  fields: z.array(fieldSchema).max(24).optional(),
  metrics: z.array(measure).max(3).optional(),
  charts: z.array(chart).max(4).optional(),
});
export type ToolDelta = z.infer<typeof toolDeltaSchema>;
export function readToolDelta(text: string, context: ToolContext): ToolDelta {
  const raw = readObject(text);
  const result = toolDeltaSchema.safeParse(raw);
  if (!result.success)
    throw Error('请核对新增字段、图表和指标。增量方案不能包含代码、授权或原始记录。');
  const delta = result.data;
  const existing = new Map(context.fields.map((f) => [f.name, f]));
  for (const f of delta.fields || []) {
    if (existing.has(f.name) && existing.get(f.name)?.kind !== f.kind)
      throw Error('不能修改原有字段类型，请在数据库核对。');
    if (f.required || f.initial) throw Error('新增列只支持留空的可选字段，避免改写历史记录。');
  }
  delta.fields = delta.fields?.filter((f) => !existing.has(f.name));
  const names = [...context.fields, ...(delta.fields || [])];
  if (new Set(names.map((f) => f.name)).size !== names.length || names.length > 24)
    throw Error('字段重复或超过 24 个');
  const columns = names.map((f) => ({ ...f, options: '' }));
  for (const m of [...(delta.charts || []), ...(delta.metrics || [])]) {
    if (
      m.operation !== '计数' &&
      !names.some((f) => f.name === m.value && numericKinds.has(f.kind))
    )
      throw Error('请让模型使用已勾选的数值字段');
    if (
      m.where &&
      !existing.has(m.where.field) &&
      !delta.fields?.some((f) => f.name === m.where!.field)
    )
      throw Error('筛选条件引用了未勾选字段');
  }
  for (const c of delta.charts || []) {
    if (!columns.some((f) => f.name === c.group && (c.period === '原值' || f.kind === '日期')))
      throw Error('图表使用了未选择的分组字段或日期');
  }
  if (delta.primary && !columns.some((f) => f.name === delta.primary))
    throw Error('记录标题需使用已勾选的字段');
  if (
    !delta.fields?.length &&
    !delta.metrics?.length &&
    !delta.charts?.length &&
    !delta.theme &&
    !delta.icon &&
    !delta.description &&
    !delta.layout &&
    !delta.primary
  )
    throw Error('没有可用的设计变更，请补充需求');
  return delta;
}
function applyByName<T extends { title: string }>(base: T[], patch: T[], max: number) {
  const next = base.slice();
  for (const item of patch) {
    const index = next.findIndex((m) => m.title === item.title);
    if (index < 0) next.push(item);
    else next[index] = item;
  }
  if (next.length > max) throw Error('工具最多包含 3 个指标和 4 张图表，请先移除不需要的统计项。');
  return next;
}
export function extendTool(base: ToolPlan, delta: ToolDelta, adjust: boolean): ToolPlan {
  const { fields, charts, metrics, title, ...display } = delta;
  const merged = toolPlanSchema.safeParse({
    ...base,
    ...display,
    title: adjust ? base.title : title || base.title,
    fields: [...base.fields, ...(fields || [])],
    metrics: applyByName(adjust || !metrics?.length ? base.metrics : [], metrics ?? [], 3),
    charts: applyByName(adjust || !charts?.length ? base.charts : [], charts ?? [], 4),
  });
  if (!merged.success) throw Error('无法应用此设计，请核对勾选字段、统计数量和名称');
  const issue = planIssue(merged.data);
  if (issue) throw Error(issue);
  return merged.data;
}
