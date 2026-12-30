import { z } from 'zod';
const id = z.uuid();
const name = z.string().trim().min(1).max(120);
const text = z.string().max(16384);
const project = z.strictObject({
  id,
  completedAt: z.iso.datetime().optional(),
  archivedAt: z.iso.datetime().optional(),
  name,
  notes: z.array(z.string().max(256)).max(1000),
  tasks: z.array(z.string().max(256)).max(1000),
  listIds: z
    .array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
    .max(100)
    .optional(),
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
  journal: z
    .array(
      z.strictObject({ at: z.iso.datetime(), text, noteId: z.string().min(1).max(256).optional() }),
    )
    .max(500),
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
        text,
        comment: text,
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
  projects: z.array(project).max(100),
  reading: z.array(reading).max(2000),
  edges: z.array(edge).max(5000),
});
export type Studio = z.infer<typeof studioSchema>;
export type StudioSnapshot = {
  version: number;
  scope: string;
  data: Studio;
};
export function emptyStudio(): Studio {
  return {
    projects: [],
    reading: [],
    edges: [],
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
