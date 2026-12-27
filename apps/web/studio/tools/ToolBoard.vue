<script setup lang="ts">
import { computed, ref, nextTick, watch } from 'vue';
import { api, ApiError } from '../../api';
import Icon from '../../components/Icon.vue';
import { enumValues, numericKinds, validateCell, validDate } from '../../../../shared/mini-fields';
import type { MiniRow, MiniField } from '../../../../shared/studio';
import type { RecordChange, RecordResult, ToolData } from '../../../../shared/personal-tools';
import {
  formatValue,
  report,
  previousRange,
  monthRange,
  contributors,
  type Drill,
  type Point,
} from './statistics';
import ToolChart from './ToolChart.vue';
import ToolNamedViews from './ToolNamedViews.vue';
import type { ToolViewConfig } from '../../../../shared/tool-presentation';
import { reconcileRecord, type CellDispute } from './record-merge';
import BatchRecords from '../BatchRecords.vue';
import BatchUndo from '../BatchUndo.vue';
import { fillRows, type BatchFill } from '../../../../shared/mini-batch';
import './tool-board.css';

const props = defineProps<{ data: ToolData; preview?: boolean; viewId?: string }>();
const emit = defineEmits<{
  refresh: [];
  flow: [id: string];
  'select-view': [viewId?: string, replace?: boolean];
}>();
const namedViews = ref<InstanceType<typeof ToolNamedViews>>();
const relative = ref<ToolViewConfig['relative']>('指定日期');
const profile = computed(() => props.data.profile);
const fields = computed(() => props.data.fields);
const primary = computed(
  () => fields.value.find((f) => f.name === profile.value.primary) ?? fields.value[0],
);
const order = computed(() => [primary.value, ...fields.value.filter((f) => f !== primary.value)]);
const options = computed(() => fields.value.filter((f) => f.kind === '枚举'));
const dates = computed(() => fields.value.filter((f) => f.kind === '日期'));
const query = ref(''),
  selected = ref<Record<string, string>>({}),
  dateKey = ref(dates.value[0]?.id || ''),
  start = ref(''),
  end = ref(''),
  sort = ref(''),
  desc = ref(true),
  page = ref(1),
  filtersOpen = ref(false);
const layout = ref(profile.value.layout);
watch(
  () => profile.value.layout,
  (value) => (layout.value = value),
);
const size = 12;
const source = computed(() => props.data.rows);
const pane = ref<'records' | 'stats'>(props.preview ? 'stats' : 'records');
const compare = ref(false),
  drill = ref<Drill>(),
  listHost = ref<HTMLElement>();
const preferenceKey =
  !props.preview && props.data.scope
    ? 'dooknow.tool-view:' + JSON.stringify([props.data.scope, props.data.id, props.data.table])
    : '';
if (preferenceKey) {
  try {
    const state = JSON.parse(sessionStorage.getItem(preferenceKey) || 'null');
    if (state) {
      if (typeof state.query === 'string') query.value = state.query;
      if (state.layout === '卡片' || state.layout === '表格') layout.value = state.layout;
      if (state.pane === 'stats' && profile.value.charts.length) pane.value = state.pane;
      if (fields.value.some((f) => f.id === state.sort)) sort.value = state.sort;
      desc.value = state.desc !== false;
      for (const f of options.value) {
        const v = state.filters?.[f.id];
        if (enumValues(f).includes(v)) selected.value[f.id] = v;
      }
      if (dates.value.some((f) => f.id === state.date)) {
        dateKey.value = state.date;
        if (typeof state.start === 'string' && validDate(state.start)) start.value = state.start;
        if (typeof state.end === 'string' && validDate(state.end)) end.value = state.end;
        compare.value = state.compare === true;
        if (state.relative === '本月' || state.relative === '上月') {
          relative.value = state.relative;
          [start.value, end.value] = monthRange(relative.value === '本月' ? 0 : -1);
        }
      }
      if (Number.isSafeInteger(state.page) && state.page > 0) page.value = state.page;
      const item = state.drill;
      if (
        item &&
        Number.isInteger(item.chartIndex) &&
        profile.value.charts[item.chartIndex]?.title === item.title &&
        typeof item.label === 'string' &&
        Array.isArray(item.keys) &&
        item.keys.every((k: unknown) => typeof k === 'string')
      )
        drill.value = item;
    }
  } catch {
    /* The current tab may not support session storage. */
  }
}
const previous = computed(() =>
  compare.value ? previousRange(start.value, end.value) : undefined,
);
function useMonth(offset: number) {
  relative.value = offset === 0 ? '本月' : '上月';
  [start.value, end.value] = monthRange(offset);
  compare.value = true;
}
const baseRows = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  const filters = Object.entries(selected.value).filter(([, value]) => !!value);
  return source.value.filter(
    (row) =>
      (!term || Object.values(row.cells).some((v) => v.toLocaleLowerCase().includes(term))) &&
      filters.every(([id, v]) => row.cells[id] === v),
  );
});
function inRange(from: string, to: string) {
  if (!from && !to) return baseRows.value;
  return baseRows.value.filter((row) => {
    const day = row.cells[dateKey.value];
    return day && (!from || day >= from) && (!to || day <= to);
  });
}
const filtered = computed(() => inRange(start.value, end.value));
const priorRows = computed(() =>
  previous.value ? inRange(previous.value[0], previous.value[1]) : [],
);
const detail = computed(() => drill.value && profile.value.charts[drill.value.chartIndex]);
const listRows = computed(() => {
  const list =
    detail.value && drill.value
      ? contributors(fields.value, filtered.value, detail.value, drill.value.keys)
      : filtered.value.slice();
  const field = fields.value.find((f) => f.id === sort.value);
  if (!field) return desc.value ? list.reverse() : list;
  return list.sort((a, b) => {
    const aVal = a.cells[field.id],
      bVal = b.cells[field.id];
    if (!aVal || !bVal) return Number(!aVal) - Number(!bVal);
    const diff = numericKinds.has(field.kind)
      ? Number(aVal) - Number(bVal)
      : aVal.localeCompare(bVal, 'zh-CN', { numeric: true });
    return desc.value ? -diff : diff;
  });
});
async function showDetail(index: number, point: Point) {
  drill.value = { chartIndex: index, keys: point.keys, label: point.label };
  pane.value = 'records';
  page.value = 1;
  await nextTick();
  listHost.value?.focus({ preventScroll: true });
  listHost.value?.scrollIntoView({ block: 'nearest' });
}
const pages = computed(() => Math.max(1, Math.ceil(listRows.value.length / size)));
const visible = computed(() => listRows.value.slice((page.value - 1) * size, page.value * size));
const filterCount = computed(
  () => Object.values(selected.value).filter(Boolean).length + Number(!!(start.value || end.value)),
);
const narrowing = computed(() => !!(query.value.trim() || filterCount.value));
watch(
  [query, selected, dateKey, start, end, sort, desc, drill],
  () => {
    page.value = 1;
  },
  { deep: true },
);
watch(pages, (n) => (page.value = Math.min(page.value, n)), { immediate: true });
watch(
  [query, selected, dateKey, start, end, sort, desc, layout, pane, page, compare, drill, relative],
  () => {
    if (!preferenceKey) return;
    try {
      sessionStorage.setItem(
        preferenceKey,
        JSON.stringify({
          query: query.value,
          filters: selected.value,
          date: dateKey.value,
          start: start.value,
          end: end.value,
          sort: sort.value,
          desc: desc.value,
          layout: layout.value,
          pane: pane.value,
          page: page.value,
          compare: compare.value,
          relative: relative.value,
          drill: drill.value && { ...drill.value, title: detail.value?.title },
        }),
      );
    } catch {
      /* Preferences are optional. */
    }
  },
  { deep: true },
);
function reset() {
  relative.value = '指定日期';
  query.value = '';
  selected.value = {};
  start.value = '';
  end.value = '';
  sort.value = '';
  desc.value = true;
  page.value = 1;
  compare.value = false;
  drill.value = undefined;
}
function clearPreferences() {
  reset();
  dateKey.value = dates.value[0]?.id || '';
  pane.value = 'records';
  layout.value = profile.value.layout;
  filtersOpen.value = false;
}
const currentView = computed<ToolViewConfig>(() => ({
  query: query.value,
  filters: Object.fromEntries(Object.entries(selected.value).filter(([, v]) => !!v)),
  date: dateKey.value,
  start: start.value,
  end: end.value,
  relative: relative.value,
  compare: compare.value,
  sort: sort.value,
  desc: desc.value,
  layout: layout.value,
  pane: pane.value,
}));
function applyView(config?: ToolViewConfig) {
  clearPreferences();
  if (!config) return;
  query.value = config.query;
  selected.value = { ...config.filters };
  dateKey.value = config.date || dates.value[0]?.id || '';
  if (config.relative === '指定日期') {
    start.value = config.start;
    end.value = config.end;
  } else useMonth(config.relative === '本月' ? 0 : -1);
  compare.value = config.compare;
  sort.value = config.sort;
  desc.value = config.desc;
  layout.value = config.layout;
  pane.value = config.pane;
}
const metrics = computed(() =>
  profile.value.metrics.map((m) => {
    const now = report(fields.value, filtered.value, m);
    const prior = previous.value ? report(fields.value, priorRows.value, m) : undefined;
    return { ...m, number: now.total, count: now.count, prior: prior?.total };
  }),
);
type Mode = 'view' | 'create' | 'update' | 'delete';
const dialog = ref<HTMLDialogElement>();
const mode = ref<Mode>();
const recordId = ref(''),
  cells = ref<Record<string, string>>({}),
  initial = ref('');
const busy = ref(false),
  error = ref(''),
  status = ref(''),
  stale = ref(false);
const blockedEvent = ref('');
const batchOpen = ref(false);
async function applyBatch(change: BatchFill) {
  if (busy.value || props.preview || !batchOpen.value) throw Error('请重新核对操作范围。');
  const data = props.data;
  const result = fillRows(data.rows, data.fields, change, true);
  busy.value = true;
  try {
    const response = await api<{ studioVersion: number; count: number }>(
      '/api/studio/tools/' + encodeURIComponent(data.id) + '/batch',
      'POST',
      {
        scope: data.scope,
        version: data.version,
        studioVersion: data.studioVersion,
        ...change,
      },
    );
    data.rows = result.rows;
    data.studioVersion = response.studioVersion;
    status.value = '已批量修改 ' + response.count + ' 条记录';
  } finally {
    busy.value = false;
  }
}
const disputes = ref<CellDispute[]>([]);
const mergeNotice = ref('');
const comparison = ref<HTMLElement>();
function decide(item: CellDispute, value: string) {
  cells.value[item.id] = value;
  disputes.value = disputes.value.filter((d) => d.id !== item.id);
  if (!disputes.value.length) mergeNotice.value = '已完成逐项选择。请核对下方字段，确认后再保存。';
}
async function compareLatest() {
  const action = mode.value;
  if ((action !== 'create' && action !== 'update') || busy.value || !stale.value) return;
  busy.value = true;
  mergeNotice.value = '';
  try {
    const fresh = await api<ToolData>('/api/studio/tools/' + encodeURIComponent(props.data.id));
    const result = reconcileRecord(
      props.data,
      fresh,
      action,
      recordId.value,
      JSON.parse(initial.value),
      cells.value,
    );
    if (fresh.studioVersion === props.data.studioVersion)
      throw Error('当前版本未变化，请先核对错误原因。本页未重新提交。');
    Object.assign(props.data, fresh);
    cells.value = result.merged;
    initial.value = JSON.stringify(result.baseline);
    disputes.value = result.disputes;
    mergeNotice.value = [
      '已读取最新记录。本页输入已保留，未提交。',
      result.pulled.length ? '已同步服务器修改的字段「' + result.pulled.join('、') + '」。' : '',
      result.disputes.length ? '请逐项选择保留内容。' : '请核对后再保存。',
    ].join('');
    stale.value = false;
    error.value = '';
    await nextTick();
    comparison.value?.scrollIntoView({ block: 'nearest' });
  } catch (e) {
    error.value = (e as Error).message + ' 原输入仍保留在表单内。';
  } finally {
    busy.value = false;
  }
}
function openBlockingFlow() {
  const id = blockedEvent.value;
  if (!id) return;
  close();
  emit('flow', id);
}
const editing = computed(() => mode.value === 'create' || mode.value === 'update');
const changed = computed(() => editing.value && JSON.stringify(cells.value) !== initial.value);
const title = (row: MiniRow) => row.cells[primary.value.id] || '未填写标题';
const heading = computed(
  () =>
    ({ view: '记录详情', update: '编辑记录', delete: '删除记录', create: '新增记录' })[
      mode.value || 'view'
    ],
);
function requestLeave() {
  if (namedViews.value && !namedViews.value.requestLeave()) return false;
  return (
    !busy.value && (!(batchOpen.value || changed.value) || confirm('放弃尚未保存的记录修改？'))
  );
}
defineExpose({
  requestLeave,
  hasUnsavedChanges: () => busy.value || batchOpen.value || changed.value || !!namedViews.value?.hasUnsavedChanges(),
});
function close() {
  if (!requestLeave()) return;
  dialog.value?.close();
  mode.value = undefined;
  error.value = '';
  stale.value = false;
  blockedEvent.value = '';
}
async function show(next: Mode, row?: MiniRow) {
  if (busy.value) return;
  disputes.value = [];
  mergeNotice.value = '';
  error.value = '';
  status.value = '';
  stale.value = false;
  blockedEvent.value = '';
  if (row || next === 'create') {
    recordId.value = row?.id ?? crypto.randomUUID();
    cells.value = Object.fromEntries(
      fields.value.map((f) => [f.id, row?.cells[f.id] ?? f.initial]),
    );
    initial.value = JSON.stringify(cells.value);
  }
  mode.value = next;
  await nextTick();
  if (!dialog.value?.open) dialog.value?.showModal();
  if (editing.value) dialog.value?.querySelector<HTMLElement>('input,select,textarea')?.focus();
}
function inputType(f: MiniField) {
  return numericKinds.has(f.kind)
    ? 'number'
    : f.kind === '日期'
      ? 'date'
      : f.kind === '网址'
        ? 'url'
        : 'text';
}
const valueOf = (event: Event) => (event.target as HTMLInputElement).value;
function display(row: MiniRow, f: MiniField) {
  const v = row.cells[f.id];
  if (!v) return '—';
  return f.kind === '进度' ? v + '%' : f.kind === '评分' ? v + ' / 5' : v;
}
async function save() {
  if (!mode.value || mode.value === 'view' || busy.value || stale.value || disputes.value.length)
    return;
  error.value = '';
  const id = recordId.value;
  const change: RecordChange =
    mode.value === 'delete'
      ? { action: 'delete', id }
      : { action: mode.value, id, values: { ...cells.value } };
  if (change.action !== 'delete') {
    for (const f of fields.value) {
      const v = cells.value[f.id];
      const issue = validateCell(f, v);
      if (issue || (change.action === 'create' && v.length > 4096)) {
        error.value = f.name + ' · ' + (issue || '最多 4096 字符');
        return;
      }
    }
    if (!Object.values(cells.value).some((v) => v.trim())) {
      error.value = '请填写至少一项内容';
      return;
    }
  }
  busy.value = true;
  try {
    const { scope, version, studioVersion } = props.data;
    const result: RecordResult = props.preview
      ? {
          studioVersion,
          row: change.action === 'delete' ? undefined : { id, cells: change.values },
        }
      : await api('/api/studio/tools/' + props.data.id + '/records', 'POST', {
          ...change,
          scope,
          version,
          studioVersion,
        });
    const rows = props.data.rows;
    const index = rows.findIndex((r) => r.id === id);
    if (change.action === 'create' && result.row) {
      rows.push(result.row);
      reset();
      pane.value = 'records';
    } else if (change.action === 'update' && result.row && index >= 0)
      rows.splice(index, 1, result.row);
    else if (change.action === 'delete' && index >= 0) rows.splice(index, 1);
    props.data.studioVersion = result.studioVersion;
    status.value =
      (props.preview ? '仅预览 · ' : '') +
      { create: '已新增记录', update: '已更新记录', delete: '已删除记录' }[change.action] +
      (result.queued ? '，有 ' + result.queued + ' 个步骤待确认' : '');
    dialog.value?.close();
    mode.value = undefined;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    mergeNotice.value = '';
    stale.value = e instanceof ApiError && [404, 409].includes(e.status);
    if (e instanceof ApiError && typeof e.data.flowEvent === 'string')
      blockedEvent.value = e.data.flowEvent;
  } finally {
    busy.value = false;
  }
}
function reload() {
  if (!requestLeave()) return;
  dialog.value?.close();
  mode.value = undefined;
  emit('refresh');
}
</script>
<template>
  <div
    class="tool-board"
    :data-theme-color="profile.theme"
    :class="{ 'demo-board': preview }"
    :data-pane="pane"
  >
    <div v-if="preview" class="tool-trial-label">
      <strong>试用</strong><span>示例记录 · 不会写入知识库</span>
    </div>
    <header class="tool-identity">
      <div class="tool-mark"><Icon :name="profile.icon" :size="25" /></div>
      <div class="tool-name">
        <h2>{{ data.title }}</h2>
        <p v-if="profile.description">{{ profile.description }}</p>
      </div>
      <button type="button" class="tool-primary" @click="show('create')">
        <Icon name="plus" :size="17" />新增记录
      </button>
    </header>
    <ToolNamedViews
      v-if="!preview"
      ref="namedViews"
      :view-id="viewId"
      :data="data"
      :current="currentView"
      :disabled="busy || !!mode || batchOpen"
      @apply="applyView"
      @select="(view, replace) => emit('select-view', view, replace)"
    />
    <section class="tool-controls" aria-label="查询与筛选">
      <div class="tool-panes" role="group" aria-label="工具页面">
        <button type="button" :aria-pressed="pane === 'records'" @click="pane = 'records'">
          记录
        </button>
        <button type="button" :aria-pressed="pane === 'stats'" @click="pane = 'stats'">统计</button>
      </div>
      <div class="tool-actions">
        <h3>
          <span>记录</span><small>{{ filtered.length }} / {{ source.length }}</small>
        </h3>
        <label class="tool-search"
          ><Icon name="search" :size="16" /><input
            v-model="query"
            type="search"
            placeholder="搜索全部字段"
            aria-label="搜索记录"
        /></label>
        <button type="button" @click="filtersOpen = !filtersOpen" :aria-expanded="filtersOpen">
          <Icon name="filter" :size="16" />筛选排序{{ filterCount ? ' · ' + filterCount : '' }}
        </button>
        <div class="layout-choice">
          <button
            v-for="v in ['表格', '卡片'] as const"
            :key="v"
            type="button"
            :title="v"
            :aria-label="v + '视图'"
            :aria-pressed="layout === v"
            @click="layout = v"
          >
            <Icon :name="v === '表格' ? 'table' : 'apps'" :size="16" />
          </button>
        </div>
      </div>
      <div v-if="filtersOpen" class="tool-filters">
        <label v-for="f in options" :key="f.id"
          >{{ f.name
          }}<select v-model="selected[f.id]" :aria-label="'按' + f.name + '筛选'">
            <option :value="undefined">全部</option>
            <option v-for="v in enumValues(f)" :key="v">{{ v }}</option>
          </select></label
        >
        <template v-if="dates.length">
          <label v-if="dates.length > 1"
            >日期字段<select v-model="dateKey">
              <option v-for="f in dates" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select></label
          >
          <label>开始日期<input v-model="start" @input="relative = '指定日期'" type="date" :max="end || undefined" /></label>
          <label>结束日期<input v-model="end" @input="relative = '指定日期'" type="date" :min="start || undefined" /></label>
          <div class="period-tools">
            <button type="button" @click="useMonth(0)">本月</button>
            <button type="button" @click="useMonth(-1)">上月</button>
            <label
              ><input
                type="checkbox"
                v-model="compare"
                :disabled="!previousRange(start, end)"
              />对比上期</label
            >
          </div>
        </template>
        <label
          >排序字段<select v-model="sort">
            <option value="">添加顺序</option>
            <option v-for="f in fields" :key="f.id" :value="f.id">{{ f.name }}</option>
          </select></label
        >
        <button type="button" @click="desc = !desc">{{ desc ? '降序' : '升序' }}</button>
        <button type="button" @click="reset">重置</button>
        <button v-if="!preview" type="button" @click="clearPreferences">恢复默认视图</button>
      </div>
      <p role="status" v-if="status">{{ status }}</p>
      <p v-if="start && end && start > end" role="alert">结束日期不能早于开始日期。</p>
      <div v-if="narrowing" class="tool-summary">
        <span v-if="dateKey && (start || end)"
          >{{ dates.find((f) => f.id === dateKey)?.name }} · {{ start || '起始' }} 至
          {{ end || '不限' }}
        </span>
        <span v-if="previous">对比 {{ previous[0] }} 至 {{ previous[1] }}</span>
        图表和指标已按筛选结果更新 <button type="button" @click="reset">清除筛选</button>
      </div>
    </section>
    <section class="tool-kpis" aria-label="数据概览">
      <article>
        <span>{{ narrowing ? '匹配记录' : '全部记录' }}</span>
        <div>
          <b>{{ formatValue(filtered.length) }}</b
          ><small>条</small>
        </div>
        <small v-if="previous">上期 {{ formatValue(priorRows.length) }} 条</small>
      </article>
      <article
        v-for="(m, i) in metrics"
        :key="i"
        :title="m.where ? m.where.field + ' = ' + m.where.equals : m.operation + ' ' + m.value"
      >
        <span>{{ m.title }}</span>
        <div>
          <b>{{ formatValue(m.number) }}</b
          ><small v-if="m.number !== null">{{ m.unit }}</small>
        </div>
        <small v-if="previous"
          >上期 {{ formatValue(m.prior ?? null) }}{{ m.prior != null ? m.unit : '' }}</small
        >
      </article>
    </section>
    <div
      v-if="profile.charts.length"
      class="tool-charts"
      :class="{ 'charts-below': !source.length }"
    >
      <ToolChart
        v-for="(chart, i) in profile.charts"
        :key="i"
        :chart="chart"
        @detail="(point) => showDetail(i, point)"
        :fields="fields"
        :rows="filtered"
        :prior="previous ? priorRows : undefined"
      />
    </div>
    <section class="tool-records" aria-label="记录管理" ref="listHost" tabindex="-1">
      <div v-if="!preview && listRows.length" class="record-batch-button">
        <button type="button" :disabled="busy" @click="batchOpen = true">批量编辑与查重</button>
      </div>
      <BatchUndo
        v-if="!preview"
        :scope="data.scope"
        :table="data.table"
        :revision="data.studioVersion"
        :fields="fields"
        :tool="{ id: data.id, version: data.version }"
        :disabled="!!(busy || mode || batchOpen || namedViews?.hasUnsavedChanges())"
        @pending="busy = $event"
        @refresh="emit('refresh')"
      />
      <div class="tool-drill" v-if="drill && detail" role="status">
        <span>{{ detail.title }} · {{ drill.label }} · {{ listRows.length }} 条</span>
        <button type="button" @click="drill = undefined">退出明细</button>
      </div>
      <div v-if="!visible.length" class="tool-empty">
        <Icon :name="source.length ? 'search' : 'table'" :size="28" />
        <strong>{{ source.length ? '没有匹配的记录' : '添加第一条记录' }}</strong>
        <p>
          {{
            source.length
              ? '试试其他关键词或清除筛选条件。'
              : '保存后，这里的统计图表会随数据更新。'
          }}
        </p>
        <button type="button" @click="source.length ? reset() : show('create')">
          {{ source.length ? '清除所有条件' : '立即添加' }}
        </button>
      </div>
      <div v-else-if="layout === '表格'" class="tool-table" tabindex="0">
        <table>
          <thead>
            <tr>
              <th
                v-for="f in order"
                :key="f.id"
                :aria-sort="sort === f.id ? (desc ? 'descending' : 'ascending') : 'none'"
              >
                <button
                  type="button"
                  @click="
                    desc = sort === f.id ? !desc : false;
                    sort = f.id;
                  "
                >
                  {{ f.name }}{{ sort === f.id ? (desc ? ' ↓' : ' ↑') : '' }}
                </button>
              </th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in visible" :key="row.id">
              <td v-for="(f, i) in order" :key="f.id" :data-label="f.name">
                <button v-if="i === 0" type="button" class="tool-link" @click="show('view', row)">
                  {{ title(row) }}
                </button>
                <span v-else :class="{ 'tool-tag': f.kind === '枚举' && row.cells[f.id] }">{{
                  display(row, f)
                }}</span>
              </td>
              <td class="row-options">
                <button type="button" @click="show('update', row)">编辑</button
                ><button
                  v-if="!data.partial"
                  type="button"
                  class="remove"
                  @click="show('delete', row)"
                >
                  删除
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else class="tool-cards">
        <article v-for="row in visible" :key="row.id">
          <button type="button" class="tool-link" @click="show('view', row)">
            {{ title(row) }}
          </button>
          <dl>
            <template v-for="f in order.slice(1, 5)" :key="f.id"
              ><dt>{{ f.name }}</dt>
              <dd>{{ display(row, f) }}</dd></template
            >
          </dl>
          <div class="row-options">
            <button type="button" @click="show('view', row)">详情</button
            ><button type="button" @click="show('update', row)">编辑</button
            ><button v-if="!data.partial" class="remove" type="button" @click="show('delete', row)">
              删除
            </button>
          </div>
        </article>
      </div>
      <p v-if="data.partial">该表还有未展示字段。删除整行请在 Mini 数据库核对。</p>
      <div v-if="pages > 1" class="tool-pages">
        <button type="button" :disabled="page === 1" @click="page--">上一页</button>{{ page }} /
        {{ pages }}<button type="button" :disabled="page === pages" @click="page++">下一页</button>
      </div>
    </section>
    <BatchRecords
      v-if="batchOpen && !preview"
      tool
      :rows="listRows"
      :page-ids="visible.map(row=>row.id)"
      :fields="fields"
      :references="data.references ?? {}"
      :submit="applyBatch"
      @close="batchOpen = false"
    />
    <dialog
      v-if="mode"
      class="tool-dialog"
      ref="dialog"
      aria-labelledby="record-heading"
      @keydown.stop
      @cancel.prevent="close"
    >
      <form @submit.prevent="mode !== 'view' && save()">
        <header>
          <h3 id="record-heading">{{ heading }}</h3>
          <button type="button" aria-label="关闭记录" @click="close" :disabled="busy">
            <Icon name="close" :size="17" />
          </button>
        </header>
        <div class="tool-dialog-body">
          <p v-if="preview" class="tool-trial-label">试用 · 修改只在当前预览中生效</p>
          <p v-if="mode === 'delete'">
            确认删除「{{ cells[primary.id] || '未填写标题' }}」？{{
              preview ? '只影响当前示例。' : '这会同时移除 Mini 数据库中的对应记录。'
            }}
          </p>
          <dl v-else-if="mode === 'view'">
            <template v-for="f in order" :key="f.id"
              ><dt>{{ f.name }}</dt>
              <dd>{{ cells[f.id] || '—' }}</dd></template
            >
          </dl>
          <div v-else>
            <div v-if="mergeNotice" class="tool-comparison" ref="comparison">
              <p role="status">{{ mergeNotice }}</p>
              <div v-for="item in disputes" class="tool-diff" :key="item.id">
                <strong>{{ item.name }}</strong>
                <details>
                  <summary>原始值</summary>
                  <p>{{ item.base || '（空）' }}</p>
                </details>
                <div class="tool-sides">
                  <div>
                    <p>{{ item.mine || '（空）' }}</p>
                    <button type="button" @click="decide(item, item.mine)">保留本页</button>
                  </div>
                  <div>
                    <p>{{ item.server || '（空）' }}</p>
                    <button type="button" @click="decide(item, item.server)">采用服务器</button>
                  </div>
                </div>
              </div>
            </div>
            <fieldset class="tool-entry" :disabled="busy || !!disputes.length">
              <label v-for="f in fields" :key="f.id" :class="{ long: f.kind === '文本' }">
                <span>{{ f.name }}<i v-if="f.required" aria-hidden="true"> *</i></span>
                <select
                  v-if="f.kind === '枚举'"
                  v-model="cells[f.id]"
                  :required="f.required"
                  :aria-label="f.name"
                >
                  <option value="">请选择</option>
                  <option v-for="value in enumValues(f)" :key="value">{{ value }}</option>
                </select>
                <textarea
                  v-else-if="f.kind === '文本' && f !== primary"
                  v-model="cells[f.id]"
                  :aria-label="f.name"
                  :required="f.required"
                  :maxlength="mode === 'create' ? 4096 : 16384"
                  rows="2"
                ></textarea>
                <input
                  v-else
                  :type="inputType(f)"
                  :value="cells[f.id]"
                  @input="cells[f.id] = valueOf($event)"
                  :aria-label="f.name"
                  :required="f.required"
                  :min="f.kind === '评分' ? 1 : f.kind === '进度' ? 0 : undefined"
                  :max="f.kind === '评分' ? 5 : f.kind === '进度' ? 100 : undefined"
                  :step="f.kind === '评分' ? 1 : 'any'"
                  :maxlength="mode === 'create' ? 4096 : 16384"
                  :placeholder="
                    f.kind === '评分' ? '1 至 5' : f.kind === '进度' ? '0 至 100' : undefined
                  "
                />
              </label>
            </fieldset>
          </div>
          <p role="alert" v-if="error">{{ error }}</p>
        </div>
        <footer>
          <button type="button" :disabled="busy" @click="close">
            {{ mode === 'view' ? '关闭' : '取消' }}
          </button>
          <button type="button" class="tool-primary" v-if="blockedEvent" @click="openBlockingFlow">
            查看对应流程
          </button>
          <template v-else-if="stale">
            <button
              v-if="editing"
              type="button"
              :disabled="busy"
              class="tool-primary"
              @click="compareLatest"
            >
              {{ busy ? '正在读取…' : '核对最新记录' }}
            </button>
            <button type="button" :disabled="busy" @click="reload">重新载入</button>
          </template>
          <button
            type="button"
            class="tool-primary"
            v-else-if="mode === 'view'"
            @click="show('update')"
          >
            编辑记录
          </button>
          <button
            v-else
            :class="mode === 'delete' ? 'tool-danger' : 'tool-primary'"
            type="submit"
            :disabled="busy || !!disputes.length"
          >
            {{ busy ? '正在保存…' : mode === 'delete' ? '确认删除' : '保存记录' }}
          </button>
        </footer>
      </form>
    </dialog>
  </div>
</template>
