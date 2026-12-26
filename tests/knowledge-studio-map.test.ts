import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  chartLayout,
  communities,
  collectMapNodes,
  derivedLinks,
  mergePreview,
  neighbourhood,
  readingChains,
  recommendations,
  routeIssue,
  snapshotEdges,
  timeline,
  topics,
  type KnowledgeEdge,
  type Link,
  type Point,
} from '../apps/web/studio/knowledge-map';
import { extractReview, conflictingFacts } from '../apps/server/ai/knowledge-review';
import { projectPeriod } from '../shared/ai-contracts';
import type { ToDooSnapshot } from '../shared/to-doo-contracts';
import type { GraphKnowledgeResponse } from '../shared/graph-semantic-contracts';
import type { TreeEntry } from '../shared/contracts';
import { studioSchema, emptyStudio } from '../shared/studio';

describe('工作台关系、阅读和项目检查', () => {
  const edge = (
    from: string,
    to: string,
    at = '2026-01-03T08:00:00.000Z',
    relation = '下一篇',
  ): KnowledgeEdge => ({ from, to, at, id: randomUUID(), relation });
  const point = (id: string, title: string): Point => ({ id, title, kind: '笔记' });
  it('retains creation and retirement dates, and rejects branching and cycling reading routes', () => {
    const original = { ...edge('a', 'b'), removedAt: '2026-01-05T04:00:00.000Z' };
    const list = [edge('c', 'd'), original, edge('a', 'c', '2026-01-05T04:00:00.000Z')];
    expect(snapshotEdges(list, '2026-01-01')).toEqual([]);
    expect(snapshotEdges(list, '2026-01-04')).toContain(original);
    expect(snapshotEdges(list, '2026-01-05')).not.toContain(original);
    expect(readingChains(snapshotEdges(list, ''))).toEqual([['a', 'c', 'd']]);
    expect(routeIssue(list, 'd', 'a')).toContain('循环');
    expect(routeIssue(list, 'a', 'e')).toContain('其他篇目');
    expect(routeIssue(list, 'd', 'b')).toBe('');
    expect(timeline(list, '')).toHaveLength(4);
    expect(studioSchema.safeParse({ ...emptyStudio(), edges: list }).success).toBe(true);
  });
  it('computes shortest undirected distance while retaining original edge direction and bounding the rendered graph', () => {
    const data = [edge('b', 'a'), edge('b', 'c'), edge('d', 'c'), edge('a', 'x')];
    const links: Link[] = data.map((item) => ({ ...item, kind: '自定义' }));
    const result = neighbourhood(links, 'a', 2);
    expect(result.levels.get('c')).toBe(2);
    expect(result.levels.has('d')).toBe(false);
    expect(result.links[0]).toMatchObject({ from: 'b', to: 'a' });
    const nodes = new Map(['a', 'b', 'c', 'd', 'x'].map((id) => [id, point(id, id)]));
    for (let i = 0; i < 25; i++) {
      nodes.set(String(i), point(String(i), String(i)));
      links.push({ ...edge('a', String(i)), kind: '自定义' });
    }
    const chart = chartLayout('a', nodes, links, 1);
    expect(chart.nodes).toHaveLength(10);
    expect(chart.limited).toBe(true);
    expect(chart.lines.every((e) => !e.d.includes('NaN'))).toBe(true);
  });
  it('projects project membership, files, task dependencies, occurrences and calendar blocks without changing the original model', () => {
    const entries: TreeEntry[] = [
      { type: 'note', id: '1', path: 'n.md', name: 'n.md' },
      { type: 'file', path: 'files/img.png', name: 'img.png' },
    ];
    const projects = [
      { id: 'p', name: '部署', tasks: ['t1'], notes: ['1'], files: ['files/img.png'], journal: [] },
    ];
    const todo = {
      tasks: [
        { id: 't1', title: '上架', dependencies: [{ taskId: 't2' }], source: { noteId: '1' } },
        { id: 't2', title: '运输' },
      ],
      occurrences: [{ id: 'o', taskId: 't1' }],
      timeBlocks: [{ id: 'b', start: { date: '2026-03-15' }, occurrenceId: 'o' }],
      calendarEvents: [{ id: 'e', title: '会议', start: { date: '2026-03-18' } }],
    } as unknown as ToDooSnapshot;
    const nodes = collectMapNodes(entries, projects, todo);
    const links = derivedLinks(nodes, projects, todo);
    expect(nodes.get('event:e')?.kind).toBe('日程');
    expect(links.map((l) => l.relation).sort()).toEqual(
      ['任务', '文件', '资料', '依赖', '摘自', '排期'].sort(),
    );
    expect(neighbourhood(links, 'project:p', 2).levels.get('block:b')).toBe(2);
  });
  it('distinguishes textual suggestions and local vector similarities, retaining source lines', () => {
    const nodes = new Map([
      ['note:a', point('note:a', '设备')],
      ['note:b', point('note:b', '检查')],
      ['note:c', point('note:c', '第三份')],
    ]);
    const docs = ['a', 'b'].map((id, i) => ({
      id,
      topics: [{ key: '安全测试', line: 2 + i, count: 3 }],
      partial: false,
    }));
    const analysis = topics(nodes, undefined, { docs, issues: [], skipped: [] });
    expect(analysis.clusters.some((c) => c.key === '安全测试')).toBe(true);
    const local = recommendations(analysis, nodes, [], 'note:a');
    expect(local).toContainEqual(
      expect.objectContaining({ semantic: false, line: 2, targetLine: 3 }),
    );
    const graph = {
      edges: [
        {
          kind: 'similarity',
          source: 'a',
          target: 'c',
          similarity: { score: 0.92 },
          evidence: [
            { noteId: 'a', startLine: 15 },
            { noteId: 'c', startLine: 18 },
          ],
        },
      ],
    } as unknown as GraphKnowledgeResponse;
    const grouped = communities(analysis, nodes, graph);
    expect(grouped).toHaveLength(1);
    expect(new Set(grouped[0].members.map((member) => member.id)).size).toBe(3);
    expect(grouped[0].members.find((m) => m.id === 'note:b')?.line).toBe(3);
    const semantic = recommendations(analysis, nodes, [], 'note:c', graph);
    expect(semantic[0]).toMatchObject({ semantic: true, weight: 0.92, line: 18, targetLine: 15 });
  });
  it('keeps source paragraphs, complete code blocks and only the first metadata block in merge previews', () => {
    const merged = mergePreview(
      '---\ntitle: left\n---\n第一段\n',
      '---\ntitle: right\n---\n第一段\n\n```text\n第一段\n\n例子\n```\n\n末段',
    );
    expect(merged.markdown).not.toContain('title: right');
    expect(merged.markdown).toContain('```text\n第一段\n\n例子\n```');
    expect(merged.added).toBe(2);
  });
  it('identifies outdated dates and contradictory fact candidates with excerpts, skipping code examples', () => {
    const now = Date.parse('2026-01-05T12:00:00Z');
    const a = extractReview(
      'a',
      '预算上限：10000\n有效期至 2025-12-31\n待补充凭据\n```\nTODO 第三项\n```',
      now - 365 * 86400000,
      90,
      now,
    );
    const b = extractReview('b', '预算上限: 9000', now, 90, now);
    expect(a.issues.map((i) => i.kind)).toEqual(['长期未更新', '已过标注日期', '待补充']);
    expect(conflictingFacts([...a.observations, ...b.observations])[0]).toMatchObject({
      line: 1,
      id: 'b',
      other: { line: 1, id: 'a' },
    });
  });
  it('uses complete calendar months and Monday weeks across year boundaries', () => {
    expect(projectPeriod({ date: '2024-02-29', period: 'month' })).toEqual({
      first: '2024-02-01',
      last: '2024-02-29',
    });
    expect(projectPeriod({ date: '2025-01-01', period: 'week' })).toEqual({
      first: '2024-12-30',
      last: '2025-01-05',
    });
    expect(projectPeriod({ date: '2025-01-01', period: 'day' })).toEqual({
      first: '2025-01-01',
      last: '2025-01-01',
    });
    expect(projectPeriod({ date: '2025-02-30', period: 'day' })).toBeUndefined();
  });
});
