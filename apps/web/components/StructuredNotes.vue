<script setup lang="ts">
import { computed, ref, shallowRef, watch, onBeforeUnmount } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import type { NoteDocument, TreeEntry } from '../../../shared/contracts';
import type { NoteFields } from '../../../shared/folder-views';
import { api } from '../api';
import { createDraftStore, type DraftScope } from '../drafts';
import DocumentProperties from './DocumentProperties.vue';
import RecordActions from '../studio/RecordActions.vue';

const props = defineProps<{
  entries: TreeEntry[];
  filter: string;
  mode: 'table' | 'cards' | 'board' | 'calendar';
  scope?: DraftScope;
  preferencesKey?: string;
  crossDirectory?: boolean;
}>();
const emit = defineEmits<{ open: [entry: TreeEntry]; saved: [] }>();
const notes = computed(() =>
  props.entries.filter(
    (n) => n.type === 'note' && n.id && (!n.documentType || n.documentType === 'markdown'),
  ),
);
const fields = shallowRef<NoteFields[]>([]),
  busy = ref(false),
  error = ref(''),
  query = ref(''),
  group = ref('status'),
  order = ref(''),
  dateKey = ref(''),
  hidden = ref<string[]>([]),
  desc = ref(false);
// The parent keys the component by owner, library and folder. Never persist search text.
const preferences = props.preferencesKey && props.preferencesKey + ':properties';
if (preferences) {
  try {
    const saved = JSON.parse(localStorage.getItem(preferences) || '{}');
    if (typeof saved.group === 'string') group.value = saved.group;
    if (typeof saved.order === 'string') order.value = saved.order;
    if (typeof saved.date === 'string') dateKey.value = saved.date;
    desc.value = saved.desc === true;
    if (Array.isArray(saved.hidden))
      hidden.value = saved.hidden.filter((s: unknown) => typeof s === 'string');
  } catch {
    /* The view remains usable with unavailable browser storage. */
  }
}
watch([group, order, dateKey, desc, hidden], () => {
  if (!preferences) return;
  try {
    localStorage.setItem(
      preferences,
      JSON.stringify({
        group: group.value,
        order: order.value,
        date: dateKey.value,
        desc: desc.value,
        hidden: hidden.value,
      }),
    );
  } catch {
    /* Keep this session's choice. */
  }
});
const labels = new Map([
  ['tags', '标签'],
  ['status', '状态'],
  ['aliases', '别名'],
  ['title', '标题'],
]);
function heading(key: string) {
  const label = labels.get(key);
  if (props.crossDirectory && label && columns.value.includes(label))
    return label + ' (' + key + ')';
  return label || key;
}
const editor = ref<NoteDocument>(),
  saving = ref(false),
  editing = ref(false),
  saveError = ref('');
let sequence = 0;
let request: AbortController | undefined;
const searching = computed(() => !!(query.value.trim() || props.filter.trim()));
let depth = 200;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
function pause() {
  sequence++;
  clearTimeout(searchTimer);
  request?.abort();
  busy.value = false;
}
async function load(reset = false, scan = searching.value) {
  const seq = ++sequence;
  request?.abort();
  const controller = (request = new AbortController());
  if (!reset && !scan) depth = fields.value.length + 200;
  if (reset) fields.value = [];
  busy.value = true;
  error.value = '';
  try {
    const entries = notes.value;
    const end = Math.min(entries.length, scan ? Infinity : depth);
    for (let i = fields.value.length; i < end; i += 40) {
      const page = await api<NoteFields[]>(
        '/api/note-properties',
        'POST',
        entries.slice(i, Math.min(i + 40, end)).map((n) => n.id),
        { signal: controller.signal },
      );
      if (seq !== sequence) return;
      fields.value = fields.value.concat(page);
      depth = Math.max(depth, fields.value.length);
      if (scan && !searching.value && fields.value.length >= depth) break;
    }
  } catch (cause) {
    if (seq === sequence) error.value = String(cause);
  } finally {
    if (seq === sequence) busy.value = false;
  }
}
watch(
  notes,
  () => {
    clearTimeout(searchTimer);
    void load(true);
  },
  { immediate: true },
);
watch([query, () => props.filter], () => {
  clearTimeout(searchTimer);
  if (!searching.value) return;
  searchTimer = setTimeout(() => {
    if (fields.value.length < notes.value.length) void load();
  }, 300);
});
onBeforeUnmount(pause);
const columns = computed(() => {
  const keys = new Set(fields.value.flatMap((row) => row.properties.map((p) => p.key)));
  // A localized user-defined field is distinct from the built-in property.
  // Don't show an empty built-in column beside the user's identically named one.
  const defaults = ['tags', 'status'].filter(
    (key) => !props.crossDirectory || keys.has(key) || !keys.has(key === 'tags' ? '标签' : '状态'),
  );
  return [...new Set([...defaults, ...keys])].filter((k) => k !== 'title');
});
const normal = (text: string) => text.normalize('NFKC').toLowerCase();
const shown = computed(() => columns.value.filter((k) => !hidden.value.includes(k)));
const statusKeys = computed(() => shown.value.filter((key) => ['status', '状态'].includes(key)));
const otherKeys = computed(() =>
  props.crossDirectory ? shown.value.filter((key) => !statusKeys.value.includes(key)) : shown.value,
);
const boardKey = computed(() =>
  props.crossDirectory &&
  group.value === 'status' &&
  !columns.value.includes('status') &&
  columns.value.includes('状态')
    ? '状态'
    : group.value,
);
function dateLabel(time?: string) {
  return time && Number.isFinite(Date.parse(time)) ? localDay(new Date(time)) : '—';
}
function toggleColumn(key: string) {
  hidden.value = hidden.value.includes(key)
    ? hidden.value.filter((k) => k !== key)
    : [...hidden.value, key];
}
const collator = new Intl.Collator('zh-CN', { numeric: true });
const prepared = computed(() => {
  const index = new Map(notes.value.map((entry) => [entry.id, entry]));
  return fields.value.flatMap((item) => {
    const entry = index.get(item.id);
    if (!entry) return [];
    const values = new Map(
      item.properties.map((p) => [
        p.key,
        !p.editable
          ? '复杂属性'
          : Array.isArray(p.value)
            ? p.value.join('、')
            : String(p.value ?? ''),
      ]),
    );
    const title = values.get('title') || entry.name;
    const searchable = normal([entry.name, ...values.values()].join(' '));
    return [
      {
        entry,
        values,
        title,
        properties: item.properties,
        error: item.error,
        searchable,
        filename: normal(entry.name),
      },
    ];
  });
});
const rows = computed(() => {
  const needle = normal(query.value.trim()),
    nameFilter = normal(props.filter.trim());
  const result = prepared.value.filter(
    (row) => row.filename.includes(nameFilter) && row.searchable.includes(needle),
  );
  const key = order.value;
  if (key)
    result.sort((a, b) => {
      const aValue = a.values.get(key) || '',
        bValue = b.values.get(key) || '';
      if (!aValue || !bValue) return Number(!aValue) - Number(!bValue);
      const delta =
        aValue && bValue && Number.isFinite(+aValue) && Number.isFinite(+bValue)
          ? +aValue - +bValue
          : collator.compare(aValue, bValue);
      return desc.value ? -delta : delta;
    });
  return result;
});
const groups = computed(() => {
  const result = new Map<string, typeof rows.value>();
  for (const row of rows.value) {
    const value =
      props.mode === 'board'
        ? row.properties.find((p) => p.key === boardKey.value)?.value
        : undefined;
    const labels = Array.isArray(value) ? value.map((v) => String(v ?? '')).filter(Boolean) : [];
    const names = labels.length
      ? new Set(labels)
      : [props.mode === 'board' ? row.values.get(boardKey.value) || '未设置' : ''];
    for (const name of names) {
      if (!result.has(name)) result.set(name, []);
      result.get(name)!.push(row);
    }
  }
  return result;
});
function localDay(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}
const month = ref(localDay(new Date()).slice(0, 7));
function selectMonth(e: Event) {
  const input = e.target as HTMLInputElement;
  if (/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(input.value)) month.value = input.value;
  else input.value = month.value;
}
function shiftMonth(offset: number) {
  const [year, m] = month.value.split('-').map(Number);
  const next = new Date(year, m - 1 + offset, 1);
  if (next.getFullYear() >= 1000 && next.getFullYear() <= 9999)
    month.value = localDay(next).slice(0, 7);
}
const calendar = computed(() => {
  const [year, m] = month.value.split('-').map(Number);
  const days = new Date(year, m, 0).getDate();
  const offset = (new Date(year, m - 1, 1).getDay() + 6) % 7;
  const byDay = new Map<string, typeof rows.value>();
  let missing = 0;
  for (const row of rows.value) {
    const date = dateKey.value
      ? row.values.get(dateKey.value)
      : row.entry.updatedAt && localDay(new Date(row.entry.updatedAt));
    const d = date?.trim() || '';
    if (
      !/^\d{4}-\d\d-\d\d$/.test(d) ||
      !Number.isFinite(Date.parse(d)) ||
      new Date(d).toISOString().slice(0, 10) !== d
    ) {
      missing++;
      continue;
    }
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(row);
  }
  return {
    offset,
    missing,
    days: Array.from({ length: days }, (_, i) => {
      const date = month.value + '-' + String(i + 1).padStart(2, '0');
      return { date, day: i + 1, items: byDay.get(date) || [] };
    }),
  };
});
async function edit(entry: TreeEntry) {
  if (!props.scope || editing.value) return;
  editing.value = true;
  error.value = '';
  saveError.value = '';
  try {
    const id = entry.id!;
    if (await createDraftStore({ scope: props.scope }).load(id))
      throw Error('有本地草稿，请先打开这篇笔记核对。');
    const doc = await api<NoteDocument>('/api/notes/' + encodeURIComponent(id));
    if (
      doc.relativePath !== entry.path ||
      doc.publication ||
      (doc.documentType && doc.documentType !== 'markdown')
    )
      throw Error('原文已变化，请重新打开目录。');
    editor.value = doc;
  } catch (e) {
    error.value = String(e);
  } finally {
    editing.value = false;
  }
}
let lastSave:
  | { id: string; content: string; requestId: string; expectedModifiedAt: string }
  | undefined;
async function apply(content: string) {
  const doc = editor.value;
  if (!doc || saving.value) return;
  if (content === doc.content) {
    editor.value = undefined;
    return;
  }
  saving.value = true;
  saveError.value = '';
  try {
    if (!props.scope || (await createDraftStore({ scope: props.scope }).load(doc.id)))
      throw Error('已有本地草稿，请先打开笔记核对。');
    if (
      lastSave?.id !== doc.id ||
      lastSave.content !== content ||
      lastSave.expectedModifiedAt !== doc.modifiedAt
    ) {
      lastSave = {
        id: doc.id,
        content,
        expectedModifiedAt: doc.modifiedAt,
        requestId: crypto.randomUUID(),
      };
    }
    await api('/api/notes/' + encodeURIComponent(doc.id), 'PUT', {
      content,
      expectedModifiedAt: doc.modifiedAt,
      requestId: lastSave.requestId,
    });
    lastSave = undefined;
    editor.value = undefined;
    emit('saved');
  } catch (e) {
    saveError.value = String(e) + '。请核对原文后再试。';
  } finally {
    saving.value = false;
  }
}
</script>
<template>
  <section
    class="structured"
    :class="{ 'cross-directory': crossDirectory }"
    aria-label="结构化笔记"
  >
    <div class="controls">
      <input
        v-model="query"
        type="search"
        aria-label="筛选笔记属性"
        placeholder="搜索标题、标签或属性值"
      />
      <select
        v-if="mode === 'board'"
        :value="boardKey"
        @change="group = ($event.target as HTMLSelectElement).value"
        aria-label="按属性分组"
      >
        <option v-if="!columns.includes(boardKey)" :value="boardKey">
          按{{ heading(boardKey) }}分组
        </option>
        <option v-for="key in columns" :key="key" :value="key">按{{ heading(key) }}分组</option>
      </select>
      <select v-if="mode === 'calendar'" v-model="dateKey" aria-label="日历日期字段">
        <option value="">修改日期</option>
        <option v-if="dateKey && !columns.includes(dateKey)" :value="dateKey">
          {{ heading(dateKey) }}
        </option>
        <option v-for="key in columns" :key="key" :value="key">{{ heading(key) }}</option>
      </select>
      <select v-model="order" aria-label="属性排序">
        <option value="">跟随文件夹排序</option>
        <option v-if="order && !columns.includes(order)" :value="order">
          按{{ heading(order) }}排序
        </option>
        <option v-for="key in columns" :key="key" :value="key">按{{ heading(key) }}排序</option>
      </select>
      <AButton v-if="order" @click="desc = !desc">{{ desc ? '降序' : '升序' }}</AButton>
      <AButton :disabled="busy" @click="load(true)">刷新</AButton>
    </div>
    <details v-if="mode === 'table'" class="column-picker">
      <summary>显示列 · {{ shown.length }} / {{ columns.length }}</summary>
      <div class="controls">
        <label v-for="key in columns" :key="key"
          ><input type="checkbox" :checked="!hidden.includes(key)" @change="toggleColumn(key)" />
          {{ heading(key) }}</label
        >
        <AButton size="small" :disabled="!hidden.length" @click="hidden = []">全部显示</AButton>
      </div>
    </details>
    <div class="info" role="status">
      {{ crossDirectory ? '所选目录' : '当前目录' }} · {{ rows.length }} 篇匹配 · 已载入
      {{ fields.length }} / {{ notes.length }} 篇{{ crossDirectory ? '' : ' Markdown 笔记' }}
      <template v-if="busy"
        ><span> · {{ searching ? '正在搜索整个目录…' : '正在读取…' }}</span>
        <AButton type="link" @click="pause">暂停</AButton>
      </template>
      <AButton v-else-if="fields.length < notes.length" type="link" @click="load()">{{
        searching ? '继续搜索' : '加载更多'
      }}</AButton>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="!busy && !rows.length" class="empty">
      {{
        notes.length
          ? '已载入的笔记中没有匹配项'
          : '在当前目录新建 Markdown 笔记，再用「编辑属性」添加标签、状态或自定义字段。'
      }}
    </p>
    <div v-if="mode === 'table' && rows.length" class="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">笔记</th>
            <th v-if="crossDirectory && statusKeys.length" scope="col">状态</th>
            <th v-if="crossDirectory" scope="col">更新时间</th>
            <th v-for="key in otherKeys" scope="col" :key="key">{{ heading(key) }}</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.entry.id">
            <td class="note-cell">
              <button class="open" @click="emit('open', row.entry)">{{ row.title }}</button>
              <small v-if="row.error">{{ row.error }}</small>
              <span class="note-folder" v-if="crossDirectory" :title="row.entry.path">
                {{ row.entry.path.split('/').slice(0, -1).join('/') || '根目录' }}
              </span>
            </td>
            <td v-if="crossDirectory && statusKeys.length" class="note-status">
              <template v-for="key in statusKeys" :key="key">
                <span v-if="row.values.get(key)" :title="heading(key)"
                  >{{ statusKeys.length > 1 ? heading(key) + ' · ' : ''
                  }}{{ row.values.get(key) }}</span
                >
              </template>
              <span v-if="!statusKeys.some((k) => row.values.get(k))" class="unset">未设置</span>
            </td>
            <td v-if="crossDirectory" class="note-updated">
              <time
                :datetime="row.entry.updatedAt"
                :title="row.entry.updatedAt && new Date(row.entry.updatedAt).toLocaleString()"
                >{{ dateLabel(row.entry.updatedAt) }}</time
              >
            </td>
            <td v-for="key in otherKeys" class="note-value" :key="key">
              {{ row.values.get(key) || '—' }}
            </td>
            <td class="note-actions">
              <RecordActions
                v-if="crossDirectory"
                :name="row.title"
                edit-label="编辑属性"
                :disabled="editing || !!row.error"
                @edit="edit(row.entry)"
              >
                <div class="note-preview">
                  <p>{{ row.entry.path }}</p>
                  <p v-for="key in shown" :key="key">
                    {{ heading(key) }} · {{ row.values.get(key) || '—' }}
                  </p>
                </div>
              </RecordActions>
              <AButton
                v-else
                type="link"
                size="small"
                :disabled="editing || !!row.error"
                @click="edit(row.entry)"
                >编辑属性</AButton
              >
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else-if="mode === 'calendar' && rows.length">
      <div class="controls">
        <AButton @click="shiftMonth(-1)">上月</AButton>
        <input type="month" aria-label="跳转月份" :value="month" @change="selectMonth" />
        <AButton @click="shiftMonth(1)">下月</AButton>
        <AButton @click="month = localDay(new Date()).slice(0, 7)">本月</AButton>
      </div>
      <p class="info" v-if="calendar.missing">
        {{ calendar.missing }} 篇没有有效日期（YYYY-MM-DD）
      </p>
      <div class="month">
        <b v-for="day in '一二三四五六日'" :key="day">{{ day }}</b>
        <div
          v-for="cell in calendar.days"
          :key="cell.date"
          :style="cell.day === 1 ? { gridColumnStart: calendar.offset + 1 } : {}"
        >
          <small>{{ cell.day }}</small>
          <button
            v-for="row in cell.items"
            :key="row.entry.id"
            class="open"
            :title="row.title"
            @click="emit('open', row.entry)"
          >
            {{ row.title }}
          </button>
        </div>
      </div>
    </div>
    <div v-else :class="{ board: mode === 'board' }">
      <section
        v-for="[name, list] of groups"
        :key="name"
        :class="mode === 'board' ? 'lane' : 'cards'"
      >
        <h3 v-if="name">{{ name }} · {{ list.length }}</h3>
        <article v-for="row in list" :key="row.entry.id">
          <div v-if="crossDirectory" class="note-card-title">
            <button class="open" @click="emit('open', row.entry)">{{ row.title }}</button>
            <RecordActions
              :name="row.title"
              edit-label="编辑属性"
              :disabled="editing || !!row.error"
              @edit="edit(row.entry)"
            />
          </div>
          <button v-else class="open" @click="emit('open', row.entry)">{{ row.title }}</button>
          <span v-if="crossDirectory"
            >{{ dateLabel(row.entry.updatedAt) }} · {{ row.entry.path }}</span
          >
          <small v-if="row.error">{{ row.error }}</small>
          <template v-for="[key, value] in row.values" :key="key">
            <div v-if="value && key !== 'title' && (mode !== 'board' || key !== boardKey)">
              <span>{{ heading(key) }}</span> {{ value }}
            </div>
          </template>
          <AButton
            v-if="!crossDirectory"
            size="small"
            :disabled="editing || !!row.error"
            @click="edit(row.entry)"
            >编辑属性</AButton
          >
        </article>
      </section>
    </div>
    <DocumentProperties
      v-if="editor"
      :markdown="editor.content"
      :file-name="editor.relativePath"
      :saving="saving"
      :save-error="saveError"
      @close="editor = undefined"
      @apply="apply"
    />
  </section>
</template>
<style scoped>
.structured {
  padding: 16px clamp(12px, 3%, 24px);
  color: var(--text);
  font-size: 14px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.month {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  border: 1px solid var(--border);
  background: var(--border);
  gap: 1px;
}
.month b {
  background: var(--surface);
  text-align: center;
  font-weight: 500;
  padding: 6px;
}
.month div {
  min-height: 76px;
  background: var(--panel);
  padding: 4px;
}
.month small {
  color: var(--muted);
}
.month .open {
  display: block;
  width: 100%;
  padding-block: 3px;
  font-size: 12px;
}
.column-picker {
  margin-top: 10px;
  font-size: 13px;
}
.column-picker summary {
  color: var(--blue);
  cursor: pointer;
  width: fit-content;
}
.column-picker .controls {
  padding: 10px 0;
  column-gap: 16px;
}
.column-picker label {
  display: flex;
  gap: 6px;
  align-items: center;
  cursor: pointer;
}
.controls input:not([type='checkbox']),
.controls select {
  min-width: 0;
  max-width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--panel);
  color: inherit;
  font: inherit;
}
.controls input[type='search'] {
  flex: 1 0 min(100%, 210px);
}
.info,
.empty,
article span {
  color: var(--muted);
}
.info {
  font-size: 12px;
  margin: 10px 0 16px;
}
.scroll,
.board {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
th,
td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
  min-width: 108px;
  max-width: 340px;
}
th {
  background: var(--surface);
  font-weight: 500;
}
th:first-child {
  min-width: 156px;
}
.open {
  font: inherit;
  font-weight: 550;
  padding: 0;
  background: none;
  border: 0;
  color: var(--blue);
  text-align: left;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.board {
  display: flex;
  gap: 14px;
  align-items: start;
  padding-bottom: 12px;
}
.lane {
  flex: 0 0 min(274px, 90%);
  padding: 10px;
  background: var(--surface);
  border-radius: 10px;
}
.lane h3 {
  margin: 2px 4px 10px;
  font-size: 14px;
}
.cards {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
}
article {
  padding: 15px;
  display: grid;
  align-content: start;
  justify-items: start;
  gap: 10px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 9px;
  min-width: 0;
}
.lane article + article {
  margin-top: 10px;
}
article div {
  font-size: 13px;
}
small,
[role='alert'] {
  display: block;
  color: var(--ui-danger-text);
}

.cross-directory {
  padding: var(--ui-gap) 0 0;
  container: cross-notes / inline-size;
}
.cross-directory .controls :is(input:not([type='checkbox']), select) {
  border-color: var(--ui-field-line);
  min-height: var(--ui-control);
  background: var(--surface);
  border-radius: var(--ui-radius);
}
.cross-directory .controls input[type='search'] {
  flex: 1 1 210px;
}
.cross-directory .column-picker {
  padding: 0;
  border: 0;
  background: none;
  margin: var(--ui-gap) 0 0;
}
.cross-directory .column-picker summary {
  padding-block: 4px;
}
.cross-directory .info {
  margin: 4px 0 10px;
  font-size: var(--ui-caption);
}
.cross-directory .scroll {
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  overscroll-behavior-x: contain;
}
.cross-directory table {
  border-collapse: separate;
  border-spacing: 0;
}
.cross-directory .note-folder {
  display: block;
  font-size: var(--ui-caption);
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cross-directory .note-updated {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--muted);
}
.cross-directory .note-status span {
  display: inline-block;
  padding: 2px 7px;
  color: var(--blue);
  background: var(--blue-soft);
  border-radius: var(--ui-radius);
  font-size: var(--ui-caption);
}
.cross-directory .note-status .unset {
  color: var(--muted);
  background: var(--surface);
}
.cross-directory :is(th, td) {
  padding: 8px 10px;
  min-width: 110px;
}
.cross-directory tr:last-child td {
  border-bottom: 0;
}
.cross-directory .note-cell,
.cross-directory th:first-child {
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: 180px;
  max-width: 250px;
  box-shadow: 1px 0 var(--border);
}
.cross-directory td:is(.note-cell, .note-actions) {
  background: var(--panel);
}
.cross-directory .note-actions,
.cross-directory th:last-child {
  position: sticky;
  right: 0;
  z-index: 1;
  min-width: calc(var(--ui-control) + 16px);
  width: calc(var(--ui-control) + 16px);
  box-shadow: -1px 0 var(--border);
  text-align: center;
  padding-inline: 6px;
}
.cross-directory .open {
  min-width: 0;
  min-height: 0;
  display: block;
  line-height: 1.45;
  font-weight: 550;
}
.cross-directory tbody tr:hover td {
  background: var(--surface);
}
.note-preview {
  max-height: 34dvh;
  overflow: auto;
  overflow-wrap: anywhere;
  color: var(--muted);
  font-size: var(--ui-body);
}
.note-preview p {
  margin: 0 0 6px;
}
.cross-directory .note-card-title {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
@container cross-notes (max-width:620px) {
  .cross-directory .controls input[type='search'] {
    flex-basis: 100%;
  }
  .cross-directory .controls select {
    flex: 1 1 128px;
  }
  .cross-directory .controls :is(input:not([type='checkbox']), select) {
    font-size: 16px;
  }
  .cross-directory .scroll {
    overflow: visible;
  }
  .cross-directory table,
  .cross-directory tbody {
    display: block;
    min-width: 0;
  }
  .cross-directory thead,
  .cross-directory .note-value {
    display: none;
  }
  .cross-directory tbody tr {
    display: grid;
    align-items: center;
    grid-template-columns: auto minmax(0, 1fr) var(--ui-control);
    gap: 6px 10px;
    border-bottom: 1px solid var(--border);
    padding: 10px;
  }
  .cross-directory tbody tr:last-child {
    border: none;
  }
  .cross-directory .scroll tbody tr td {
    position: static;
    height: auto;
    min-width: 0;
    max-width: none;
    width: auto;
    border: none;
    padding: 0;
    box-shadow: none;
  }
  .cross-directory .note-cell {
    grid-column: 1/3;
    grid-row: 1;
  }
  .cross-directory .note-actions {
    grid-column: 3;
    grid-row: 1/3;
  }
  .cross-directory .note-status {
    grid-row: 2;
    grid-column: 1;
  }
  .cross-directory .scroll tbody tr td.note-status {
    max-width: 100px;
  }
  .cross-directory .note-updated {
    grid-row: 2;
    grid-column: 1/3;
    font-size: var(--ui-caption);
  }
  .cross-directory .note-status + .note-updated {
    grid-column: 2;
  }
  .cross-directory .note-cell .open {
    padding: 2px 0;
  }
  .cross-directory .note-folder {
    margin-top: 2px;
  }
  .cross-directory .scroll tr:hover td {
    background: none;
  }
}
</style>
