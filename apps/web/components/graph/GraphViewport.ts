import type { GraphKnowledgeResponse } from '../../../../shared/graph-semantic-contracts';

type Graph = Pick<GraphKnowledgeResponse, 'nodes' | 'edges'>;
type Size = { width: number; height: number };
type Point = { x: number; y: number };

/** Reframe around the same point in model coordinates after a user pan or zoom. */
export function centeredPan(pan: Point, before: Size, after: Size): Point {
  return { x: pan.x + (after.width - before.width) / 2, y: pan.y + (after.height - before.height) / 2 };
}

/** Narrow screens start with one readable neighbourhood. List, export and
 * explicit multi-hop/path queries keep the full result returned by the model. */
export function graphNeighbourhood(result: Graph, anchor?: string) {
  const indexed = new Map(result.nodes.map(n => [n.id,n]));
  const adjacent = new Map<string,Set<string>>();
  function connect(a: string,b:string) {
    if (!adjacent.has(a)) adjacent.set(a,new Set());
    adjacent.get(a)!.add(b);
  }
  for (const e of result.edges) {
    if (e.source === e.target || !indexed.has(e.source) || !indexed.has(e.target)) continue;
    connect(e.source,e.target);
    connect(e.target,e.source);
  }
  if (!adjacent.size) return;
  const selectedEdge = result.edges.find(e => e.id===anchor);
  const ranked = result.nodes.filter(n=>adjacent.has(n.id)).sort((a,b)=>
    Number(b.kind==='note')-Number(a.kind==='note') ||
    adjacent.get(b.id)!.size-adjacent.get(a.id)!.size,
  );
  const root = indexed.get(selectedEdge?.source || anchor || '') || ranked[0];
  const neighbours = [...(adjacent.get(root.id) || [])].sort((a,b)=>
    Number(b===selectedEdge?.target)-Number(a===selectedEdge?.target) ||
    Number(indexed.get(b)?.kind==='note')-Number(indexed.get(a)?.kind==='note') ||
    adjacent.get(b)!.size-adjacent.get(a)!.size,
  );
  const nodes = [root,...neighbours.slice(0,6).map(id=>indexed.get(id)!)];
  const ids = new Set(nodes.map(n=>n.id));
  const edges = result.edges.filter(e=>(e.source===root.id || e.target===root.id) && ids.has(e.source) && ids.has(e.target));
  return {root,nodes,edges,total:neighbours.length};
}

/** Space labels on the sides, leaving the centre free for the origin. */
export function neighbourPosition(index:number, total:number) {
  if (!index || total<2) return {x:0,y:0};
  const count=total-1;
  const angle=2*Math.PI*(index-1)/count - Math.PI/2;
  return {x: Math.cos(angle)*112, y:Math.sin(angle)*(count>4?132:100)};
}
