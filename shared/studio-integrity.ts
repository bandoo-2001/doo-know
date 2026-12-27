import { formulaCall } from './mini-fields.js';
import type { DeferredTables, Studio } from './studio.js';

export type StudioDependencies = {
  scope: string;
  tools: {
    id: string;
    table: string;
    title: string;
    fields: string[];
    published: boolean;
    hook: boolean;
  }[];
  pendingRows: string[];
};
type Removal = { database?: string; table?: string; field?: string; row?: string };
export const studioLimit = 8_000_000;
export function studioUsage(data: Studio, deferred?: DeferredTables) {
  const bytes = (x: unknown) => new TextEncoder().encode(JSON.stringify(x)).byteLength;
  const omitted = deferred ? Object.values(deferred).reduce((n, item) => n + item.bytes, 0) : 0;
  const sections = (Object.keys(data) as (keyof Studio)[]).map((key) => ({
    key,
    bytes: bytes(data[key]) + (key === 'databases' ? omitted : 0),
  }));
  const total = bytes(data) + omitted;
  return {
    total,
    sections,
    remaining: Math.max(studioLimit - total, 0),
    percentage: (100 * total) / studioLimit,
  };
}
export function removalImpact(data: Studio, target: Removal, deps: StudioDependencies) {
  const ids = new Set<string>(),
    tables = new Set<string>(),
    views: string[] = [],
    formulas: string[] = [];
  const references: {
    table: string;
    database: string;
    row: string;
    field: string;
    title: string;
  }[] = [];
  if (target.row) ids.add(target.row);
  for (const db of data.databases)
    for (const table of db.tables) {
      if (target.field && target.table === table.id) {
        const field = table.fields.find((f) => f.id === target.field);
        views.push(
          ...table.views
            .filter((v) => v.group === target.field || v.sort === target.field)
            .map((v) => v.name),
        );
        if (field)
          for (const f of table.fields) {
            const expr = f.kind === '公式' && formulaCall(f.options);
            if (expr && [expr.left, expr.right].includes(field.name)) formulas.push(f.name);
          }
      } else if (
        !target.field &&
        !target.row &&
        (target.database === db.id || target.table === table.id)
      ) {
        tables.add(table.id);
        for (const row of table.rows) ids.add(row.id);
      }
    }
  if (ids.size)
    for (const db of data.databases)
      for (const table of db.tables) {
        if (tables.has(table.id)) continue;
        const fields = table.fields.filter((f) => f.kind === '关联');
        const name = table.fields.find((f) => f.kind === '文本')?.id;
        for (const f of fields)
          for (const row of table.rows) {
            const value = row.cells[f.id];
            if (!ids.has(row.id) && value?.startsWith('row:') && ids.has(value.slice(4)))
              references.push({
                database: db.id,
                table: table.id,
                row: row.id,
                field: f.id,
                title: [db.name, table.name, f.name, name && row.cells[name]]
                  .filter(Boolean)
                  .join(' / '),
              });
          }
      }
  const tools = deps.tools.filter(
    (t) =>
      tables.has(t.table) ||
      !!(target.field && t.table === target.table && t.fields.includes(target.field)),
  );
  const flows = deps.pendingRows.filter((id) => ids.has(id)).length;
  return {
    references,
    tools,
    views,
    formulas,
    flows,
    blocked: !!(references.length || tools.length || flows || formulas.length),
  };
}

/** Check the resulting state under the same write lock as the CAS. Existing broken
 * references remain repairable. Removing a referenced row is blocked. */
export function deletionIssue(before: Studio, after: Studio, deps: StudioDependencies) {
  const tables = (s: Studio) => s.databases.flatMap((d) => d.tables);
  const prev = new Map(tables(before).map((t) => [t.id, t]));
  const next = new Map(tables(after).map((t) => [t.id, t]));
  for (const tool of deps.tools) {
    const old = prev.get(tool.table),
      t = next.get(tool.table);
    if (!old) continue;
    if (
      !t ||
      tool.fields.some(
        (id) => old.fields.some((f) => f.id === id) && !t.fields.some((f) => f.id === id),
      )
    )
      return '「' + tool.title + '」正在使用该表或字段，请先在轻应用中解除绑定。';
  }
  const known = new Set(tables(before).flatMap((t) => t.rows.map((r) => r.id)));
  const kept = new Set(tables(after).flatMap((t) => t.rows.map((r) => r.id)));
  if (deps.pendingRows.some((id) => known.has(id) && !kept.has(id)))
    return '记录仍有未完成的流程，请先处理或取消该流程。';
  for (const t of next.values()) {
    for (const f of t.fields.filter((f) => f.kind === '关联')) {
      for (const r of t.rows) {
        const link = r.cells[f.id];
        if (link?.startsWith('row:') && !kept.has(link.slice(4)) && known.has(link.slice(4)))
          return '「' + t.name + ' / ' + f.name + '」仍在引用待删除的记录，请先解除关联。';
      }
    }
  }
  return '';
}
