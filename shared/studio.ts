import { z } from 'zod';
const id = z.uuid();
const name = z.string().trim().min(1).max(120);
const cell = z.string().max(16384);
export const fieldKinds = [
  '文本',
  '数字',
  '日期',
  '附件',
  '评分',
  '网址',
  '枚举',
  '进度',
  '关联',
  '公式',
] as const;
const field = z.strictObject({
  id,
  name,
  kind: z.enum(fieldKinds),
  options: z.string().max(512),
  required: z.boolean(),
  initial: cell,
});
const view = z.strictObject({
  name,
  mode: z.enum(['表格', '卡片', '看板', '日历']),
  filter: z.string().max(500),
  group: z.string().max(36),
  sort: z.string().max(36),
  desc: z.boolean(),
});
const row = z.strictObject({ id, cells: z.record(id, cell) });
const table = z.strictObject({
  id,
  name,
  fields: z.array(field).max(100),
  rows: z.array(row).max(10000),
  views: z.array(view).max(60),
});
const database = z.strictObject({ id, name, tables: z.array(table).max(60) });
const project = z.strictObject({
  id,
  completedAt: z.iso.datetime().optional(),
  archivedAt: z.iso.datetime().optional(),
  name,
  notes: z.array(z.string().max(256)).max(1000),
  tasks: z.array(z.string().max(256)).max(1000),
  calendar: z
    .array(
      z
        .string()
        .regex(/^(?:block|event):[A-Za-z0-9_-]{1,128}$/)
        .max(160),
    )
    .max(1000)
    .optional(),
  files: z.array(z.string().max(2048)).max(1000),
  journal: z.array(z.strictObject({ at: z.iso.datetime(), text: cell })).max(500),
});
const reading = z.strictObject({
  id,
  name,
  source: z.string().max(2048),
  progress: z.number().int().min(0).max(100),
  page: z.int().positive().optional(),
  pages: z.int().positive().optional(),
  sourceVersion: z.string().min(1).max(128).optional(),
  quotes: z
    .array(
      z.strictObject({
        text: cell,
        comment: cell,
        tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
        projectId: id.optional(),
        line: z.number().int().min(0),
        sourceVersion: z.string().min(1).max(128).optional(),
        start: z.int().nonnegative().optional(),
      }),
    )
    .max(500),
});
const nodeId = z.string().trim().min(1).max(160);
const edge = z.strictObject({
  id,
  from: nodeId,
  to: nodeId,
  relation: name,
  at: z.iso.datetime(),
  removedAt: z.iso.datetime().optional(),
});
export const studioSchema = z.strictObject({
  databases: z.array(database).max(100),
  projects: z.array(project).max(100),
  reading: z.array(reading).max(2000),
  edges: z.array(edge).max(5000),
  layout: z.array(z.strictObject({ name, wide: z.boolean(), hidden: z.boolean() })).max(30),
});
export type Studio = z.infer<typeof studioSchema>;
export type MiniTable = z.infer<typeof table>;
export type MiniField = z.infer<typeof field>;
export type MiniRow = z.infer<typeof row>;
export type MiniView = z.infer<typeof view>;
/** Row arrays missing from a projected snapshot are placeholders, never an instruction to clear a table. */
export type DeferredTables = Record<
  string,
  { count: number; bytes: number; labels?: Record<string, string> }
>;
export type StudioSnapshot = {
  version: number;
  scope: string;
  data: Studio;
  deferred?: DeferredTables;
};
export function emptyStudio(): Studio {
  return {
    databases: [],
    projects: [],
    reading: [],
    edges: [],
    layout: ['今天', '日程', '习惯', '收集箱', '最近工作', '通知'].map((name) => ({
      name,
      wide: false,
      hidden: false,
    })),
  };
}
export type AuditFile = {
  assetId?: string;
  path: string;
  size: number;
  date: string;
  hash?: string;
  index?: import('./office-audit.js').OfficeAudit;
  skip?: string;
  refs: string[];
};
export type AuditReport = {
  files: AuditFile[];
  issues: { path: string; reason: string }[];
  partial: boolean;
  scanned: number;
};
