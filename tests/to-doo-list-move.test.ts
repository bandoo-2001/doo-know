import { expect, test } from 'vitest';
import { toDooEntitySchemas } from '../shared/to-doo-contracts';
import { toDooListRows } from '../apps/web/to-doo-list-tree';
import { listDrop, listMoveChanges, type ListPlacement } from '../apps/web/to-doo-list-move';

const now = '2026-12-29T00:00:00Z';
function list(id: string, parentId: string | null = null, orderKey = 'a0') {
  return toDooEntitySchemas.list.parse({
    id,
    name: id,
    parentId,
    orderKey,
    revision: 'r-' + id,
    createdAt: now,
    updatedAt: now,
  });
}
test('moving between equal legacy keys keeps child order and only writes destination siblings', () => {
  const lists = [list('a'), list('child', 'a'), list('b'), list('c'), list('other', 'b')];
  const changes = listMoveChanges(lists, 'c', { kind: 'after', target: lists[0], parentId: null });
  expect(changes.map((row) => row.expectedRevision)).toEqual(['r-a', 'r-c', 'r-b']);
  const updated = lists.map((item) => ({
    ...item,
    ...changes.find((change) => change.entity.id === item.id)?.entity,
  }));
  expect(toDooListRows(updated).map((row) => row.list.id)).toEqual([
    'a',
    'child',
    'c',
    'b',
    'other',
  ]);
  const move: ListPlacement = { kind: 'before', target: updated[0], parentId: null };
  const next = listMoveChanges(updated, 'c', move);
  expect(next.map((row) => row.entity.id)).toEqual(['c']);
  expect(next[0].entity.orderKey.localeCompare(updated[0].orderKey)).toBeLessThan(0);
  expect(listMoveChanges(updated, 'c', { ...move, kind: 'after' })).toEqual([]);
});
test('each row has a parent-level insertion zone and a middle child zone', () => {
  const lists = [list('parent'), list('child', 'parent'), list('other')];
  const [, child] = toDooListRows(lists);
  expect(listDrop(lists[2], child, 0.1, 1)).toMatchObject({ kind: 'before', parentId: 'parent' });
  expect(listDrop(lists[2], child, 0.5, 1)).toMatchObject({ kind: 'inside', parentId: 'child' });
  expect(listDrop(lists[2], child, 0.9, 1)).toMatchObject({ kind: 'after', parentId: 'parent' });
  expect(listDrop(lists[0], child, 0.5, 1)).toMatchObject({ kind: 'blocked' });
  expect(listDrop(lists[1], child, 0.5, 1)).toBeUndefined();
  expect(listDrop(lists[1], null, 0.5, 1)).toMatchObject({ kind: 'inside', parentId: null });
});
test('the whole branch must fit including archived descendants, and a stale destination is ignored', () => {
  const chain = Array.from({ length: 7 }, (_, i) =>
    list('level' + i, i === 0 ? null : 'level' + (i - 1)),
  );
  const lists = [...chain, list('moving'), { ...list('archived', 'moving'), archivedAt: now }];
  const move: ListPlacement = { kind: 'inside', target: chain[6], parentId: chain[6].id };
  expect(listMoveChanges(lists, 'moving', move)).toEqual([]);
  expect(
    listMoveChanges(lists, 'moving', { ...move, target: chain[5], parentId: chain[5].id }),
  ).toHaveLength(1);
  expect(
    listMoveChanges(lists, 'moving', {
      ...move,
      target: { ...chain[5], revision: 'changed' },
      parentId: chain[5].id,
    }),
  ).toEqual([]);
});
