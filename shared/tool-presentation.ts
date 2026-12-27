import { z } from 'zod';
import type { MiniField } from './studio.js';
import { enumValues, validDate } from './mini-fields.js';
import { profileIssue, type ToolProfile } from './personal-tools.js';

// The history is display-only. It never includes grants, source rows, scripts or API keys.
export type ToolDisplay = {
  fields: Pick<MiniField, 'name' | 'kind' | 'id' | 'required'>[];
  profile: ToolProfile;
  title: string;
};
export type ToolHistoryEntry = {
  id: string;
  at: number;
  source: string;
  version: number;
  revision: number;
  display: ToolDisplay;
  incompatible?: string;
};
export type ToolHistory = {
  current: ToolDisplay;
  items: ToolHistoryEntry[];
  scope: string;
  version: number;
  revision: number;
};

// Reconnect presentation references by stable column ID only, never by a reused name.
export function restoreDisplay(
  snapshot: ToolDisplay,
  fields: MiniField[],
  current: ToolProfile,
  styleOnly = false,
): ToolProfile {
  const { theme, layout, icon, description } = snapshot.profile;
  if (styleOnly) return { ...current, theme, layout, icon, description };
  const rename = (name: string) => {
    if (!name) return name;
    const prior = snapshot.fields.find((f) => f.name === name);
    const target = prior && fields.find((f) => f.id === prior.id && f.kind === prior.kind);
    if (!target) throw Error('原字段「' + name + '」已移除或类型已变化');
    return target.name;
  };
  const profile = structuredClone(snapshot.profile);
  profile.primary = rename(profile.primary);
  for (const item of [...profile.charts, ...profile.metrics]) {
    item.value = rename(item.value);
    if (item.where) item.where.field = rename(item.where.field);
  }
  for (const chart of profile.charts) chart.group = rename(chart.group);
  const issue = profileIssue(profile, fields);
  if (issue) throw Error(issue);
  return profile;
}

const date = z.union([z.literal(''), z.string().length(10).refine(validDate)]);
export const toolViewConfig = z.strictObject({
  query: z.string().max(512),
  filters: z.record(z.uuid(), z.string().max(512)),
  date: z.union([z.literal(''), z.uuid()]),
  start: date,
  end: date,
  relative: z.enum(['本月', '上月', '指定日期']).default('指定日期'),
  compare: z.boolean(),
  sort: z.union([z.literal(''), z.uuid()]),
  desc: z.boolean(),
  layout: z.enum(['卡片', '表格']),
  pane: z.enum(['records', 'stats']),
});
export const namedToolView = z.strictObject({
  id: z.uuid(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(48)
    .regex(/^[^\u0000-\u001f]+$/u),
  config: toolViewConfig,
});
export const toolViewList = z.strictObject({
  version: z.int().nonnegative(),
  items: z.array(namedToolView).max(30),
  defaultId: z.uuid().optional(),
});
export type ToolViewConfig = z.infer<typeof toolViewConfig>;
export type NamedToolView = z.infer<typeof namedToolView>;
export type ToolViewList = z.infer<typeof toolViewList>;
export function viewIssue(view: ToolViewConfig, fields: MiniField[]) {
  const find = (id: string) => fields.find((f) => f.id === id);
  if (view.sort && !find(view.sort)) return '排序字段已移除';
  if (
    (view.date || view.start || view.end || view.compare || view.relative !== '指定日期') &&
    find(view.date)?.kind !== '日期'
  )
    return '日期字段已变化';
  if (view.start && view.end && view.start > view.end) return '日期范围无效';
  for (const [id, value] of Object.entries(view.filters)) {
    const field = find(id);
    if (!field || field.kind !== '枚举' || !enumValues(field).includes(value))
      return '原筛选字段或选项已变化';
  }
  return '';
}
