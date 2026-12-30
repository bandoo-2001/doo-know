<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { diffLines } from 'diff';
import type { Studio } from '../../../shared/studio';
import type { AiLaunch, KnowledgeReview } from '../../../shared/ai-contracts';
import type { TreeEntry, NoteDocument } from '../../../shared/contracts';
import type { GraphKnowledgeResponse } from '../../../shared/graph-semantic-contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { api } from '../api';
import { pageMemory } from './page-memory';
import { uuid, download } from './browser';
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
  type Link,
  type Suggestion,
} from './knowledge-map';
const props = defineProps<{
  initialNoteId?: string;
  discovery?: boolean;
  data: Studio;
  scope: string;
  entries: TreeEntry[];
  todo?: ToDooSnapshot;
  links?: { id: string; title: string }[];
}>();
const emit = defineEmits<{
  anchor: [id?: string];
  explore: [id?: string];
  save: [];
  open: [id: string, line?: number];
  task: [id: string];
  file: [id: string];
  calendar: [date: string];
  project: [id: string];
  ask: [input: AiLaunch];
}>();
const originKey = 'dooknow.map:' + props.scope;
const nodes = computed(() => collectMapNodes(props.entries, props.data.projects, props.todo));
const mapControls = ref(false);
const relationTarget = ref<HTMLSelectElement>();
const mapStart = ref<HTMLSelectElement>();
function beginRelation() {
  const label = props.initialNoteId && 'note:' + props.initialNoteId;
  if (!from.value && label && nodes.value.has(label)) from.value = label;
  const control = from.value ? relationTarget.value : mapStart.value;
  control?.focus();
  control?.scrollIntoView({ block: 'center' });
}
const title = (id: string) => nodes.value.get(id)?.title || '已失效';
const location = (id: string) => nodes.value.get(id)?.path || title(id);
const from = ref(''),
  to = ref(''),
  relation = ref('相关'),
  filter = ref(''),
  date = ref(''),
  depth = ref(1),
  editing = ref(''),
  notice = ref('');
const server = shallowRef<GraphKnowledgeResponse>(),
  review = shallowRef<KnowledgeReview>(),
  loading = ref(false),
  auditing = ref(false),
  days = ref(180),
  offset = ref(0),
  remoteError = ref(''),
  reviewError = ref('');
const merge = ref<
    { source: string; target: string; content: string; added: number; delta: string } | undefined
  >(),
  mergeBusy = ref(false),
  mergeError = ref('');
const drafts = pageMemory(props.scope, 'merge');
type MergeDraft = { source: string; target: string; content: string };
const restored = ref<MergeDraft>();
const original = ref<string>();
const changed = computed(() => !!merge.value && merge.value.content !== original.value);
const cached = ref(false);
function discardDraft() {
  if ((changed.value || restored.value) && !confirm('清除本标签页暂存的合并修改？原文不受影响。'))
    return;
  drafts.write();
  merge.value = undefined;
  restored.value = undefined;
}
function restoreDraft() {
  const entry = restored.value;
  if (!entry) return;
  view.value = '主题与审查';
  original.value = undefined;
  merge.value = {
    ...entry,
    added: 0,
    delta: '恢复的是本标签页草稿。原文可能已经更新，请另行核对。',
  };
  restored.value = undefined;
  cached.value = true;
  void nextTick(() => mergeBox.value?.focus());
}
const mergeBox = ref<HTMLTextAreaElement>();
function requestLeave() {
  return (
    !changed.value ||
    confirm(
      cached.value
        ? '合并修改已在本标签页暂存。离开后可从手工关系继续，确认离开？'
        : '未能暂存合并修改。请先下载草稿或复制文字，仍要放弃并离开吗？',
    )
  );
}
defineExpose({ hasUnsavedChanges: () => changed.value, requestLeave });
watch(
  () => merge.value?.content,
  (content) => {
    if (!merge.value || content === undefined) return;
    if (!changed.value) {
      drafts.write();
      cached.value = false;
      return;
    }
    const { source, target } = merge.value;
    cached.value = drafts.write(JSON.stringify({ source, target, content }));
  },
  { flush: 'sync' },
);
const relations = computed(() => snapshotEdges(props.data.edges, date.value));
const derived = computed(() =>
  date.value ? [] : derivedLinks(nodes.value, props.data.projects, props.todo, server.value),
);
const all = computed<Link[]>(() => [
  ...relations.value.map((e) => ({ ...e, kind: '自定义' as const })),
  ...derived.value,
]);
const visible = computed(() => neighbourhood(all.value, from.value, depth.value));
const provenance = computed(() => {
  const counts = new Map<string, number>();
  for (const link of visible.value.links) {
    const source = link.kind === '自定义' ? '手工' : link.kind === '原文' ? '引用' : link.kind;
    counts.set(source, (counts.get(source) || 0) + 1);
  }
  return [...counts].map(([label, count]) => label + ' ' + count).join(' · ');
});
const chart = computed(() => chartLayout(from.value, nodes.value, all.value, depth.value));
const showMap = ref(true);
const branches = computed(() => {
  const levels = new Map(chart.value.nodes.map((n) => [n.id, n.level]));
  return chart.value.nodes
    .filter((n) => n.level > 0)
    .map((n) => ({
      ...n,
      parents: chart.value.lines.flatMap((edge) => {
        const outward = edge.to === n.id;
        if (!outward && edge.from !== n.id) return [];
        const other = outward ? edge.from : edge.to;
        if ((levels.get(other) ?? Infinity) >= n.level) return [];
        const label = other === from.value ? '起点' : title(other);
        return [
          outward ? label + ' → ' + edge.relation + ' →' : '← ' + edge.relation + ' ← ' + label,
        ];
      }),
    }));
});
const history = computed(() =>
  timeline(props.data.edges, date.value).filter(
    (i) => !from.value || i.edge.from === from.value || i.edge.to === from.value,
  ),
);
const options = computed(() => {
  const term = filter.value.trim().toLowerCase();
  return [...nodes.value.values()].filter(
    (n) => !term || [n.kind, n.path, n.title].join(' ').toLowerCase().includes(term),
  );
});
const fields = computed(() => {
  const keep = new Set([from.value, to.value].filter(Boolean));
  const subset = options.value.slice(0, 120);
  for (const n of subset) keep.add(n.id);
  return [...keep].flatMap((id) => (nodes.value.has(id) ? [nodes.value.get(id)!] : []));
});
const topicsData = computed(() => topics(nodes.value, server.value, review.value));
const clusters = computed(() =>
  topicsData.value.clusters.filter((g) => !from.value || g.ids.includes(from.value)),
);
const themes = computed(() =>
  communities(topicsData.value, nodes.value, server.value).filter(
    (theme) => !from.value || theme.members.some((m) => m.id === from.value),
  ),
);
const suggested = computed(() => {
  const matches = new Set(options.value.map((e) => e.id));
  return recommendations(topicsData.value, nodes.value, all.value, from.value, server.value).filter(
    (e) => !filter.value || (matches.has(e.to) && (matches.has(e.from) || e.from === from.value)),
  );
});
const isolated = computed(() => {
  const known = new Set(all.value.flatMap((e) => [e.from, e.to]));
  return options.value.filter((n) => !known.has(n.id));
});
const scarce = computed(() =>
  clusters.value.filter(
    (c) =>
      c.ids.filter((id) => ['笔记', '文档'].includes(nodes.value.get(id)?.kind || '')).length <= 1,
  ),
);
const routeMaps = computed(() => readingChains(relations.value));
const progress = computed(
  () => new Map(props.data.reading.map((item) => [item.source, item.progress])),
);
const sourceOf = (id: string) => id.replace(/^(note|file):/, '');
const read = (id: string) => progress.value.get(sourceOf(id)) === 100;
const readable = (id: string) => ['笔记', '文档'].includes(nodes.value.get(id)?.kind || '');
const auditIds = computed(() =>
  options.value.filter((n) => n.kind === '笔记').map((n) => sourceOf(n.id)),
);
const chosen = computed(() =>
  [...new Set([from.value, ...visible.value.links.flatMap((e) => [e.from, e.to])])]
    .filter(readable)
    .map(sourceOf),
);
const view = ref<'探索' | '阅读路线' | '主题与审查' | '关系历史'>(
  props.discovery ? '主题与审查' : '探索',
);
const views = ['探索', '阅读路线', '关系历史'] as const;
watch(
  () => props.discovery,
  (value) => {
    view.value = value ? '主题与审查' : '探索';
  },
);
let closed = false;
let controller: AbortController | undefined;
async function fetchGraph(anchor = '') {
  controller?.abort();
  const current = (controller = new AbortController());
  loading.value = true;
  remoteError.value = '';
  try {
    const params = new URLSearchParams({
      view: 'knowledge',
      includeSimilarity: 'true',
      similarityThreshold: '0.75',
      limit: '600',
      depth: '2',
    });
    if (anchor.startsWith('note:')) params.set('focus', sourceOf(anchor));
    const result = await api<GraphKnowledgeResponse>(
      '/api/graph/explore?' + params.toString(),
      'GET',
      undefined,
      { signal: current.signal, timeoutMs: 30000 },
    );
    if (!current.signal.aborted) server.value = result;
  } catch (e) {
    if (!current.signal.aborted)
      remoteError.value =
        '尚未取得语义图谱，可继续查看项目、任务和手工关系。' +
        (e instanceof Error ? e.message : '');
  } finally {
    if (!current.signal.aborted) loading.value = false;
  }
}
onMounted(() => {
  const value = drafts.read();
  if (value) {
    try {
      const saved = JSON.parse(value);
      if (
        typeof saved.source === 'string' &&
        typeof saved.target === 'string' &&
        typeof saved.content === 'string'
      )
        restored.value = { source: saved.source, target: saved.target, content: saved.content };
    } catch {
      /* Ignore invalid tab state. */
    }
  }
  if (props.initialNoteId) {
    const input = 'note:' + props.initialNoteId;
    if (nodes.value.has(input)) from.value = input;
    else notice.value = '所选笔记已不可用，请重新选择关系起点。';
  } else {
    try {
      const saved = localStorage.getItem(originKey);
      if (saved && nodes.value.has(saved)) from.value = saved;
    } catch {}
  }
  void fetchGraph(from.value);
});
onBeforeUnmount(() => {
  closed = true;
  controller?.abort();
});
watch(filter, () => {
  offset.value = 0;
});
watch(view, () => {
  editing.value = '';
  notice.value = '';
});
watch(from, (id) => {
  const anchor = id.startsWith('note:') ? sourceOf(id) : undefined;
  if (anchor !== props.initialNoteId) emit('anchor', anchor);
  try {
    localStorage.setItem(originKey, id);
  } catch {}
});
watch(date, () => {
  editing.value = '';
  to.value = '';
  notice.value = '';
});
function focus(id: string) {
  if (!nodes.value.has(id)) return;
  editing.value = '';
  from.value = id;
  if (props.discovery) emit('explore', id.startsWith('note:') ? sourceOf(id) : undefined);
  else view.value = '探索';
}
function visit(id: string, line?: number) {
  const node = nodes.value.get(id);
  if (!node) return;
  if (id.startsWith('note:')) emit('open', sourceOf(id), line);
  else if (id.startsWith('task:')) emit('task', id.slice(5));
  else if (id.startsWith('file:')) emit('file', sourceOf(id));
  else if (node.kind === '日程' && node.date) emit('calendar', node.date);
  else if (node.kind === '项目') emit('project', id.slice(8));
  else if (node.kind === '附件' && node.path) {
    const a = document.createElement('a');
    a.download = node.title;
    a.href = '/api/library-files/download?' + new URLSearchParams({ path: node.path });
    a.click();
  } else focus(id);
}
function startEdit(edge: Link) {
  editing.value = edge.id;
  from.value = edge.from;
  to.value = edge.to;
  relation.value = edge.relation;
  notice.value = '修改后可在关系历史查看旧关系。';
}
function connect(a: string, b: string, name: string, editId = '') {
  const label = name.trim();
  if (!label || a === b || !nodes.value.has(a) || !nodes.value.has(b) || date.value) return false;
  if (props.data.edges.length >= 5000) {
    notice.value = '已达到关系记录上限';
    return false;
  }
  const prior = props.data.edges.find((e) => e.id === editId && !e.removedAt);
  const others = props.data.edges.filter((e) => !e.removedAt && e.id !== editId);
  if (others.some((e) => e.from === a && e.to === b && e.relation === label)) {
    notice.value = '这条关系已存在';
    return false;
  }
  if (label === '下一篇') {
    const issue = routeIssue(others, a, b);
    if (issue || !readable(a) || !readable(b)) {
      notice.value = issue || '请选择两篇普通笔记或办公文档';
      return false;
    }
  }
  const when = new Date().toISOString();
  if (prior) prior.removedAt = when;
  props.data.edges.push({ id: uuid(), from: a, to: b, relation: label, at: when });
  editing.value = '';
  notice.value = '已添加「' + label + '」';
  emit('save');
  return true;
}
function saveEdge() {
  if (view.value === '阅读路线') {
    if (connect(from.value, to.value, '下一篇')) {
      from.value = to.value;
      to.value = '';
    }
  } else if (connect(from.value, to.value, relation.value, editing.value)) to.value = '';
}
function reverse() {
  const previous = from.value;
  from.value = to.value;
  to.value = previous;
}
function exportDraft() {
  if (!merge.value) return;
  download(new Blob([merge.value.content], { type: 'text/markdown' }), '资料合并.md');
  original.value = merge.value.content;
  drafts.write();
  cached.value = false;
}
function remove(id: string) {
  const edge = props.data.edges.find((e) => e.id === id && !e.removedAt);
  if (edge && confirm('移除这条关系？仍可在历史中回看。')) {
    edge.removedAt = new Date().toISOString();
    editing.value = '';
    emit('save');
  }
}
function mark(id: string) {
  const source = sourceOf(id),
    entry = props.data.reading.find((item) => item.source === source);
  if (!entry && props.data.reading.length >= 2000) {
    notice.value = '阅读列表已满';
    return;
  }
  if (entry) entry.progress = entry.progress === 100 ? 0 : 100;
  else
    props.data.reading.unshift({
      id: uuid(),
      name: title(id).slice(0, 120),
      source,
      progress: 100,
      quotes: [],
    });
  emit('save');
}
function resume(chain: string[]) {
  const unread = chain.find((id) => !read(id) && readable(id));
  if (unread) visit(unread);
}
function study(ids: string[]) {
  const noteIds = [...new Set(ids.filter(readable).map(sourceOf))];
  if (!noteIds.length || noteIds.length > 8) return;
  emit('ask', {
    job: 'review',
    noteIds,
    question: '比较指定资料的共同结论、矛盾和缺少的证据，按主题列出出处及合并建议。',
  });
}
async function compare(pair: Suggestion) {
  if (mergeBusy.value) return;
  if ((changed.value || restored.value) && !confirm('新预览会替换现有合并草稿。确定放弃旧草稿吗？'))
    return;
  mergeError.value = '';
  mergeBusy.value = true;
  try {
    const [a, b] = await Promise.all(
      [pair.from, pair.to].map((id) =>
        api<NoteDocument>('/api/notes/' + encodeURIComponent(sourceOf(id))),
      ),
    );
    if (closed) return;
    if (
      a.relativePath !== location(pair.from) ||
      b.relativePath !== location(pair.to) ||
      (a.documentType && a.documentType !== 'markdown') ||
      (b.documentType && b.documentType !== 'markdown')
    )
      throw Error('资料已移动或格式不受支持，请先刷新。');
    const { markdown, added } = mergePreview(a.content, b.content);
    const delta = diffLines(a.content, b.content, { timeout: 80, maxEditLength: 512 })
      ?.filter((c) => c.added || c.removed)
      .map((c) => (c.added ? '+ ' : '− ') + c.value)
      .join('\n');
    if (changed.value || restored.value) drafts.write();
    restored.value = undefined;
    original.value = markdown;
    cached.value = false;
    merge.value = {
      source: a.relativePath,
      target: b.relativePath,
      content: markdown,
      added,
      delta: delta === undefined ? '差异过大，请分别打开原文。' : delta || '两份正文一致。',
    };
  } catch (e) {
    mergeError.value = e instanceof Error ? e.message : '无法比较原文';
  } finally {
    mergeBusy.value = false;
  }
}
async function audit() {
  if (auditing.value || !auditIds.value.length) return;
  const ids = auditIds.value.slice(offset.value, offset.value + 40);
  if (!ids.length) return;
  auditing.value = true;
  reviewError.value = '';
  try {
    const result = await api<KnowledgeReview>(
      '/api/ai/knowledge-review',
      'POST',
      { ids, days: days.value },
      { timeoutMs: 30000 },
    );
    if (!closed) review.value = result;
  } catch (e) {
    reviewError.value = e instanceof Error ? e.message : '无法检查资料';
  } finally {
    auditing.value = false;
  }
}
function addSuggestion(s: Suggestion) {
  if (connect(s.from, s.to, '相关')) focus(s.from);
}
const historyLimit = ref(100),
  relatedLimit = ref(80),
  groupLimit = ref(25);
</script>
<template>
  <div class="knowledge-map">
    <div v-if="restored" class="ui-panel" role="status">
      <p>上次合并草稿 · {{ restored.source }} 与 {{ restored.target }}</p>
      <div class="ui-toolbar">
        <button class="accent" @click="restoreDraft">继续合并草稿</button>
        <button @click="discardDraft">放弃合并草稿</button>
      </div>
    </div>
    <div class="line" v-else-if="changed && view !== '主题与审查'">
      <button @click="view = '主题与审查'">返回未完成的合并预览</button>
    </div>
    <div v-if="!discovery" class="line" role="group" aria-label="手工关系工具">
      <button v-for="key in views" :key="key" :aria-pressed="view === key" @click="view = key">
        {{ key }}
      </button>
    </div>
    <div class="line">
      <input
        v-model="filter"
        type="search"
        aria-label="筛选关系节点"
        placeholder="按标题、路径或类别查找"
      />
      <label
        >起点
        <select ref="mapStart" v-model="from" aria-label="关系起点">
          <option value="">全部起点</option>
          <option v-for="n in fields" :key="n.id" :value="n.id">
            {{ n.kind }} · {{ n.path || n.title }}
          </option>
        </select></label
      >
      <button
        v-if="from"
        @click="
          from = '';
          editing = '';
        "
      >
        清除起点
      </button>
      <button v-if="from && nodes.has(from)" @click="visit(from)">打开起点</button>
    </div>
    <p v-if="options.length > 120">
      匹配 {{ options.length }} 项，列表显示前 120 项，请缩小检索范围。
    </p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <button
      v-if="view === '探索' || view === '关系历史'"
      class="map-toggle quiet"
      type="button"
      :aria-expanded="mapControls"
      @click="mapControls = !mapControls"
    >
      {{ mapControls ? '收起筛选' : '时间与邻近层数' }} · {{ date || '当前' }} · {{ depth }} 层
    </button>
    <div
      v-if="view === '探索' || view === '关系历史'"
      class="line map-controls"
      :class="{ expanded: mapControls }"
    >
      <label>截至日期 <input type="date" v-model="date" /></label>
      <button v-if="date" @click="date = ''">回到当前</button>
      <label
        >邻近层数
        <select v-model="depth">
          <option v-for="n in 3" :key="n" :value="n">{{ n }}</option>
        </select></label
      >
    </div>
    <p v-if="date">
      历史日期按 UTC 日末计算，仅回看有时间记录的手工关系。<button @click="date = ''">
        返回当前关系
      </button>
    </p>
    <template v-if="view === '探索'">
      <p v-if="remoteError" role="status">{{ remoteError }}</p>
      <div class="line">
        <button :disabled="loading || !!date" @click="fetchGraph(from)">
          {{ loading ? '正在读取…' : '读取相邻概念和语义相似度' }}
        </button>
        <button
          v-if="chosen.length && chosen.length <= 8"
          @click="study([from, ...visible.links.flatMap((e) => [e.from, e.to])])"
        >
          核对这些资料
        </button>
      </div>
      <p>关系时间轴 · {{ history.length }} 条变更 · 当前范围 {{ visible.links.length }} 条关系</p>
      <p v-if="provenance" class="hint">{{ provenance }}</p>
      <p class="hint">
        此处展示资料之间的引用、项目、任务与手工关系。概念和相似度只作线索，确认后才会建立手工关系。
      </p>
      <p v-if="server?.truncated">原文关系只包含图谱本次返回的局部结果。</p>
      <div v-if="from" class="ui-toolbar map-options" role="group" aria-label="关系展示方式">
        <button type="button" :aria-pressed="showMap" @click="showMap = true">关系图</button>
        <button type="button" :aria-pressed="!showMap" @click="showMap = false">关系列表</button>
      </div>
      <section v-if="from && showMap" class="tile chart ui-panel">
        <h3>{{ location(from) }}</h3>
        <div
          v-if="chart.lines.length"
          class="map-scroll"
          role="group"
          aria-label="邻近关系图"
          :class="{ 'map-deep': chart.width >= 690, 'map-deeper': chart.width >= 920 }"
        >
          <svg
            :width="chart.width"
            :height="chart.height"
            :viewBox="'0 0 ' + chart.width + ' ' + chart.height"
          >
            <defs>
              <marker
                id="studio-arrow"
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto"
              >
                <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--blue)" />
              </marker>
            </defs>
            <path
              v-for="line in chart.lines"
              :key="line.id"
              :d="line.d"
              stroke="var(--blue)"
              stroke-width="1.5"
              fill="none"
              marker-end="url(#studio-arrow)"
            >
              <title>{{ line.relation }}</title>
            </path>
            <g
              v-for="p in chart.nodes"
              :key="p.id"
              tabindex="0"
              role="button"
              :aria-label="'探索 ' + p.title"
              @click="focus(p.id)"
              @keydown.enter="focus(p.id)"
              @keydown.space.prevent="focus(p.id)"
            >
              <title>{{ p.path || p.title }}</title>
              <rect
                :x="p.x"
                :y="p.y"
                width="162"
                height="48"
                rx="9"
                :class="{ root: p.level === 0 }"
              />
              <text :x="p.x + 9" :y="p.y + 17" class="tag">
                {{ p.kind }} · {{ p.level === 0 ? '起点' : '第 ' + p.level + ' 层' }}
              </text>
              <text :x="p.x + 9" :y="p.y + 36">
                {{ p.title.length > 10 ? p.title.slice(0, 10) + '…' : p.title }}
              </text>
            </g>
          </svg>
          <div class="map-branches">
            <button
              v-for="point in branches"
              :key="point.id"
              type="button"
              :aria-label="'探索 ' + point.title"
              :title="point.path || point.title"
              @click="focus(point.id)"
            >
              <small>第 {{ point.level }} 层 · {{ point.kind }}</small>
              <small v-for="(parent, i) in point.parents" :key="i">{{ parent }}</small>
              <strong>{{ point.title }}</strong>
            </button>
          </div>
        </div>
        <p v-else>这一项暂无可见关联，可添加自定义关系或检查主题建议。</p>
        <p v-if="chart.limited">每层最多显示 9 项，完整关系见下方列表。</p>
      </section>
    </template>
    <form
      v-if="!date && (view === '探索' || view === '阅读路线')"
      class="line"
      @submit.prevent="saveEdge"
    >
      <input
        v-if="view === '探索'"
        v-model="relation"
        list="studio-relations"
        maxlength="120"
        aria-label="关系类型"
      />
      <span v-else>下一篇 →</span>
      <datalist id="studio-relations">
        <option v-for="r in ['相关', '属于', '包含', '依赖', '引用', '下一篇']" :key="r">
          {{ r }}
        </option>
      </datalist>
      <select ref="relationTarget" v-model="to" aria-label="关系终点">
        <option value="">选择终点</option>
        <option
          v-for="p in fields.filter((n) => view !== '阅读路线' || readable(n.id))"
          :key="p.id"
          :value="p.id"
        >
          {{ p.kind }} · {{ p.path || p.title }}
        </option>
      </select>
      <button type="button" :disabled="!from || !to" @click="reverse">反转方向</button>
      <button
        v-if="view === '阅读路线'"
        type="submit"
        class="accent"
        :disabled="!from || !to || from === to"
      >
        追加下一篇
      </button>
      <button v-else class="accent" :disabled="!from || !to || from === to || !relation.trim()">
        {{ editing ? '保存修改' : '建立关系' }}
      </button>
      <button
        v-if="editing"
        type="button"
        @click="
          editing = '';
          to = '';
        "
      >
        取消修改
      </button>
    </form>
    <section v-if="view === '探索'" class="tile">
      <h3>关系清单</h3>
      <div v-if="!visible.links.length && !date" class="ui-toolbar">
        <span>{{ from ? '当前起点还没有关联' : '当前范围暂无关联' }}</span>
        <button type="button" class="quiet" @click="beginRelation">
          {{ from ? '从当前起点建立关系' : '选择起点建立关系' }}
        </button>
      </div>
      <div class="line link-row" v-for="e in visible.links.slice(0, relatedLimit)" :key="e.id">
        <small>{{ e.kind }}</small>
        <button :title="location(e.from)" @click="visit(e.from, e.line)">
          {{ title(e.from) }}
        </button>
        → {{ e.relation }} →
        <button :title="location(e.to)" @click="visit(e.to)">{{ title(e.to) }}</button>
        <button @click="focus(e.to)">继续探索</button>
        <template v-if="e.kind === '自定义' && !date"
          ><button @click="startEdit(e)">修改关系</button
          ><button @click="remove(e.id)">移除</button></template
        >
      </div>
      <button v-if="visible.links.length > relatedLimit" @click="relatedLimit += 80">
        继续显示
      </button>
    </section>
    <template v-else-if="view === '关系历史'">
      <h3>关系时间轴 · {{ history.length }}</h3>
      <p v-if="!history.length">建立、修改或移除自定义关系后，这里会记录变化。</p>
      <p v-for="item in history.slice(0, historyLimit)" :key="item.edge.id + item.event">
        <time>{{ item.at.slice(0, 16).replace('T', ' ') }} UTC</time> · {{ item.event }} ·
        {{ title(item.edge.from) }} → {{ item.edge.relation }} → {{ title(item.edge.to) }}
      </p>
      <button v-if="history.length > historyLimit" @click="historyLimit += 100">继续显示</button>
    </template>
    <template v-else-if="view === '阅读路线'">
      <p>
        为普通笔记、办公文档依次指定下一篇。进度与「阅读与摘录」共用。若要改序，先断开相应连接再追加下一篇。
      </p>
      <section class="tile" v-for="(chain, index) in routeMaps" :key="chain[0]">
        <h3>路线 {{ index + 1 }} · {{ chain.filter(read).length }} / {{ chain.length }} 已读</h3>
        <button
          class="accent"
          @click="resume(chain)"
          :disabled="!chain.some((id) => !read(id) && readable(id))"
        >
          继续阅读
        </button>
        <ol>
          <li v-for="(id, i) in chain" :key="id">
            <button :disabled="!readable(id)" @click="visit(id)">{{ location(id) }}</button>
            <button v-if="!date && readable(id)" @click="mark(id)">
              {{ read(id) ? '标为未读' : '标为已读' }}
            </button>
            <button
              v-if="!date && i"
              @click="
                remove(
                  relations.find(
                    (e) => e.from === chain[i - 1] && e.to === id && e.relation === '下一篇',
                  )?.id || '',
                )
              "
            >
              断开前一篇
            </button>
          </li>
        </ol>
      </section>
    </template>
    <template v-else>
      <section class="tile">
        <h3>检查原文与待补资料</h3>
        <p>
          按上方筛选范围分批读取已保存的普通笔记。每批最多 40 篇，每篇节选前 32,768
          字符。只在本机分析，不会调用外部模型。
        </p>
        <div class="line">
          <label>未更新天数 <input v-model.number="days" min="1" max="3650" type="number" /></label>
          <button :disabled="auditing || !offset" @click="offset = Math.max(0, offset - 40)">
            上一批
          </button>
          <button
            class="accent"
            :disabled="
              auditing || !auditIds.length || !Number.isInteger(days) || days < 1 || days > 3650
            "
            @click="audit"
          >
            {{
              auditing
                ? '正在检查…'
                : '检查本批 ' +
                  Math.min(auditIds.length, offset + 1) +
                  '–' +
                  Math.min(auditIds.length, offset + 40) +
                  ' / ' +
                  auditIds.length
            }}
          </button>
          <button :disabled="auditing || offset + 40 >= auditIds.length" @click="offset += 40">
            下一批
          </button>
        </div>
        <p v-if="reviewError" role="alert">{{ reviewError }}</p>
        <template v-if="review">
          <p>
            最近检查 {{ review.docs.length }} 篇 · 跳过 {{ review.skipped.length }} 篇 ·
            {{ review.docs.filter((d) => d.partial).length }}
            篇只读到部分内容。下列线索需对照原文判断。
          </p>
          <div class="line link-row" v-for="(item, i) in review.issues.slice(0, 100)" :key="i">
            <strong>{{ item.kind }}</strong>
            <button @click="visit('note:' + item.id, item.line)">
              {{ title('note:' + item.id) }} · 第 {{ item.line }} 行 · {{ item.quote }}
            </button>
            <button v-if="item.other" @click="visit('note:' + item.other!.id, item.other!.line)">
              {{ title('note:' + item.other.id) }} · 第 {{ item.other.line }} 行 ·
              {{ item.other.quote }}
            </button>
          </div>
          <p v-if="review.issues.length > 100">显示前 100 条，请按标题缩小检查范围。</p>
        </template>
      </section>
      <section class="tile">
        <h3>关联与去重建议</h3>
        <p>
          向量索引{{
            server?.similarity?.state === 'ready' ? '已就绪' : '尚未完全就绪'
          }}。词项建议来自标题、已分析概念和本批正文。相似度不能证明内容相同。
        </p>
        <p v-if="!suggested.length">暂无候选。可先检查正文或更换起点。</p>
        <p v-if="mergeError" role="alert">{{ mergeError }}</p>
        <div
          v-for="pair in suggested.slice(0, 20)"
          :key="pair.from + '-' + pair.to"
          class="line link-row"
        >
          <button @click="visit(pair.from, pair.line)">{{ title(pair.from) }}</button> ·
          <button @click="visit(pair.to, pair.targetLine)">{{ title(pair.to) }}</button
          ><small>{{ pair.reason }}</small>
          <button v-if="!date" @click="addSuggestion(pair)">采纳关联</button>
          <template
            v-if="nodes.get(pair.from)?.kind === '笔记' && nodes.get(pair.to)?.kind === '笔记'"
          >
            <button :disabled="mergeBusy" @click="compare(pair)">对照与合并预览</button>
            <button @click="study([pair.from, pair.to])">预览 AI 审查</button>
          </template>
        </div>
        <div v-if="merge">
          <h3>{{ merge.source }} 与 {{ merge.target }}</h3>
          <details open>
            <summary>原文差异</summary>
            <pre>{{ merge.delta }}</pre>
          </details>
          <p v-if="original !== undefined">
            保留第一篇属性，追加第二篇中
            {{ merge.added }} 个不同段落。请在编辑器核对相对链接，原文均保留。
          </p>
          <textarea
            ref="mergeBox"
            :disabled="mergeBusy"
            class="merge"
            rows="9"
            v-model="merge.content"
            aria-label="合并预览"
          />
          <p role="status" v-if="changed">
            {{ cached ? '已在本标签页暂存，尚未写入原文。' : '浏览器未能暂存，请下载草稿。' }}
          </p>
          <div class="ui-toolbar">
            <button :disabled="mergeBusy" @click="exportDraft">下载合并草稿</button>
            <button :disabled="mergeBusy" @click="discardDraft">
              {{ changed ? '放弃合并草稿' : '关闭预览' }}
            </button>
          </div>
        </div>
      </section>
      <section class="tile">
        <h3>自动主题聚类 · {{ themes.length }} 组</h3>
        <p>从共同词项和已就绪的本地向量中归纳，每份资料只放在一组。展开可查看成员和关联依据。</p>
        <details v-for="theme in themes.slice(0, groupLimit)" :key="theme.id">
          <summary>{{ theme.label }} · {{ theme.members.length }} 项</summary>
          <button
            class="item"
            v-for="member in theme.members"
            :key="member.id"
            @click="visit(member.id, member.line)"
          >
            {{ location(member.id) }} · {{ member.source }} {{ member.proof }}
          </button>
        </details>
        <h3>知识缺口与主题</h3>
        <p>
          当前图谱中有 {{ isolated.length }} 个未关联节点，{{ scarce.length }}
          个主题仅有一份或缺少普通资料。临时缺失、筛选和索引延迟也会影响结果。
        </p>
        <details>
          <summary>查看未关联资料</summary>
          <button class="item" v-for="n in isolated.slice(0, 120)" :key="n.id" @click="focus(n.id)">
            {{ n.path || n.title }}
          </button>
        </details>
        <details v-for="group in clusters.slice(0, groupLimit)" :key="group.key">
          <summary>
            {{ group.key }} · {{ group.ids.length }} 项 · {{ [...group.sources].join('、')
            }}{{ scarce.includes(group) ? ' · 资料较少' : '' }}
          </summary>
          <button
            class="item"
            v-for="id in group.ids.slice(0, 100)"
            :key="id"
            @click="visit(id, topicsData.terms.get(id)?.get(group.key)?.line)"
          >
            {{ location(id) }} · {{ topicsData.terms.get(id)?.get(group.key)?.source }}
          </button>
        </details>
        <button v-if="clusters.length > groupLimit" @click="groupLimit += 25">更多主题</button>
      </section>
    </template>
  </div>
</template>
<style scoped>
.knowledge-map .map-toggle {
  display: none;
}
@media (max-width: 799px), (max-height: 500px) {
  .knowledge-map .map-toggle {
    display: inline-flex;
  }
  .knowledge-map .map-controls:not(.expanded) {
    display: none;
  }
  .knowledge-map .line > label:has(select) {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 200px;
  }
  .knowledge-map .line > label:has(select) select {
    flex: 1;
  }
  .knowledge-map > .line > input[type='search'] {
    flex: 1 1 190px;
  }
}
.knowledge-map select {
  max-width: min(100%, 390px);
}
.chart {
  container: map-branch / inline-size;
  overflow-wrap: anywhere;
}
.map-options {
  margin-block: var(--ui-gap);
}
.map-scroll {
  min-width: 0;
}
.chart svg {
  display: block;
  max-width: 100%;
  height: auto;
}
.map-branches {
  display: none;
  gap: var(--ui-gap);
  padding-left: 14px;
  border-left: 1px solid var(--border);
}
.map-branches button {
  position: relative;
  min-width: 0;
  text-align: left;
  overflow-wrap: anywhere;
  white-space: normal;
}
.map-branches button::before {
  content: '';
  position: absolute;
  top: 50%;
  left: -15px;
  width: 14px;
  height: 1px;
  background: var(--blue);
}
.map-branches button small {
  color: var(--muted);
  font-size: var(--ui-caption);
  margin-right: 8px;
}
.map-branches strong {
  display: block;
  font-size: var(--ui-body);
  font-weight: 500;
  color: var(--blue);
}
@container map-branch (max-width:459px) {
  .chart svg {
    display: none;
  }
  .map-branches {
    display: grid;
  }
}
@container map-branch (max-width:689px) {
  .map-deep svg {
    display: none;
  }
  .map-deep .map-branches {
    display: grid;
  }
}
@container map-branch (max-width:919px) {
  .map-deeper svg {
    display: none;
  }
  .map-deeper .map-branches {
    display: grid;
  }
}
.chart rect {
  fill: var(--surface);
  stroke: var(--ui-field-line);
}
.chart rect.root {
  fill: var(--blue-soft);
  stroke: var(--blue);
}
.chart g {
  cursor: pointer;
}
.chart g:hover rect,
.chart g:focus rect {
  stroke: var(--blue);
  stroke-width: 2;
}
.chart text {
  fill: currentColor;
  font-size: 13px;
}
.chart .tag {
  font-size: 11px;
  opacity: 0.8;
}
.link-row {
  padding-block: 6px;
  border-bottom: 1px solid #8883;
}
.link-row button {
  overflow-wrap: anywhere;
  white-space: normal;
}
.knowledge-map li {
  margin-block: 8px;
}
.knowledge-map pre {
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 230px;
  overflow: auto;
}
.merge {
  width: 100%;
}
</style>
