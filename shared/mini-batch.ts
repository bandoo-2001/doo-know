import type { MiniField, MiniRow, Studio } from './studio.js';
import { validateCell } from './mini-fields.js';
import { studioLimit } from './studio-integrity.js';

export type BatchFill = { ids: string[]; field: string; value: string };
export type RowReferences = Record<string, number>;
export type BatchUndoResult = {
  restored: number;
  skipped: { id: string; index: number; reason: string }[];
};
export type BatchReceipt = {
  id: string;
  table: string;
  field: string;
  at: number;
  count: number;
  version: number;
  result?: BatchUndoResult;
};

export function countRowReferences(
  databases: Studio['databases'],
  target: MiniRow[],
): RowReferences {
  const ids = new Set(target.map((r) => r.id));
  const counts: RowReferences = {};
  for (const db of databases)
    for (const table of db.tables) {
      const links = table.fields.filter((f) => f.kind === '关联');
      if (!links.length) continue;
      for (const row of table.rows) {
        const referenced = new Set<string>();
        for (const field of links) {
          const ref = row.cells[field.id];
          if (ref?.startsWith('row:') && ids.has(ref.slice(4))) referenced.add(ref.slice(4));
        }
        for (const id of referenced) counts[id] = (counts[id] ?? 0) + 1;
      }
    }
  return counts;
}

export const canFill = (field: MiniField) => !['公式', '关联', '附件'].includes(field.kind);

/** Empty cells are ignored and similar labels are only suggestions. Never remove any row. */
export function matchingGroups(rows: MiniRow[], field: string) {
  const groups = new Map<string, MiniRow[]>();
  for (const row of rows) {
    const key = row.cells[field]?.normalize('NFKC').trim().toLowerCase();
    if (!key) continue;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

/** Scope fields to the caller's visible subset, while keeping hidden cells intact. */
export function fillRows(
  rows: MiniRow[],
  fields: MiniField[],
  change: BatchFill,
  requireContent = false,
) {
  const field = fields.find((f) => f.id === change.field);
  if (!field || !canFill(field)) throw Error('只能修改当前允许编辑的普通字段');
  const issue = validateCell(field, change.value);
  if (issue) throw Error(field.name + ' · ' + issue);
  const ids = new Set(change.ids);
  if (!ids.size || ids.size !== change.ids.length) throw Error('请选择不同的记录');
  // Bound repeated large values before constructing or serializing the new snapshot.
  if (ids.size * new TextEncoder().encode(JSON.stringify(change.value)).byteLength > studioLimit)
    throw Error('批量内容将超过工作台容量，请减少记录或缩短填写内容');
  let count = 0;
  const updated = rows.map((row) => {
    if (!ids.delete(row.id) || (row.cells[field.id] ?? '') === change.value) return row;
    const cells = { ...row.cells, [field.id]: change.value };
    if (requireContent && !fields.some((f) => cells[f.id]?.trim()))
      throw Error('不能清空记录的全部可见内容');
    count++;
    return { id: row.id, cells };
  });
  if (ids.size) throw Error('选中的记录已变化，请刷新核对');
  if (!count) throw Error('选中的记录没有变化');
  return { rows: updated, count };
}
