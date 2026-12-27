<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { Studio } from '../../../shared/studio';
import type { NoteDocument } from '../../../shared/contracts';
import type { InboxItem } from './inbox';
import { api } from '../api';
import { uuid } from './mini';
import { pageMemory } from './page-memory';
import PageState from '../components/PageState.vue';

const props = defineProps<{
  items: InboxItem[];
  data: Studio;
  saving: boolean;
  scope?: string;
  dirty?: boolean;
  version?: number;
}>();
const emit = defineEmits<{
  save: [];
  open: [item: InboxItem];
  updated: [id: string];
  quick: [id: string];
  projects: [];
  'task-drafts': [items: { key: string; title: string; noteId?: string }[]];
}>();
const scope = ref('全部'),
  query = ref(''),
  unassigned = ref(false),
  projectId = ref(''),
  limit = ref(25);
const title = ref(''),
  idea = ref(''),
  sending = ref(false),
  message = ref(''),
  error = ref('');
const choices = computed(() => props.data.projects.filter((p) => !p.archivedAt));
const project = computed(() => choices.value.find((p) => p.id === projectId.value));
const labels = { notes: '笔记与剪藏', files: '文件', tasks: '任务' };
const filtering = computed(() => !!query.value || scope.value !== '全部' || unassigned.value);
function resetFilters() {
  query.value = '';
  scope.value = '全部';
  unassigned.value = false;
}
const filtered = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return props.items.filter(
    (item) =>
      (scope.value === '全部' || scope.value === labels[item.section]) &&
      (!unassigned.value || (!item.projectNames.length && !item.inReading)) &&
      (!term ||
        [item.path, item.title, ...item.projectNames].some((s) =>
          s.toLocaleLowerCase().includes(term),
        )),
  );
});
watch([query, unassigned, scope], () => (limit.value = 25));
const selected = ref<string[]>([]);
const visibleItems = computed(() => filtered.value.slice(0, limit.value));
const selection = computed(() => {
  const selectedKeys = new Set(selected.value);
  return props.items.filter((item) => selectedKeys.has(item.key));
});
const selectedHere = computed(() => {
  const keys = new Set(selected.value);
  return visibleItems.value.filter((item) => keys.has(item.key)).map((item) => item.key);
});
const hiddenCount = computed(() => selection.value.length - selectedHere.value.length);
const allVisible = computed(
  () => visibleItems.value.length > 0 && selectedHere.value.length === visibleItems.value.length,
);
const batchBusy = computed(() => props.saving || props.dirty);
const report = ref<string[]>([]);
type BatchLink = { section: InboxItem['section']; reference: string };
type UndoBatch = {
  version: number;
  projectId?: string;
  links: BatchLink[];
  reading: Studio['reading'];
};
const receipt = pageMemory(props.scope, 'inbox-undo');
function savedReceipt(): UndoBatch | undefined {
  try {
    const r = JSON.parse(receipt.read() || 'null');
    if (r && r.version === props.version && Array.isArray(r.links) && Array.isArray(r.reading))
      return r;
  } catch {
    /* Ignore invalid legacy state. */
  }
}
const undoBatch = ref<UndoBatch | undefined>(savedReceipt());
let recording = false;
function selectVisible() {
  const next = new Set(selected.value);
  for (const item of visibleItems.value)
    if (allVisible.value) next.delete(item.key);
    else next.add(item.key);
  selected.value = Array.from(next);
}
function clearSelected() {
  selected.value = [];
  report.value = [];
}
function announce(result: string[], n: number, skipped: number, failures: number) {
  selected.value = [];
  report.value = result;
  message.value = '已处理 ' + n + ' 项 · 跳过 ' + skipped + ' 项 · 失败 ' + failures + ' 项';
  error.value = '';
}
function batch(action: 'project' | 'reading', items = selection.value) {
  if (batchBusy.value || !items.length || (action === 'project' && !project.value)) return;
  const target = project.value;
  const undo: UndoBatch = {
    version: props.version ?? 0,
    projectId: action === 'project' ? target?.id : undefined,
    links: [],
    reading: [],
  };
  const lines: string[] = [];
  let skipped = 0,
    failed = 0;
  for (const item of items) {
    if (action === 'project' && target) {
      const values = target[item.section];
      if (values.includes(item.reference)) {
        skipped++;
        lines.push(item.title + ' · 已关联');
        continue;
      }
      if (values.length >= 1000 || item.reference.length > 2048) {
        failed++;
        lines.push(item.title + ' · 已达到项目关联或路径长度限制');
        continue;
      }
      values.push(item.reference);
      undo.links.push({ section: item.section, reference: item.reference });
    } else {
      if (!item.canRead || !item.id) {
        skipped++;
        lines.push(item.title + ' · 不支持加入阅读');
        continue;
      }
      if (props.data.reading.some((r) => r.source === item.id)) {
        skipped++;
        lines.push(item.title + ' · 已在阅读列表');
        continue;
      }
      if (props.data.reading.length >= 2000) {
        failed++;
        lines.push(item.title + ' · 阅读列表已满');
        continue;
      }
      const r = {
        id: uuid(),
        name: item.title.slice(0, 120),
        source: item.id,
        progress: 0,
        quotes: [],
      };
      undo.reading.push({ ...r, quotes: [] });
      props.data.reading.unshift(r);
    }
    lines.push(
      item.title + ' · ' + (action === 'project' ? '关联到「' + target!.name + '」' : '已加入阅读'),
    );
  }
  const count = undo.links.length + undo.reading.length;
  announce(lines, count, skipped, failed);
  if (!count) return;
  undoBatch.value = undo;
  recording = true;
  emit('save');
}
watch([() => props.version, batchBusy], () => {
  if (batchBusy.value || !undoBatch.value || props.version === undefined) return;
  if (recording) {
    undoBatch.value.version = props.version;
    recording = false;
    receipt.write(JSON.stringify(undoBatch.value));
  } else if (undoBatch.value.version !== props.version) {
    undoBatch.value = undefined;
    receipt.write();
  }
});
function undo() {
  const recent = undoBatch.value;
  if (
    !recent ||
    batchBusy.value ||
    (props.version !== undefined && props.version !== recent.version)
  )
    return;
  const p = props.data.projects.find((p) => p.id === recent.projectId);
  if (!confirm('仅撤销上次批量添加的关联或未改动的阅读项，不会删除笔记与文件。继续吗？')) return;
  let count = 0;
  if (p)
    for (const { section, reference } of recent.links) {
      if (!['notes', 'files', 'tasks'].includes(section)) continue;
      const i = p[section].indexOf(reference);
      if (i !== -1) {
        p[section].splice(i, 1);
        count++;
      }
    }
  for (const r of recent.reading) {
    const at = props.data.reading.findIndex(
      (current) =>
        current.id === r.id &&
        current.name === r.name &&
        current.source === r.source &&
        current.progress === 0 &&
        !current.quotes.length &&
        !current.sourceVersion &&
        current.page === undefined,
    );
    if (at !== -1) {
      props.data.reading.splice(at, 1);
      count++;
    }
  }
  const untouched = recent.links.length + recent.reading.length - count;
  undoBatch.value = undefined;
  receipt.write();
  clearSelected();
  message.value =
    '已撤销 ' + count + ' 项' + (untouched ? '，保留已变更的 ' + untouched + ' 项' : '');
  if (count) emit('save');
}
function taskDrafts() {
  if (!selection.value.length || batchBusy.value) return;
  const drafts = selection.value
    .filter((item) => item.section !== 'tasks')
    .map((item) => ({
      key: item.key,
      title: item.title.slice(0, 120),
      noteId: item.section === 'notes' ? item.id : undefined,
    }));
  const ignored = selection.value.length - drafts.length;
  report.value = selection.value
    .filter((item) => item.section === 'tasks')
    .map((item) => item.title + ' · 已是任务，跳过');
  message.value = '待核对 ' + drafts.length + ' 项 · 已是任务 ' + ignored + ' 项';
  if (drafts.length) emit('task-drafts', drafts);
  selected.value = [];
}
function associate(item: InboxItem) {
  if (batchBusy.value) return;
  const previous = selected.value;
  batch('project', [item]);
  selected.value = previous;
}
function readLater(item: InboxItem) {
  if (batchBusy.value) return;
  const previous = selected.value;
  batch('reading', [item]);
  selected.value = previous;
}
let pending: { title: string; markdown: string; sourceUrl: string; requestId: string } | undefined;
async function capture() {
  const markdown = idea.value.trim(),
    name = title.value.trim() || '随手想法';
  if (!markdown || sending.value) return;
  if (!pending || pending.title !== name || pending.markdown !== markdown)
    pending = { title: name, markdown, sourceUrl: '', requestId: uuid() };
  sending.value = true;
  message.value = error.value = '';
  try {
    const note = await api<NoteDocument>('/api/web-capture/save', 'POST', pending);
    title.value = idea.value = '';
    pending = undefined;
    message.value = '已保存到 ' + note.relativePath;
    emit('updated', note.id);
  } catch (e) {
    error.value = String(e) + '。如未收到回执，保持内容不变再次提交可核对原请求。';
  } finally {
    sending.value = false;
  }
}
const hasUnsavedChanges = () => !!(title.value || idea.value || sending.value);
defineExpose({
  hasUnsavedChanges,
  requestLeave: () =>
    !sending.value && (!hasUnsavedChanges() || confirm('放弃收集箱里的未保存想法？')),
});
</script>

<template>
  <section class="inbox-view">
    <div class="ui-section-heading">
      <h3 class="section-title">统一收集箱</h3>
      <span class="hint">00-Inbox · 未分配清单的任务</span>
    </div>
    <form class="tile idea-capture" @submit.prevent="capture">
      <input
        aria-label="想法标题"
        placeholder="想法标题（可选）"
        v-model="title"
        maxlength="120"
        :disabled="sending"
      />
      <textarea
        aria-label="想法正文"
        placeholder="记下想法，支持 Markdown"
        rows="1"
        :class="{ expanded: !!idea }"
        v-model="idea"
        :disabled="sending"
        maxlength="32000"
      />
      <div class="ui-toolbar">
        <button type="submit" class="accent" :disabled="sending || !idea.trim()">
          {{ sending ? '保存中…' : '保存想法' }}
        </button>
        <button type="button" @click="emit('quick', 'clip')">剪藏网页</button>
        <button type="button" @click="emit('quick', 'task')">新建任务</button>
      </div>
    </form>
    <div v-if="items.length || filtering" class="line inbox-filters">
      <input
        type="search"
        v-model="query"
        placeholder="搜索收集项"
        title="按标题、路径或项目搜索"
        aria-label="搜索收集箱"
      />
      <select v-model="scope" aria-label="收集箱类型">
        <option v-for="name in ['全部', ...Object.values(labels)]" :key="name">{{ name }}</option>
      </select>
      <label><input type="checkbox" v-model="unassigned" />仅待分流</label>
      <span class="hint" role="status">{{ filtered.length }} 项</span>
      <button v-if="filtering" class="quiet" @click="resetFilters">清除筛选</button>
      <div class="ui-toolbar" :class="{ 'create-project': !choices.length }">
        <select v-if="choices.length" aria-label="分流到项目" v-model="projectId">
          <option value="">选择目标项目</option>
          <option v-for="p in choices" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <button @click="emit('projects')">
          {{ data.projects.length ? '管理项目' : '创建项目' }}
        </button>
      </div>
    </div>
    <div v-if="visibleItems.length || selection.length || undoBatch" class="batch-actions">
      <label
        ><input
          type="checkbox"
          aria-label="全选当前显示项"
          :checked="allVisible"
          :indeterminate="!!selectedHere.length && !allVisible"
          :disabled="!visibleItems.length"
          @change="selectVisible"
        />
        本页全选</label
      >
      <strong>已选 {{ selection.length }}</strong>
      <div v-if="hiddenCount" class="selection-note" role="status">
        <span>另有 {{ hiddenCount }} 项未显示，批量操作也会包含这些项目。</span>
        <button @click="selected = selectedHere">仅保留当前显示项</button>
      </div>
      <template v-if="selection.length">
        <button class="quiet" @click="clearSelected">清空已选</button>
        <button v-if="choices.length" :disabled="batchBusy || !project" class="accent" @click="batch('project')">
          {{ project ? '批量关联项目' : '请先选项目' }}
        </button>
        <button :disabled="batchBusy" @click="batch('reading')">批量稍后阅读</button>
        <button :disabled="batchBusy" @click="taskDrafts">生成任务草稿</button>
      </template>
      <button v-if="undoBatch" :disabled="batchBusy" @click="undo">撤销上次分流</button>
    </div>
    <p class="hint" v-if="selection.length || undoBatch">
      原件保留。撤销只处理最近一批新关联，工作台再次修改后失效。任务草稿需另行确认。
    </p>
    <details v-if="report.length">
      <summary>分流明细 · {{ report.length }} 项</summary>
      <p v-for="(line, i) in report" :key="i">{{ line }}</p>
    </details>
    <p role="alert" v-if="error">{{ error }}</p>
    <p role="status" v-else-if="message">{{ message }}</p>
    <PageState
      v-if="!filtered.length"
      :icon="filtering ? 'search' : 'download'"
      :title="filtering ? '没有符合条件的收集项' : '收集箱是空的'"
      :description="
        filtering
          ? '清除筛选可查看所有收集项，已勾选的项目会保留。'
          : '在上方记下想法，或把笔记和文件放入 00-Inbox。收集后可关联项目、加入阅读列表或生成任务草稿。'
      "
    />
    <article v-for="item in visibleItems" class="tile" :key="item.key">
      <label class="item-select">
        <input
          type="checkbox"
          :aria-label="'选择 ' + item.title"
          v-model="selected"
          :value="item.key"
        />
      </label>
      <div class="inbox-content">
        <button
          v-if="item.id"
          class="inbox-title"
          :title="item.path || item.title"
          @click="emit('open', item)"
        >
          {{ item.title }}
        </button>
        <a
          v-else
          :href="'/api/library-files/download?path=' + encodeURIComponent(item.path)"
          download
          >下载 · {{ item.title }}</a
        >
        <small
          >{{ labels[item.section] }} · {{ item.projectNames.join('、') || '未关联项目'
          }}{{ item.inReading ? ' · 已加入阅读' : '' }}</small
        >
        <small v-if="item.path && !item.path.startsWith('00-Inbox/' + item.title)">{{
          item.path
        }}</small>
      </div>
      <div class="ui-toolbar">
        <button
          v-if="project"
          :disabled="batchBusy || project[item.section].includes(item.reference)"
          @click="associate(item)"
        >
          {{ project[item.section].includes(item.reference) ? '已关联' : '关联项目' }}
        </button>
        <button
          v-if="item.canRead && !item.inReading"
          :disabled="batchBusy"
          @click="readLater(item)"
        >
          稍后阅读
        </button>
      </div>
    </article>
    <button v-if="limit < filtered.length" @click="limit += 25">加载更多收集项</button>
  </section>
</template>
<style scoped>
.batch-actions {
  display: flex;
  align-items: center;
  gap: 6px 10px;
  flex-wrap: wrap;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 8px;
}
.batch-actions button {
  font-size: 14px;
}
.batch-actions .selection-note {
  display: flex;
  flex: 1 0 100%;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--ui-warning-text);
  font-size: 14px;
}
.inbox-filters input[type='search'] {
  flex: 1 1 240px;
}
.inbox-filters label {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: var(--ui-control);
  cursor: pointer;
}
.inbox-view .item-select,
.batch-actions label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 28px;
  min-height: 40px;
  cursor: pointer;
}
.inbox-content {
  flex: 1 1 120px;
}
.inbox-view article.tile:has(.item-select input:checked) {
  background: var(--blue-soft);
}
@media (max-width: 700px) {
  .batch-actions button {
    flex: auto;
    min-height: 42px;
  }
}

.inbox-view .idea-capture {
  display: grid;
  grid-template-columns: minmax(125px, 1fr) minmax(180px, 2fr) auto;
  align-items: start;
  gap: 8px;
  background: var(--surface);
}
.idea-capture :is(input, textarea) {
  width: 100%;
  background: var(--panel);
}
.idea-capture textarea {
  resize: vertical;
  height: var(--ui-control);
}
.idea-capture textarea:is(:focus, .expanded) {
  min-height: 6em;
}
.inbox-filters .ui-toolbar {
  margin-inline-start: auto;
}
.inbox-filters select {
  max-width: min(200px, 100%);
}
.inbox-view article.tile {
  display: flex;
  align-items: center;
  gap: 6px 16px;
  margin: 0;
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  padding: 10px 4px;
  justify-content: space-between;
}
.inbox-content {
  min-width: 0;
}
.inbox-view small {
  display: block;
  color: var(--muted);
  font-size: var(--ui-caption);
}
.inbox-content .inbox-title {
  background: transparent;
  border: 0;
  text-align: left;
  min-height: 28px;
  padding: 2px 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.inbox-content .inbox-title:hover {
  color: var(--blue);
}
.inbox-view article .ui-toolbar {
  flex: none;
}
@media (max-width: 960px) {
  .inbox-view .idea-capture {
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  }
  .idea-capture .ui-toolbar {
    grid-column: 1/-1;
  }
  .inbox-filters .ui-toolbar {
    margin-inline-start: 0;
  }
}
@media (max-width: 700px) {
  .inbox-view .idea-capture {
    grid-template-columns: minmax(0, 1fr);
  }
  .inbox-view article.tile {
    flex-wrap: wrap;
  }
  .inbox-view article.tile .ui-toolbar {
    flex: 1 1 100%;
    padding-inline-start: 44px;
    gap: 6px;
  }
  .inbox-view article .ui-toolbar:empty {
    display: none;
  }
  .inbox-view .ui-toolbar button {
    padding-inline: 8px;
  }
  .inbox-view .idea-capture .ui-toolbar {
    gap: 4px;
  }
  .idea-capture .ui-toolbar button {
    flex: 1 1 auto;
    padding-inline: 4px;
  }
  .inbox-filters > .hint {
    margin-inline-end: auto;
  }
  .inbox-view .inbox-filters {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    gap: 6px 10px;
  }
  .inbox-filters > :is(input, select) {
    width: 100%;
  }
  .inbox-filters > select {
    grid-column: 2 / -1;
  }
  .inbox-filters > .ui-toolbar {
    grid-column: 1 / -1;
    width: 100%;
  }
  .inbox-filters > .create-project {
    grid-column: 3;
    justify-content: end;
  }
  .inbox-filters > .quiet + .create-project {
    grid-column: 1 / -1;
  }
  .inbox-filters .ui-toolbar select {
    flex: 1;
  }
}
</style>
