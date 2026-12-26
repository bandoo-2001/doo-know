import { expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import type { TreeEntry } from '../../shared/contracts';
import { collectionWindow } from '../../apps/web/collection-window';
import { newestEntries } from '../../apps/web/notebook-home';
import { filenameResults } from '../../apps/web/search-results';
import { rankedNames } from '../../apps/web/smart-filename';
import {
  chartLayout,
  neighbourhood,
  type Link,
  type Point,
} from '../../apps/web/studio/knowledge-map';
it('bounds the visible rows and relation graph for 10,000 synthetic documents', async () => {
  const entries: TreeEntry[] = Array.from({ length: 10000 }, (_, n) => ({
    id: 'n' + n,
    type: 'note',
    name: '年度项目进度' + n + '.md',
    path: '月报/' + n + '/年度项目进度' + n + '.md',
    updatedAt: new Date(1700000000000 + n * 1000).toISOString(),
  }));
  const start = performance.now();
  expect(newestEntries(entries, 8).map((e) => e.id)).toEqual(
    Array.from({ length: 8 }, (_, i) => 'n' + (9999 - i)),
  );
  const first = collectionWindow({ count: entries.length, width: 1280, height: 780, scrollTop: 0 });
  const last = collectionWindow({
    count: entries.length,
    width: 1280,
    height: 780,
    scrollTop: first.totalHeight - 780,
  });
  expect(first.end).toBeLessThan(100);
  expect(last.end).toBe(10000);
  expect(last.start).toBeGreaterThan(9900);
  const list = performance.now();
  expect(filenameResults(entries, '年度项目进度9999')[0]?.id).toBe('n9999');
  const literal = performance.now();
  expect(await rankedNames(entries, 'missingword', 12, () => false)).toHaveLength(0);
  expect((await rankedNames(entries, 'ndxmjd', 12, () => false)).length).toBe(12);
  let iterations = 0;
  expect(await rankedNames(entries, 'missingword', 12, () => ++iterations > 2)).toHaveLength(0);
  expect(iterations).toBe(3);
  const smart = performance.now();
  const points = new Map<string, Point>(
    entries.map((e) => [e.id!, { id: e.id!, title: e.name, kind: '笔记' }]),
  );
  const links: Link[] = entries
    .slice(1)
    .map((e) => ({ id: e.id!, from: 'n0', to: e.id!, kind: '原文', relation: '引用' }));
  expect(neighbourhood(links, 'n0', 1).levels.size).toBe(10000);
  const view = chartLayout('n0', points, links, 3);
  expect(view.limited).toBe(true);
  expect(view.nodes.length).toBeLessThanOrEqual(36);
  expect(view.lines.length).toBeLessThanOrEqual(100);
  const graph = performance.now();
  console.info('personal workspace sample (ms)', {
    list: Math.round(list - start),
    literal: Math.round(literal - list),
    smart: Math.round(smart - literal),
    graph: Math.round(graph - smart),
  });
});
