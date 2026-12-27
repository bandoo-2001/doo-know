import type { DeferredTables, Studio, StudioSnapshot } from './studio.js';
import { evaluate } from './mini-query.js';

/** Project newly read snapshots only. Do not cache a projection as the persisted source. */
export function deferStudioRows(data: Studio, requested: string): DeferredTables | undefined {
  const deferred: DeferredTables = {};
  const encoder = new TextEncoder();
  // Include just the titles referenced by this table, not unrelated record contents.
  const linked = new Set<string>();
  const active = requested === 'none' ? undefined : tableIndex(data).get(requested);
  if (active) {
    for (const field of active.fields.filter((f) => f.kind === '关联'))
      for (const row of active.rows) {
        const value = row.cells[field.id];
        if (value?.startsWith('row:')) linked.add(value.slice(4));
      }
  }
  for (const database of data.databases) {
    for (const table of database.tables) {
      if (table.id === requested || !table.rows.length) continue;
      deferred[table.id] = {
        count: table.rows.length,
        bytes: encoder.encode(JSON.stringify(table.rows)).byteLength - 2,
      };
      if (linked.size) {
        const label = table.fields.find((f) => f.kind === '文本') ?? table.fields[0];
        for (const row of table.rows) {
          if (!linked.has(row.id)) continue;
          const labels = (deferred[table.id].labels ??= {});
          labels[row.id] = (label && evaluate(table, row, label)) || row.id;
        }
      }
      table.rows = [];
    }
  }
  return Object.keys(deferred).length ? deferred : undefined;
}

function tableIndex(data: Studio) {
  return new Map(
    data.databases.flatMap((db) => db.tables.map((table) => [table.id, table] as const)),
  );
}

/** Hydrate both sides of the local edit. Unread rows cannot have local changes.
 * During a rebase, these rows take their value from the latest server snapshot. */
export function fillDeferred(base: Studio, current: StudioSnapshot, loaded: StudioSnapshot) {
  if (current.scope !== loaded.scope) throw Error('知识库已切换，请刷新后核对');
  if (!current.deferred) return;
  const old = tableIndex(base);
  const local = tableIndex(current.data);
  const server = tableIndex(loaded.data);
  const missing: DeferredTables = { ...current.deferred };
  for (const id of Object.keys(missing)) {
    const labels = loaded.deferred?.[id]?.labels;
    if (labels) missing[id] = { ...missing[id], labels: { ...missing[id].labels, ...labels } };
  }
  const ready = Object.keys(missing).filter((id) => !loaded.deferred?.[id]);
  for (const id of ready) {
    if (old.get(id)?.rows.length || local.get(id)?.rows.length)
      throw Error('未载入的表已有本地修改，请恢复编辑副本后重试');
    if (current.version === loaded.version && (!server.has(id) || !old.has(id) || !local.has(id)))
      throw Error('数据表已变化，请刷新后核对');
  }
  for (const id of ready) {
    const rows = server.get(id)?.rows;
    if (rows) {
      const original = old.get(id);
      const active = local.get(id);
      if (original) original.rows = JSON.parse(JSON.stringify(rows));
      if (active) active.rows = rows;
    }
    delete missing[id];
  }
  current.deferred = Object.keys(missing).length ? missing : undefined;
}

/** A patch to a parent object may implicitly replace all its children. */
export function deferredIntact(before: Studio, after: Studio, ids: string[]) {
  if (new Set(ids).size !== ids.length) return false;
  const old = tableIndex(before);
  const next = tableIndex(after);
  return ids.every(
    (id) => old.has(id) && JSON.stringify(old.get(id)) === JSON.stringify(next.get(id)),
  );
}
