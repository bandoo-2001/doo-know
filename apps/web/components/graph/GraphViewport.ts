import type { GraphKnowledgeResponse } from '../../../../shared/graph-semantic-contracts';

type Graph = Pick<GraphKnowledgeResponse, 'nodes' | 'edges'>;
type Size = { width: number; height: number };
type Point = { x: number; y: number };

/** Reframe around the same point in model coordinates after a user pan or zoom. */
export function centeredPan(pan: Point, before: Size, after: Size): Point {
  return {
    x: pan.x + (after.width - before.width) / 2,
    y: pan.y + (after.height - before.height) / 2,
  };
}

/** Narrow screens start with one readable neighbourhood. List, export and
 * explicit multi-hop/path queries keep the full result returned by the model. */
export function graphNeighbourhood(result: Graph, anchor?: string) {
  const indexed = new Map(result.nodes.map((n) => [n.id, n]));
  const adjacent = new Map<string, Set<string>>();
  function connect(a: string, b: string) {
    if (!adjacent.has(a)) adjacent.set(a, new Set());
    adjacent.get(a)!.add(b);
  }
  for (const e of result.edges) {
    if (e.source === e.target || !indexed.has(e.source) || !indexed.has(e.target)) continue;
    connect(e.source, e.target);
    connect(e.target, e.source);
  }
  if (!adjacent.size) return;
  const selectedEdge = result.edges.find((e) => e.id === anchor);
  const ranked = result.nodes
    .filter((n) => adjacent.has(n.id))
    .sort(
      (a, b) =>
        Number(b.kind === 'note') - Number(a.kind === 'note') ||
        adjacent.get(b.id)!.size - adjacent.get(a.id)!.size,
    );
  const root = indexed.get(selectedEdge?.source || anchor || '') || ranked[0];
  const neighbours = [...(adjacent.get(root.id) || [])].sort(
    (a, b) =>
      Number(b === selectedEdge?.target) - Number(a === selectedEdge?.target) ||
      Number(indexed.get(b)?.kind === 'note') - Number(indexed.get(a)?.kind === 'note') ||
      adjacent.get(b)!.size - adjacent.get(a)!.size,
  );
  const nodes = [root, ...neighbours.slice(0, 6).map((id) => indexed.get(id)!)];
  const ids = new Set(nodes.map((n) => n.id));
  const edges = result.edges.filter(
    (e) => (e.source === root.id || e.target === root.id) && ids.has(e.source) && ids.has(e.target),
  );
  return { root, nodes, edges, total: neighbours.length };
}

/** Space labels on the sides, leaving the centre free for the origin. */
export function neighbourPosition(index: number, total: number, landscape = false) {
  if (!index || total < 2) return { x: 0, y: 0 };
  const count = total - 1;
  // Use the horizontal space of a short canvas. A portrait-sized orbit would
  // force the renderer to shrink all labels together to a few pixels.
  if (landscape) {
    const angle = (2 * Math.PI * (index - 1)) / count + (count === 4 ? Math.PI / 4 : 0);
    return { x: Math.cos(angle) * 190, y: Math.sin(angle) * (count === 4 ? 54 : 44) };
  }
  const angle = (2 * Math.PI * (index - 1)) / count - Math.PI / 2;
  return { x: Math.cos(angle) * 112, y: Math.sin(angle) * (count > 4 ? 132 : 100) };
}

/** A compact projection of the loaded subgraph; never remove evidence from
 * list or export. Rank whole edges so every visible node still has a link. */
export function graphCore(result: Graph, limit = 24) {
  const index = new Map(result.nodes.map((node) => [node.id, node]));
  const degree = new Map<string, number>();
  const valid = result.edges.filter(
    (e) => e.source !== e.target && index.has(e.source) && index.has(e.target),
  );
  for (const edge of valid) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
  }
  const score = (e: Graph['edges'][number]) => degree.get(e.source)! + degree.get(e.target)!;
  const ids = new Set<string>();
  for (const e of [...valid].sort((a, b) => score(b) - score(a))) {
    if (ids.size + Number(!ids.has(e.source)) + Number(!ids.has(e.target)) > limit) continue;
    ids.add(e.source);
    ids.add(e.target);
    if (ids.size === limit) break;
  }
  const nodes = result.nodes
    .filter((n) => ids.has(n.id))
    .sort((a, b) => degree.get(b.id)! - degree.get(a.id)!);
  return {
    nodes,
    edges: valid.filter((e) => ids.has(e.source) && ids.has(e.target)),
    isolated: result.nodes.filter((n) => !degree.has(n.id)),
  };
}
