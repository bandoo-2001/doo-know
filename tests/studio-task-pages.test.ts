import { it, expect, vi } from 'vitest';
import type { ToDooSnapshot } from '../shared/to-doo-contracts';
import { completeTaskPages, missingTaskPages } from '../apps/web/studio/task-pages';

function collection(kind: 'task' | 'occurrence', total: number, cursor: string | null) {
  return {
    kind,
    total,
    limit: 1000,
    nextCursor: cursor,
    truncated: !!cursor,
    from: '2026-10-01',
    to: '2027-01-01',
    counts: {},
  };
}
const tasks = Array.from({ length: 1000 }, (_, id) => ({ id: String(id) }));
function first() {
  const task = collection('task', 1001, 'more'),
    occurrence = collection('occurrence', 1001, 'period');
  return {
    tasks,
    occurrences: tasks,
    datasetId: 'db',
    version: 'rev1',
    page: { ...task, kind: null },
    collectionPages: { task, occurrence },
  } as unknown as ToDooSnapshot;
}
function next(url: string) {
  const kind = new URL(url, 'http://localhost').searchParams.get('kind') as 'task' | 'occurrence';
  return {
    datasetId: 'db',
    version: 'rev1',
    tasks: [{ id: '1000' }],
    occurrences: [{ id: '1000' }],
    page: collection(kind, 1001, null),
  } as unknown as ToDooSnapshot;
}
it('补取工作台各类分页并验证记录，单一类别完成不误报全部加载', async () => {
  const initial = first();
  const progress = vi.fn();
  const partial = await completeTaskPages(initial, async (url) => next(url), {
    kinds: ['occurrence'],
  });
  expect(partial.page.truncated).toBe(true);
  expect(missingTaskPages(partial)).toEqual(['task']);
  const all = await completeTaskPages(initial, async (url) => next(url), { progress });
  expect(all.tasks).toHaveLength(1001);
  expect(all.occurrences).toHaveLength(1001);
  expect(all.page.truncated).toBe(false);
  expect(all.page.nextCursor).toBeNull();
  expect(progress).toHaveBeenLastCalledWith(2002, 2002);
  expect(initial.tasks).toHaveLength(1000);
  expect(initial.occurrences).toHaveLength(1000);
});
it('拒绝变更版本、重复记录和游标循环，不覆盖现有结果', async () => {
  const initial = first();
  for (const result of [
    { version: 'other' },
    { datasetId: 'other' },
    { tasks: tasks.slice(0, 1) },
    { page: initial.collectionPages!.task },
  ]) {
    await expect(
      completeTaskPages(initial, async (url) => ({ ...next(url), ...result }) as ToDooSnapshot),
    ).rejects.toThrow();
  }
  const request = vi.fn(async (url: string) => next(url));
  expect(await completeTaskPages(initial, request, { isCurrent: () => false })).toBe(initial);
  expect(request).not.toHaveBeenCalled();
});
