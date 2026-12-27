import { z } from 'zod';
import type { MiniField, MiniTable, Studio } from './studio.js';
import { finiteDecimal, validateCell, validateField } from './mini-fields.js';

import { writableFieldKinds, toolProfileSchema, profileIssue } from './personal-tools.js';
export { writableFieldKinds };
export const flowSteps = ['通知', '笔记', '任务', 'AI 分析', 'Webhook'] as const;
export const comparisons = ['包含', '等于', '非空', '大于', '小于'] as const;
const plainName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\x00-\x1f]+$/);
const stepList = z
  .array(z.enum(flowSteps))
  .max(flowSteps.length)
  .refine((items) => new Set(items).size === items.length);
const condition = z.strictObject({
  field: z.string().max(36),
  operator: z.enum(comparisons).optional(),
  contains: z.string().max(100),
  steps: stepList,
});
export const lightSchema = z
  .strictObject({
    title: plainName.max(100),
    table: z.uuid(),
    fields: z.array(z.uuid()).min(1).max(40),
    published: z.boolean(),
    hook: z.boolean(),
    sandboxAppend: z.boolean().optional(),
    html: z.string().max(65536),
    rule: condition,
    tool: toolProfileSchema.optional(),
    // Private tool columns are never part of visitor, sandbox or webhook input.
    privateFields: z.array(z.uuid()).max(24).optional(),
  })
  .refine((spec) => new Set(spec.fields).size === spec.fields.length);
export type LightSpec = z.infer<typeof lightSchema>;
export type LightConfig = { id: string; version: number; designVersion?: number; spec: LightSpec };
export function appearanceOnly(prior: LightSpec, next: LightSpec) {
  const permissions = (spec: LightSpec) =>
    JSON.stringify({
      ...lightSchema.parse(spec),
      title: undefined,
      tool: undefined,
      privateFields: undefined,
      sandboxAppend: !!spec.sandboxAppend,
    });
  return (
    (next.title !== prior.title ||
      JSON.stringify(next.tool) !== JSON.stringify(prior.tool) ||
      JSON.stringify(next.privateFields ?? []) !== JSON.stringify(prior.privateFields ?? [])) &&
    permissions(prior) === permissions(next)
  );
}
export function ownerColumns(spec: LightSpec) {
  return [...spec.fields, ...(spec.privateFields || [])];
}
export type FlowItem = {
  id: string;
  app: string;
  at: number;
  steps: string[];
  row: string;
  title: string;
  done: string[];
  paused?: string;
  /** Only exposed to the owner in the full inbox, never in summaries or public forms. */
  analysis?: string;
};
export type FlowStepResult =
  | { ok: true; noteId?: string; taskId?: string; analysis?: string }
  | { ok: false; awaitingInput: true; question: string };
export const analysisMaxLength = 8192;
export type LightStep = (typeof flowSteps)[number];
export const writable = (field: MiniField) =>
  writableFieldKinds.some((kind) => field.kind === kind);

export function tableSignature(t: MiniTable) {
  return JSON.stringify(
    t.fields.map(({ id, name, kind, options, required, initial }) => ({
      id,
      name,
      kind,
      options,
      required,
      initial,
    })),
  );
}
export function formFields(t: MiniTable, spec: LightSpec) {
  if (t.id !== spec.table) throw Error('当前表与轻应用绑定不匹配');
  const index = new Map(t.fields.map((f) => [f.id, f]));
  if (index.size !== t.fields.length) throw Error('字段标识重复，请先核对目标表');
  return spec.fields.map((id) => {
    const f = index.get(id);
    if (!f || !writable(f)) throw Error('表单只能使用已授权的普通字段');
    return f;
  });
}
export function targetTable(data: Studio, spec: LightSpec) {
  const tables = data.databases.flatMap((d) => d.tables.filter((t) => t.id === spec.table));
  if (tables.length !== 1) throw Error('数据表已移除或标识重复');
  return tables[0];
}
export function formIssue(t: MiniTable, spec: LightSpec) {
  if (!lightSchema.safeParse(spec).success) return '请填写名称，选择 1 至 40 个字段并核对步骤';
  try {
    const ids = ownerColumns(spec);
    if (ids.length > 40 || ids.length !== new Set(ids).size) return '工具字段重复或超过 40 个';
    const fields = formFields(t, { ...spec, fields: ids });
    if (spec.tool) {
      const issue = profileIssue(spec.tool, fields);
      if (issue) return issue;
    }
  } catch (e) {
    return (e as Error).message;
  }
  for (const field of t.fields) {
    const issue = validateField(t.fields, field);
    if (issue) return field.name + ' · ' + issue;
    if (!spec.fields.includes(field.id) && field.required && !field.initial)
      return '请包含无默认值的必填字段「' + field.name + '」';
  }
  const rule = spec.rule;
  if (rule.field && !spec.fields.includes(rule.field)) return '条件字段不在授权范围';
  if (rule.field && rule.operator !== '非空' && !rule.contains.trim())
    return '请填写触发条件的比较值';
  if (
    rule.field &&
    (rule.operator === '大于' || rule.operator === '小于') &&
    !finiteDecimal(rule.contains)
  )
    return '大小比较需要有效数字';
  return '';
}
export function formRecord(t: MiniTable, spec: LightSpec, values: Record<string, string>) {
  const fields = formFields(t, spec);
  if (Object.keys(values).some((k) => !spec.fields.includes(k))) throw Error('表单含未授权的列');
  const cells: Record<string, string> = {};
  for (const f of fields) {
    const v = values[f.id] ?? '';
    const problem = validateCell(f, v);
    if (v.length > 4096 || problem) throw Error(f.name + ' · ' + (problem || '最多 4096 字符'));
    cells[f.id] = v;
  }
  if (!Object.values(cells).some((v) => v.trim())) throw Error('请填写至少一项内容');
  // Private defaults are assigned only inside the owner/server process.
  for (const f of t.fields.filter((f) => !spec.fields.includes(f.id) && f.kind !== '公式')) {
    if (validateCell(f, f.initial)) throw Error('缺少必要字段，请联系表单创建者');
    cells[f.id] = f.initial;
  }
  return cells;
}
export function applies(rule: LightSpec['rule'], values: Record<string, string>) {
  if (!rule.field) return true;
  const supplied = values[rule.field] ?? '';
  switch (rule.operator) {
    case '非空':
      return !!supplied.trim();
    case '等于':
      return supplied === rule.contains;
    case '大于':
      return (
        finiteDecimal(supplied) &&
        finiteDecimal(rule.contains) &&
        Number(supplied) > Number(rule.contains)
      );
    case '小于':
      return (
        finiteDecimal(supplied) &&
        finiteDecimal(rule.contains) &&
        Number(supplied) < Number(rule.contains)
      );
    default:
      return !!rule.contains && supplied.includes(rule.contains);
  }
}

// A sandbox may send a proposal using column names. Only the host user can
// accept it. The channel has no method for requesting or receiving row data.
export function sandboxProposal(raw: unknown, fields: MiniField[]) {
  const { values } = z
    .strictObject({
      type: z.literal('dooknow-form'),
      values: z.record(plainName, z.union([z.string().max(4096), z.number()])),
    })
    .parse(raw);
  const cells: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) {
    const f = fields.find((item) => item.name === name);
    if (!f || !writable(f)) throw Error('页面请求了未授权的字段');
    cells[f.id] = String(value);
  }
  return cells;
}

const specification = z.strictObject({
  title: plainName.max(100),
  html: z.string().min(1).max(65536),
  fields: z
    .array(
      z.union([
        plainName,
        z.strictObject({
          name: plainName,
          kind: z.enum(writableFieldKinds).default('文本'),
          required: z.boolean().default(false),
          initial: z.string().max(4096).default(''),
          options: z.string().max(512).default(''),
        }),
      ]),
    )
    .min(1)
    .max(40),
  rule: condition.extend({ field: z.string().max(120) }).optional(),
});
export function generatedDraft(json: string, makeId: () => string) {
  if (json.length > 180000) throw Error('生成结果过长');
  const result = specification.safeParse(
    JSON.parse(
      json
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    ),
  );
  if (!result.success)
    throw Error('请核对应用名称、自包含 HTML、普通字段与规则。生成结果不能包含授权设置。');
  const input = result.data;
  const fields: MiniField[] = input.fields.map((f, i) => ({
    id: makeId(),
    ...(typeof f === 'string'
      ? { name: f, kind: '文本' as const, initial: '', options: '', required: i === 0 }
      : f),
  }));
  for (const f of fields) {
    const issue = validateField(fields, f);
    if (issue) throw Error(f.name + ' · ' + issue);
  }
  const rule = input.rule ?? { field: '', steps: [], contains: '' };
  const conditionField = fields.find((f) => f.name === rule.field);
  if (rule.field && !conditionField) throw Error('触发条件必须使用表内字段名');
  // External delivery is an owner setting, never a generated default.
  if (rule.steps.includes('Webhook')) throw Error('外部投递须由主人在流程中亲自启用');
  const table: MiniTable = { id: makeId(), name: input.title, rows: [], fields, views: [] };
  const spec: LightSpec = {
    title: input.title,
    html: input.html,
    fields: fields.map((f) => f.id),
    table: table.id,
    published: false,
    hook: false,
    sandboxAppend: false,
    rule: { ...rule, field: conditionField?.id || '' },
  };
  const issue = formIssue(table, spec);
  if (issue) throw Error(issue);
  return { table, spec };
}
