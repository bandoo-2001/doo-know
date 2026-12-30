import { sha256 } from '@noble/hashes/sha2.js';
import { calendarLinks, projectTaskIds } from './project-agenda';
import type { TreeEntry } from '../../../shared/contracts';
import type { GraphKnowledgeResponse } from '../../../shared/graph-semantic-contracts';
import type { KnowledgeReview } from '../../../shared/ai-contracts';
import type { Studio } from '../../../shared/studio';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';

export type KnowledgeEdge = Studio['edges'][number];
export type Point = {
  id: string;
  title: string;
  kind: '笔记' | '图形' | '文档' | '附件' | '项目' | '任务' | '日程';
  path?: string;
  date?: string;
};
export type Link = Pick<KnowledgeEdge, 'id' | 'from' | 'to' | 'relation'> & {
  line?: number;
  kind: '自定义' | '原文' | '项目' | '任务' | '时间块';
};
export type TopicEvidence = { key: string; line: number; source: '标题' | '正文' | '概念' };
export type Suggestion = {
  from: string;
  to: string;
  weight: number;
  reason: string;
  semantic: boolean;
  line?: number;
  targetLine?: number;
};

export function snapshotEdges(edges: KnowledgeEdge[], date: string): KnowledgeEdge[] {
  return edges.filter((e) =>
    date
      ? e.at.slice(0, 10) <= date && (!e.removedAt || e.removedAt.slice(0, 10) > date)
      : !e.removedAt,
  );
}
export function timeline(edges: KnowledgeEdge[], date: string) {
  return edges
    .flatMap((edge) => [
      { edge, at: edge.at, event: '建立' },
      ...(edge.removedAt ? [{ edge, at: edge.removedAt, event: '移除' }] : []),
    ])
    .filter((e) => !date || e.at.slice(0, 10) <= date)
    .sort((a, b) => b.at.localeCompare(a.at));
}
export function collectMapNodes(
  entries: TreeEntry[],
  projects: Studio['projects'],
  todo?: ToDooSnapshot,
) {
  const nodes = new Map<string, Point>();
  const add = (point: Point) => nodes.set(point.id, point);
  for (const entry of entries) {
    if (entry.type === 'folder') continue;
    if (entry.type === 'note' && entry.id) {
      add({
        id: 'note:' + entry.id,
        kind: entry.documentType && entry.documentType !== 'markdown' ? '图形' : '笔记',
        title: entry.name.replace(/\.md$/i, ''),
        path: entry.path,
      });
    } else if (entry.type === 'office' && entry.id) {
      add({ id: 'file:' + entry.id, title: entry.name, path: entry.path, kind: '文档' });
    } else if (entry.type === 'file') {
      // Raw files do not have an allocated note id. Use the full path as the identity.
      const key =
        entry.path.length < 145
          ? entry.path
          : Array.from(sha256(new TextEncoder().encode(entry.path)), (n) =>
              n.toString(16).padStart(2, '0'),
            ).join('');
      add({ id: 'asset:' + key, title: entry.name, path: entry.path, kind: '附件' });
    }
  }
  for (const p of projects) add({ id: 'project:' + p.id, title: p.name, kind: '项目' });
  for (const task of todo?.tasks || [])
    add({ id: 'task:' + task.id, title: task.title, kind: '任务' });
  for (const item of calendarLinks(todo))
    add({
      id: item.key,
      title: item.title + ' · ' + item.date + ' ' + item.time,
      kind: '日程',
      date: item.date,
    });
  return nodes;
}
export function derivedLinks(
  nodes: Map<string, Point>,
  projects: Studio['projects'],
  todo?: ToDooSnapshot,
  graph?: GraphKnowledgeResponse,
) {
  const links = new Map<string, Link>();
  function link(from: string, to: string, kind: Link['kind'], relation: string, line?: number) {
    if (!nodes.has(from) || !nodes.has(to) || from === to) return;
    const id = [kind, from, to, relation].join('\0');
    links.set(id, { from, to, kind, relation, line, id });
  }
  const byPath = new Map([...nodes.values()].filter((n) => n.path).map((n) => [n.path, n.id]));
  for (const project of projects) {
    const from = 'project:' + project.id;
    for (const id of project.notes) link(from, 'note:' + id, '项目', '资料');
    for (const id of projectTaskIds(project, todo?.tasks)) link(from, 'task:' + id, '项目', '任务');
    for (const id of project.calendar || []) link(from, id, '项目', '日程');
    for (const file of project.files) link(from, byPath.get(file) || '', '项目', '文件');
  }
  const tasks = new Map((todo?.occurrences || []).map((o) => [o.id, 'task:' + o.taskId]));
  for (const task of todo?.tasks || []) {
    const from = 'task:' + task.id;
    if (task.source?.noteId) link(from, 'note:' + task.source.noteId, '任务', '摘自');
    for (const ref of task.noteRefs || []) link(from, 'note:' + ref.noteId, '任务', '关联资料');
    for (const dep of task.dependencies || []) link(from, 'task:' + dep.taskId, '任务', '依赖');
    if (task.parentTaskId) link('task:' + task.parentTaskId, from, '任务', '子任务');
  }
  for (const b of todo?.timeBlocks || [])
    if (b.occurrenceId) link(tasks.get(b.occurrenceId) || '', 'block:' + b.id, '时间块', '排期');
  for (const e of graph?.edges || [])
    if (e.kind === 'reference')
      link(
        'note:' + e.source,
        'note:' + e.target,
        '原文',
        '引用',
        e.evidence.find((s) => s.noteId === e.source)?.startLine,
      );
  return [...links.values()];
}
export function neighbourhood(edges: Link[], start: string, depth: number) {
  const levels = new Map<string, number>();
  if (!start) return { links: edges, levels };
  levels.set(start, 0);
  const links = new Map<string, Link>();
  for (let n = 0; n < depth; n++) {
    let advanced = false;
    for (const link of edges) {
      if (levels.get(link.from) !== n && levels.get(link.to) !== n) continue;
      links.set(link.id, link);
      for (const node of [link.from, link.to])
        if (!levels.has(node)) {
          levels.set(node, n + 1);
          advanced = true;
        }
    }
    if (!advanced) break;
  }
  return { links: [...links.values()], levels };
}
export function chartLayout(
  start: string,
  points: Map<string, Point>,
  edges: Link[],
  depth: number,
) {
  const { links, levels } = neighbourhood(edges, start, depth);
  const columns = Array.from({ length: depth + 1 }, () => [] as string[]);
  for (const [id, level] of levels) if (points.has(id)) columns[level].push(id);
  const size = Math.min(9, Math.max(...columns.map((c) => c.length), 1));
  const height = size * 68 + 26;
  const nodes = columns.flatMap((items, col) =>
    items.slice(0, 9).map((id, i) => ({
      ...points.get(id)!,
      x: col * 230 + 5,
      y: 24 + ((height - 24) / Math.min(items.length, 9)) * (i + 0.5) - 24,
      level: col,
    })),
  );
  const positions = new Map(nodes.map((n) => [n.id, n]));
  const lines = links
    .flatMap((edge) => {
      const source = positions.get(edge.from),
        target = positions.get(edge.to);
      if (!source || !target) return [];
      const left = source.x < target.x;
      const same = source.x === target.x;
      const x1 = source.x + (left || same ? 162 : 0),
        x2 = target.x + (left ? 0 : 162);
      const y1 = source.y + 24,
        y2 = target.y + 24;
      const m = same ? x1 + 40 : (x1 + x2) / 2;
      return [
        {
          ...edge,
          d: 'M ' + x1 + ' ' + y1 + ' C ' + m + ' ' + y1 + ' ' + m + ' ' + y2 + ' ' + x2 + ' ' + y2,
        },
      ];
    })
    .slice(0, 100);
  return {
    nodes,
    lines,
    height,
    width: (Math.max(...nodes.map((n) => n.level), 0) + 1) * 230,
    limited: nodes.length < levels.size || links.length > 100,
  };
}

const skip = new Set([
  '任务',
  '笔记',
  '资料',
  '项目',
  '文件',
  '模板',
  '文档',
  '工作',
  '记录',
  '未命名',
  '计划',
  '最终',
  '版本',
  '日期',
  '内容',
  '说明',
  '副本',
  '报告',
  '总结',
  '的',
  '和',
  '年度',
  '整理',
  'todo',
  'markdown',
  'docx',
  'xlsx',
  'pdf',
  'pptx',
  'png',
]);
const segment =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
export function keywords(title: string) {
  const clean = title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.[a-z\d]{1,7}$/, '')
    .replace(/[_-]/g, ' ')
    .trim();
  const tokens = segment
    ? [...segment.segment(clean)].filter((t) => t.isWordLike).map((t) => t.segment)
    : clean.split(/[^\p{L}\p{N}]+/u);
  return [
    ...new Set(
      tokens.filter((t) => t.length >= 2 && t.length <= 32 && !/^\d+$/.test(t) && !skip.has(t)),
    ),
  ].slice(0, 16);
}
export function topics(
  nodes: Map<string, Point>,
  graph?: GraphKnowledgeResponse,
  review?: KnowledgeReview,
) {
  const terms = new Map<string, Map<string, TopicEvidence>>(),
    groups = new Map<string, Set<string>>();
  function add(id: string, key: string, line: number, source: TopicEvidence['source']) {
    if (!nodes.has(id) || skip.has(key) || key.length > 64 || !key) return;
    if (!terms.has(id)) terms.set(id, new Map());
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key)!.add(id);
    terms.get(id)!.set(key, { key, line, source });
  }
  for (const { id, title } of nodes.values())
    for (const key of keywords(title)) add(id, key, 1, '标题');
  const entities = new Map((graph?.nodes || []).map((n) => [n.id, n]));
  for (const edge of graph?.edges || []) {
    if (edge.kind !== 'mentions') continue;
    const entity = entities.get(edge.target);
    if (entity)
      add(
        'note:' + edge.source,
        entity.title.toLowerCase(),
        edge.evidence.find((v) => v.noteId === edge.source)?.startLine || 1,
        '概念',
      );
  }
  for (const doc of review?.docs || [])
    for (const term of doc.topics.slice(0, 30)) add('note:' + doc.id, term.key, term.line, '正文');
  const clusters = [...groups]
    .filter(([, members]) => members.size >= 2 && members.size <= Math.max(5, nodes.size * 0.65))
    .map(([key, members]) => ({
      key,
      ids: [...members],
      sources: new Set([...members].map((id) => terms.get(id)!.get(key)!.source)),
    }))
    .sort(
      (a, b) =>
        Number(b.sources.has('正文') || b.sources.has('概念')) -
          Number(a.sources.has('正文') || a.sources.has('概念')) ||
        b.ids.length - a.ids.length ||
        a.key.localeCompare(b.key, 'zh'),
    );
  return { clusters, terms, groups, duplicates: review?.duplicates || [] };
}
export function recommendations(
  corpus: ReturnType<typeof topics>,
  nodes: Map<string, Point>,
  edges: Link[],
  start: string,
  graph?: GraphKnowledgeResponse,
) {
  const known = new Set(edges.flatMap((e) => [e.from + '\0' + e.to, e.to + '\0' + e.from]));
  const duplicate = new Set<string>(),
    output: Suggestion[] = [];
  function add(item: Suggestion) {
    const pair = [item.from, item.to].sort().join('\0');
    if (duplicate.has(pair) || !nodes.has(item.from) || !nodes.has(item.to)) return;
    duplicate.add(pair);
    output.push(item);
  }
  for (const pair of corpus.duplicates) {
    const a = 'note:' + pair.left,
      b = 'note:' + pair.right;
    if (start && start !== a && start !== b) continue;
    add({
      from: start === b ? b : a,
      to: start === b ? a : b,
      weight: 1,
      reason: '正文完全相同',
      semantic: true,
      line: 1,
      targetLine: 1,
    });
  }
  for (const e of graph?.edges || []) {
    if (e.kind !== 'similarity' || !e.similarity) continue;
    const a = 'note:' + e.source,
      b = 'note:' + e.target;
    if (start && start !== a && start !== b) continue;
    const [from, to] = start === b ? [b, a] : [a, b];
    add({
      from,
      to,
      semantic: true,
      weight: e.similarity.score,
      reason: '本地向量相似度 ' + Math.round(e.similarity.score * 100) + '%',
      line: e.evidence.find((s) => 'note:' + s.noteId === from)?.startLine,
      targetLine: e.evidence.find((s) => 'note:' + s.noteId === to)?.startLine,
    });
  }
  // Bound the pair search. Explicitly focusing a node always considers its own closest tokens.
  const starts = start ? [start] : [...corpus.terms.keys()].slice(0, 800);
  for (const id of starts) {
    const words = corpus.terms.get(id);
    if (!words) continue;
    const options = new Map<string, string[]>();
    for (const word of words.keys()) {
      const group = corpus.groups.get(word)!;
      if (group.size > Math.max(10, nodes.size * 0.5)) continue;
      let considered = 0;
      for (const other of group) {
        if (++considered > 100) break;
        if (
          other === id ||
          (known.has(id + '\0' + other) &&
            !(nodes.get(id)?.kind === '笔记' && nodes.get(other)?.kind === '笔记'))
        )
          continue;
        if (!options.has(other)) options.set(other, []);
        options.get(other)!.push(word);
      }
    }
    for (const [to, shared] of options) {
      const right = corpus.terms.get(to)!;
      const weight = shared.length / Math.sqrt(words.size * right.size);
      if (weight < 0.12 && shared.length < 2) continue;
      const ranked = shared
        .slice()
        .sort((a, b) => corpus.groups.get(a)!.size - corpus.groups.get(b)!.size);
      add({
        from: id,
        to,
        weight,
        reason: '共同词项 · ' + ranked.slice(0, 4).join('、'),
        semantic: false,
        line: words.get(ranked[0])!.line,
        targetLine: right.get(ranked[0])!.line,
      });
    }
    if (output.length > 5000) break;
  }
  return output
    .sort((a, b) => Number(b.semantic) - Number(a.semantic) || b.weight - a.weight)
    .slice(0, 60);
}

export function readingChains(edges: KnowledgeEdge[]) {
  const next = new Map<string, string[]>(),
    prev = new Set<string>();
  for (const e of edges)
    if (e.relation === '下一篇') {
      if (!next.has(e.from)) next.set(e.from, []);
      next.get(e.from)!.push(e.to);
      prev.add(e.to);
    }
  const result: string[][] = [];
  const used = new Set<string>();
  for (const id of [...next.keys()].sort((a, b) => Number(prev.has(a)) - Number(prev.has(b)))) {
    if (used.has(id)) continue;
    const chain = [id];
    used.add(id);
    for (let cursor = 0; cursor < chain.length; cursor++) {
      for (const child of next.get(chain[cursor]) || []) {
        if (used.has(child)) continue;
        used.add(child);
        chain.push(child);
      }
    }
    if (chain.length > 1) result.push(chain);
  }
  return result;
}
export function routeIssue(edges: KnowledgeEdge[], from: string, to: string) {
  const routes = edges.filter((e) => !e.removedAt && e.relation === '下一篇');
  if (routes.some((e) => e.from === from || e.to === to))
    return '该位置已安排其他篇目，请先调整路线。';
  const after = new Map(routes.map((e) => [e.from, e.to]));
  const seen = new Set<string>();
  let id: string | undefined = to;
  while (id) {
    if (id === from || seen.has(id)) return '阅读路线不能形成循环。';
    seen.add(id);
    id = after.get(id);
  }
  return '';
}
export function mergePreview(left: string, right: string) {
  const source = left.replace(/\r\n/g, '\n');
  const stripMeta = (s: string) => s.replace(/^\uFEFF?---\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*\n/, '');
  const body = stripMeta(right.replace(/\r\n/g, '\n'));
  // Preserve a complete fenced block when a repeated paragraph contains sample text.
  const blocks = (text: string) => {
    const out: string[] = [];
    let fence = '',
      lines: string[] = [];
    for (const line of text.split('\n')) {
      const delimiter = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (delimiter) {
        if (!fence) fence = delimiter[1];
        else if (delimiter[1].startsWith(fence)) fence = '';
      }
      if (!line.trim() && !fence) {
        if (lines.length) out.push(lines.join('\n'));
        lines = [];
      } else lines.push(line);
    }
    if (lines.length) out.push(lines.join('\n'));
    return out;
  };
  const used = new Set(blocks(stripMeta(source)).map((b) => b.trim()));
  const unique = blocks(body).filter((b) => !used.has(b.trim()));
  return {
    markdown: unique.length ? source.trimEnd() + '\n\n' + unique.join('\n\n') + '\n' : source,
    added: unique.length,
  };
}

// Disjoint, explainable groups. Rare shared terms and local similarities take priority
// over weak project membership, which on its own does not prove a shared subject.
export function communities(
  corpus: ReturnType<typeof topics>,
  nodes: Map<string, Point>,
  graph?: GraphKnowledgeResponse,
) {
  const parents = new Map<string, string>(),
    size = new Map<string, number>(),
    proof = new Map<string, string>();
  const root = (id: string): string => {
    const next = parents.get(id);
    if (!next || next === id) return id;
    const target = root(next);
    parents.set(id, target);
    return target;
  };
  const edges = new Map<string, { a: string; b: string; score: number; proof: string }>();
  function connect(a: string, b: string, score: number, proof: string) {
    if (a === b || !nodes.has(a) || !nodes.has(b)) return;
    const key = a < b ? a + '\0' + b : b + '\0' + a;
    const old = edges.get(key);
    if (old) {
      old.score += score;
      return;
    }
    if (edges.size < 40000) edges.set(key, { a, b, score, proof });
  }
  for (const pair of corpus.duplicates)
    connect('note:' + pair.left, 'note:' + pair.right, 1.5, '正文完全相同');
  for (const edge of graph?.edges || [])
    if (edge.kind === 'similarity' && edge.similarity && edge.similarity.score >= 0.75)
      connect(
        'note:' + edge.source,
        'note:' + edge.target,
        edge.similarity.score,
        '本地向量相似度 ' + Math.round(edge.similarity.score * 100) + '%',
      );
  for (const group of corpus.clusters) {
    if (group.ids.length > 24) continue;
    if (edges.size >= 40000) break;
    for (const [index, a] of group.ids.entries())
      for (let i = index + 1; i < group.ids.length; i++) {
        const b = group.ids[i];
        const denominator = Math.sqrt(
          (corpus.terms.get(a)?.size || 1) * (corpus.terms.get(b)?.size || 1),
        );
        const weight = 1 / (denominator * (1 + Math.log2(group.ids.length / 2)));
        connect(a, b, weight, group.key);
      }
  }
  for (const link of [...edges.values()].sort(
    (a, b) => b.score - a.score || a.a.localeCompare(b.a),
  )) {
    if (link.score < 0.13) break;
    const a = root(link.a),
      b = root(link.b);
    const combined = (size.get(a) || 1) + (size.get(b) || 1);
    if (a === b || combined > 32) continue;
    parents.set(b, a);
    size.set(a, combined);
    if (!proof.has(link.a)) proof.set(link.a, link.proof);
    if (!proof.has(link.b)) proof.set(link.b, link.proof);
  }
  const result = new Map<string, string[]>();
  for (const id of proof.keys()) {
    const key = root(id);
    if (!result.has(key)) result.set(key, []);
    result.get(key)!.push(id);
  }
  return [...result]
    .map(([id, ids]) => {
      const frequency = new Map<string, number>();
      for (const item of ids)
        for (const word of corpus.terms.get(item)?.keys() || [])
          frequency.set(word, (frequency.get(word) || 0) + 1);
      const words = [...frequency]
        .filter(([, count]) => count >= 2)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'))
        .slice(0, 3)
        .map(([term]) => term);
      return {
        id,
        label: words.join(' · ') || nodes.get(id)?.title || '相关资料',
        members: ids.map((item) => {
          const key = proof.get(item)!;
          const origin = corpus.terms.get(item)?.get(key);
          return { id: item, proof: key, source: origin?.source, line: origin?.line };
        }),
      };
    })
    .sort((a, b) => b.members.length - a.members.length);
}
