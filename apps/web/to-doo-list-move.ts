import { TO_DOO_LIST_MAX_DEPTH, type ToDooEntityMap } from '../../shared/to-doo-contracts';
import { toDooListSubtreeDepth } from './to-doo-list-select-tree';
import { toDooListRows, type ToDooListRow } from './to-doo-list-tree';

type List = ToDooEntityMap['list'];
export type ListRow = ToDooListRow<List>;
export type ListPlacement = {
  kind: 'before' | 'after' | 'inside';
  target: List | null;
  parentId: string | null;
};
export type ListDrop = ListPlacement | { kind: 'blocked'; reason: string };

export function listDrop(
  source: List,
  target: ListRow | null,
  ratio: number,
  subtreeDepth: number,
): ListDrop | undefined {
  if (source.id === target?.list.id) return;
  if (target?.ancestorIds.includes(source.id))
    return { kind: 'blocked', reason: '不能移入自己的子清单' };
  const kind = !target ? 'inside' : ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside';
  const parentId = (kind === 'inside' ? target?.list.id : target?.list.parentId) ?? null;
  if (kind === 'inside' && parentId === source.parentId)
    return { kind: 'blocked', reason: parentId ? '已在这个清单中' : '已在顶层' };
  const depth = target ? target.depth + Number(kind === 'inside') : 0;
  if (depth + subtreeDepth > TO_DOO_LIST_MAX_DEPTH)
    return { kind: 'blocked', reason: '清单层级最多支持 ' + TO_DOO_LIST_MAX_DEPTH + ' 层' };
  return { kind, target: target?.list ?? null, parentId };
}

const rank = (value: number) => String(value).padStart(10, '0');

// Use the same sibling order as navigation, including folded and legacy lists.
// A gap only needs one write. Tied legacy keys (often "a0") or exhausted gaps
// are spaced out in one version-checked transaction in the destination branch.
export function listMoveChanges(lists: List[], sourceId: string, move: ListPlacement) {
  const rows = toDooListRows(lists);
  const source = rows.find((row) => row.list.id === sourceId)?.list;
  const target = move.target ? rows.find((row) => row.list.id === move.target?.id) : null;
  if (!source || (move.target && !target) || target?.list.revision !== move.target?.revision)
    return [];
  const ratio = move.kind === 'inside' ? 0.5 : move.kind === 'before' ? 0 : 1;
  const checked = listDrop(source, target ?? null, ratio, toDooListSubtreeDepth(lists, sourceId));
  if (!checked || checked.kind === 'blocked' || checked.parentId !== move.parentId) return [];
  const siblings = rows.map((row) => row.list).filter((list) => list.parentId === move.parentId);
  const next = siblings.filter((list) => list.id !== sourceId);
  let index = next.length;
  if (move.kind !== 'inside') {
    index = next.findIndex((list) => list.id === move.target?.id);
    if (index < 0) return [];
    if (move.kind === 'after') index++;
  }
  if (siblings[index]?.id === sourceId) return [];

  const change = (list: List, orderKey: string) => ({
    kind: 'list' as const,
    expectedRevision: list.revision,
    entity: { id: list.id, parentId: move.parentId, orderKey },
  });
  const left = next[index - 1]?.orderKey;
  const right = next[index]?.orderKey;
  const fits = (key: string) =>
    (!left || left.localeCompare(key) < 0) && (!right || key.localeCompare(right) < 0);
  const low = left ? Number(left) : 0;
  const high = right && right !== 'a0' ? Number(right) : 10 ** 10;
  const key = rank(Math.floor((low + high) / 2));
  if (/^\d{10}$/.test(key) && fits(key)) return [change(source, key)];
  // Appending after a legacy key (e.g. "a0") does not require changing its owner.
  if (left && left.length < 128 && fits(left + '1')) return [change(source, left + '1')];
  next.splice(index, 0, source);
  const step = Math.floor(10 ** 10 / (next.length + 1));
  return next.flatMap((list, i) => {
    const orderKey = rank((i + 1) * step);
    return list.id === sourceId || list.orderKey !== orderKey ? [change(list, orderKey)] : [];
  });
}
