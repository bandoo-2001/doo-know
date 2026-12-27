import { expect, it } from 'vitest';
import {
  centeredPan,
  graphCore,
  graphNeighbourhood,
  neighbourPosition,
} from '../apps/web/components/graph/GraphViewport';
import type { GraphKnowledgeNode, GraphKnowledgeEdge } from '../shared/graph-semantic-contracts';

function sample() {
  const nodes: GraphKnowledgeNode[] = Array.from({ length: 12 }, (_, i) => ({
    id: String(i),
    title: '节点 ' + i,
    kind: i ? 'concept' : 'note',
    relativePath: '',
    directory: '',
    incoming: 0,
    outgoing: 0,
    sourceCount: 1,
    evidence: [],
  }));
  const edges: GraphKnowledgeEdge[] = Array.from({ length: 10 }, (_, i) => ({
    id: 'e' + i,
    source: i === 9 ? '1' : '0',
    target: String(i + 1),
    label: '引用',
    kind: 'reference',
    status: 'accepted',
    confidence: 1,
    evidence: [],
  }));
  return { nodes, edges };
}
it('limits a phone canvas to direct neighbours while leaving the full list and export untouched', () => {
  const result = sample();
  const before = structuredClone(result);
  const shown = graphNeighbourhood(result)!;
  expect(shown.root.id).toBe('0');
  expect(shown.total).toBe(9);
  expect(shown.nodes).toHaveLength(7);
  expect(shown.edges.every((e) => e.source === '0')).toBe(true);
  expect(shown.nodes.some((n) => n.id === '10')).toBe(false);
  expect(result).toEqual(before);
});
it('prioritises an explicitly selected edge and keeps isolated and incoming nodes reachable', () => {
  const result = sample();
  expect(graphNeighbourhood(result, 'e8')?.edges.some((e) => e.id === 'e8')).toBe(true);
  expect(graphNeighbourhood(result, '1')?.nodes.map((n) => n.id)).toEqual(['1', '0', '10']);
  expect(graphNeighbourhood(result, '11')?.nodes.map((n) => n.id)).toEqual(['11']);
  expect(graphNeighbourhood({ ...result, edges: [] })).toBeUndefined();
});
it('keeps the same model point under the viewport centre through rotations at any zoom', () => {
  const from = { width: 1326, height: 535 },
    to = { width: 294, height: 286 },
    pan = { x: 21.5, y: -15 };
  const adjusted = centeredPan(pan, from, to);
  for (const scale of [0.25, 1, 1.5, 4]) {
    expect((from.width / 2 - pan.x) / scale).toBeCloseTo((to.width / 2 - adjusted.x) / scale);
    expect((from.height / 2 - pan.y) / scale).toBeCloseTo((to.height / 2 - adjusted.y) / scale);
  }
  expect(centeredPan(adjusted, to, from)).toEqual(pan);
});
it('leaves room between the origin and each labelled first-level point', () => {
  for (let count = 2; count <= 7; count++) {
    const points = Array.from({ length: count }, (_, i) => neighbourPosition(i, count));
    expect(points[0]).toEqual({ x: 0, y: 0 });
    points.forEach((a, i) =>
      points.slice(i + 1).forEach((b) => {
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(90);
      }),
    );
  }
});

it('核心关系只显示相连的节点，孤立项可从完整列表重新定位', () => {
  const result = sample();
  const before = structuredClone(result);
  const core = graphCore(result, 5);
  expect(core.nodes.length).toBeLessThanOrEqual(5);
  expect(core.isolated.map((n) => n.id)).toEqual(['11']);
  expect(
    core.nodes.every((n) => core.edges.some((e) => e.source === n.id || e.target === n.id)),
  ).toBe(true);
  expect(
    core.edges.every(
      (e) => core.nodes.some((n) => n.id === e.source) && core.nodes.some((n) => n.id === e.target),
    ),
  ).toBe(true);
  expect(result).toEqual(before);
});
