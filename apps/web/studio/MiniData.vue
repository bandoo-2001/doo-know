<script setup lang="ts">
import PageState from '../components/PageState.vue';
import MiniNameDialog from './MiniNameDialog.vue';
import MiniCellText from './MiniCellText.vue';
import BatchRecords from './BatchRecords.vue';
import BatchUndo from './BatchUndo.vue';
import { canFill, countRowReferences, type BatchFill } from '../../../shared/mini-batch';
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import Icon from '../components/Icon.vue';
import { pageable, queryTable, miniPageSize, type MiniResult } from '../../../shared/mini-query';
import { api } from '../api';
import {
  removalImpact,
  studioLimit,
  studioUsage,
  type StudioDependencies,
} from '../../../shared/studio-integrity';
import RecordActions from './RecordActions.vue';
import {
  fieldKinds,
  studioSchema,
  type Studio,
  type DeferredTables,
  type MiniField,
  type MiniRow,
  type MiniTable,
  type MiniView,
} from '../../../shared/studio';
import { formulaNames, numericKinds, miniTableIssue } from '../../../shared/mini-fields';
import {
  defaultView,
  displayCell,
  download,
  enumValues,
  evaluate,
  exportData,
  importRows,
  jsonMatrix,
  miniLinks,
  miniMarker,
  viewKey,
  miniReferences,
  miniTransferJson,
  prepareMiniTransfer,
  newField,
  newTable,
  readMatrix,
  summary,
  uuid,
  validateCell,
  changeField,
  orderedRows,
  monthGrid,
  currentMonth,
  changeMonth,
  validDate,
} from './mini';

type MiniLocation = { database?: string; table?: string; savedView?: string };
const props = defineProps<{
  data: Studio;
  deferred?: DeferredTables;
  hydrate?: (table?: string) => Promise<void>;
  version?: number;
  dirty?: boolean;
  scope: string;
  links: { id: string; title: string }[];
  files: string[];
  saving?: boolean;
  location?: MiniLocation;
}>();
const emit = defineEmits<{
  save: [];
  refresh: [];
  design: [id: string];
  link: [id: string];
  locate: [next: MiniLocation & { database: string }, replace?: boolean];
}>();
const lastTableKey = () => 'dooknow.mini.selection:' + props.scope;
function selection() {
  try {
    const saved = JSON.parse(localStorage.getItem(lastTableKey()) || 'null');
    const database = props.data.databases.find((d) => d.id === saved?.database);
    const selected = database?.tables.find((t) => t.id === saved?.table);
    if (database && selected) return { database: database.id, table: selected.id };
  } catch {
    /* Keep the initial selection in this session when storage is unavailable. */
  }
  return { database: '', table: '' };
}
const dbId = ref(''),
  tableId = ref(''),
  savedViewId = ref(''),
  unavailable = ref(''),
  message = ref(''),
  field = ref(newField('')),
  edit = ref<MiniRow>(),
  view = ref(defaultView()),
  limit = ref(50),
  groupLimit = ref(24);
const pending = ref<MiniRow[]>([]),
  transfer = ref<ReturnType<typeof prepareMiniTransfer>>(),
  undoGuards = ref(false),
  reading = ref(false);
const naming = ref<InstanceType<typeof MiniNameDialog>>();
const batchOpen = ref(false);
const batchBusy = ref(false);
const rowForm = ref<HTMLFormElement>(),
  fieldForm = ref<HTMLFormElement>(),
  badField = ref('');
const month = ref(currentMonth()),
  day = ref(''),
  dragRow = ref(''),
  editingField = ref(false);
const db = computed(
  () => props.data.databases.find((d) => d.id === dbId.value) || props.data.databases[0],
);
const table = computed(
  () => db.value?.tables.find((t) => t.id === tableId.value) || db.value?.tables[0],
);
const panel = ref<HTMLElement>();
const tools = ref<HTMLDetailsElement>();
const compact = ref(false);
const checking = ref(false);
const dependencyView = ref<ReturnType<typeof removalImpact>>();
const dependencyBox = ref<HTMLElement>();
const dependencyFailure = ref('');
const targetLabel = ref('');
const hydrating = ref(false);
const rowCount = computed(() =>
  table.value ? (props.deferred?.[table.value.id]?.count ?? table.value.rows.length) : 0,
);
const windowed = computed(
  () => !!table.value && rowCount.value > miniPageSize && pageable(table.value, view.value),
);
const needsTable = computed(
  () => !!table.value && !!props.deferred?.[table.value.id] && !windowed.value,
);
const offset = ref(0);
const retryQuery = ref(0);
const pageNav = ref<HTMLElement>();
const loadError = ref('');
async function ensureRows(id?: string): Promise<boolean> {
  if (!props.deferred || (id && !props.deferred[id])) return true;
  if (!props.hydrate || hydrating.value || props.saving) return false;
  const token = readGeneration;
  loadError.value = '';
  hydrating.value = true;
  try {
    await props.hydrate(id);
    await nextTick();
    if (id ? props.deferred?.[id] : props.deferred) throw Error('载入不完整，请刷新后重新核对。');
    return token === readGeneration;
  } catch (error) {
    if (token === readGeneration) loadError.value = (error as Error).message;
    return false;
  } finally {
    hydrating.value = false;
  }
}
async function inspectRemoval(target: Parameters<typeof removalImpact>[1], label: string) {
  if (checking.value || props.saving || !(await ensureRows())) return;
  const before = JSON.stringify(props.data.databases);
  const generation = readGeneration;
  const scope = props.scope;
  checking.value = true;
  dependencyView.value = undefined;
  dependencyFailure.value = '';
  targetLabel.value = label;
  try {
    const dependencies = await api<StudioDependencies>('/api/studio/dependencies');
    if (readGeneration !== generation) return;
    if (
      scope !== props.scope ||
      dependencies.scope !== scope ||
      before !== JSON.stringify(props.data.databases) ||
      props.saving
    )
      throw Error('当前工作台已变化，请重新核对后再试。');
    const impact = removalImpact(props.data, target, dependencies);
    if (!impact.blocked) return impact;
    dependencyView.value = impact;
  } catch (e) {
    if (generation !== readGeneration) return;
    dependencyFailure.value =
      '删除前检查未完成，未修改数据。' + (e instanceof Error ? e.message : String(e));
  } finally {
    checking.value = false;
  }
  void nextTick(() => dependencyBox.value?.focus());
}
function dismissImpact() {
  dependencyView.value = undefined;
  dependencyFailure.value = '';
}
function locateReference(id: string, fieldId: string) {
  dismissImpact();
  linked('row:' + id);
  void nextTick(() =>
    rowForm.value?.querySelector<HTMLElement>('[id="mini-cell-' + fieldId + '"]')?.focus(),
  );
}
const allocation = (databases: Studio['databases']) =>
  studioUsage({ ...props.data, databases }, props.deferred).total;
const importUsage = computed(() => {
  if (transfer.value) return allocation([...props.data.databases, ...transfer.value.databases]);
  if (!pending.value.length || !table.value) return 0;
  const preview = { ...table.value, rows: [...table.value.rows, ...pending.value] };
  return allocation(
    props.data.databases.map((d) =>
      d.id === db.value.id
        ? { ...d, tables: d.tables.map((t) => (t.id === preview.id ? preview : t)) }
        : d,
    ),
  );
});
const remainingRows = computed(
  () => 10000 - (table.value?.rows.length || 0) - pending.value.length,
);
const importTooBig = computed(() => importUsage.value > studioLimit || remainingRows.value < 0);
const importHint = computed(
  () =>
    '预计占用 ' +
    importUsage.value.toLocaleString() +
    ' / ' +
    studioLimit.toLocaleString() +
    ' 字节' +
    (pending.value.length
      ? ' · 本表剩余 ' + Math.max(0, remainingRows.value).toLocaleString() + ' 行'
      : '') +
    (importTooBig.value ? '。本次导入超过限额，请减少记录或整理数据。' : '。'),
);

const filtersOpen = ref(false);
const hasFilters = computed(
  () => !!(view.value.filter || view.value.sort || view.value.group || view.value.desc),
);
let automaticView = true;
let observer: ResizeObserver | undefined;
function keepView() {
  automaticView = false;
}
function measure() {
  if (!panel.value?.clientWidth) return;
  compact.value = panel.value.clientWidth < 620;
  if (automaticView) view.value.mode = compact.value ? '卡片' : '表格';
}
onMounted(() => {
  measure();
  if (panel.value && typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(measure);
    observer.observe(panel.value);
  }
});
const summaryFields = computed(
  () => table.value?.fields.filter((f) => numericKinds.has(f.kind) || f.kind === '公式') || [],
);
const isNumeric = (field: MiniField) => numericKinds.has(field.kind);
const selectedDate = computed(
  () => dateFields.value.find((f) => f.id === view.value.group) || dateFields.value[0],
);
const dateFields = computed(() => table.value?.fields.filter((f) => f.kind === '日期') || []);
// A window is deliberately kept outside the mutable studio snapshot. A table
// must be hydrated at the same revision before any edits to its rows or schema.
const remoteQuery = computed(() => {
  const t = table.value;
  if (
    !t ||
    !windowed.value ||
    !props.deferred?.[t.id] ||
    !props.version ||
    props.saving ||
    unavailable.value
  )
    return;
  return {
    scope: props.scope,
    version: props.version,
    table: t.id,
    view: { ...view.value },
    limit: miniPageSize,
    offset: offset.value,
  };
});
const fetched = ref<MiniResult>();
const matched = computed(() => {
  if (!windowed.value) return;
  if (props.deferred?.[table.value.id]) return fetched.value;
  return queryTable(table.value, view.value, props.version ?? 0, miniPageSize, offset.value);
});
const queryHint = ref('');
const queryFailed = ref(false);
watch(
  () => matched.value?.total,
  (total) => {
    if (total !== undefined && offset.value && offset.value >= total)
      offset.value = Math.max(0, Math.floor((total - 1) / miniPageSize) * miniPageSize);
  },
);
function turnPage(step: number) {
  if (!matched.value) return;
  const next = offset.value + step * miniPageSize;
  if (next < 0 || next >= matched.value.total) return;
  pageNav.value?.scrollIntoView({ block: 'nearest' });
  offset.value = next;
}
watch(
  [remoteQuery, retryQuery],
  ([input], _, cleanup) => {
    fetched.value = undefined;
    queryFailed.value = false;
    queryHint.value = '';
    if (!input) return;
    const controller = new AbortController();
    queryHint.value = '正在查询…';
    const timer = setTimeout(async () => {
      try {
        const result = await api<MiniResult>('/api/studio/query', 'POST', input, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (
          result.version !== input.version ||
          result.offset !== input.offset ||
          !result.rows ||
          result.rows.length !== result.ids.length ||
          result.rows.some((row, i) => row.id !== result.ids[i])
        )
          throw Error('返回页已变化，请刷新核对。');
        fetched.value = result;
        queryHint.value = '已匹配 ' + result.total + ' 条';
      } catch (error) {
        if (!controller.signal.aborted) {
          queryHint.value = '未能读取本页。' + (error as Error).message;
          queryFailed.value = true;
        }
      }
    }, 140);
    cleanup(() => {
      clearTimeout(timer);
      controller.abort();
    });
  },
  { immediate: true },
);
const rows = computed(() => {
  const t = table.value;
  if (!t) return [];
  return windowed.value ? matched.value?.rows || [] : orderedRows(t, view.value, show);
});
const usedDates = computed(() => {
  const f = selectedDate.value;
  if (!f) return [];
  return Array.from(
    new Set(rows.value.map((r) => r.cells[f.id]).filter((v) => v && validDate(v))),
  ).sort();
});
const dayCells = computed(() => monthGrid(month.value));
const today = () => currentMonth() + '-' + String(new Date().getDate()).padStart(2, '0');
const filePaths = computed(() => new Set(props.files));
const linkOptions = computed(() => {
  const links = miniLinks(props.data.databases, props.links);
  for (const database of props.data.databases) {
    for (const t of database.tables) {
      const labels = props.deferred?.[t.id]?.labels;
      if (labels)
        for (const [id, title] of Object.entries(labels))
          links.set('row:' + id, database.name + ' / ' + t.name + ' · ' + title);
    }
  }
  return links;
});
const references = computed(
  () =>
    transfer.value?.references ||
    (pending.value.length && table.value
      ? miniReferences(
          [{ ...table.value, rows: pending.value }],
          linkOptions.value,
          filePaths.value,
        )
      : undefined),
);
const allChoices = computed(() => Array.from(linkOptions.value));
const relationFilter = ref<Record<string, string>>({});
function relationChoices(f: MiniField, selected: string) {
  const query = relationFilter.value[f.id]?.trim().toLowerCase() || '';
  const found = allChoices.value.filter(([, v]) => v.toLowerCase().includes(query)).slice(0, 100);
  if (selected && !found.some(([id]) => id === selected))
    found.unshift([selected, linkOptions.value.get(selected) || '关联失效']);
  return found;
}
const editingOriginal = ref(''),
  fieldOriginal = ref('');
let readGeneration = 0;
function resetForm() {
  editingField.value = false;
  field.value = newField('');
  fieldOriginal.value = JSON.stringify(field.value);
}
resetForm();
const fieldDirty = computed(() => JSON.stringify(field.value) !== fieldOriginal.value);
const recordDirty = computed(
  () => !!edit.value && JSON.stringify(edit.value) !== editingOriginal.value,
);
function hasUnsavedChanges() {
  return (
    !!naming.value?.opened ||
    batchBusy.value ||
    batchOpen.value ||
    reading.value ||
    !!transfer.value ||
    !!pending.value.length ||
    fieldDirty.value ||
    recordDirty.value
  );
}
function requestLeave() {
  return (
    !checking.value &&
    !batchBusy.value &&
    (!hasUnsavedChanges() || confirm('放弃未保存的字段、记录或待导入数据？'))
  );
}
defineExpose({ hasUnsavedChanges, requestLeave });
function resetTable() {
  dismissImpact();
  offset.value = 0;
  naming.value?.cancel();
  batchOpen.value = false;
  loadError.value = '';
  ++readGeneration;
  reading.value = false;
  edit.value = undefined;
  pending.value = [];
  transfer.value = undefined;
  resetForm();
  relationFilter.value = {};
  filtersOpen.value = false;
  if (tools.value) tools.value.open = false;
  message.value = '';
  badField.value = '';
  limit.value = 50;
  groupLimit.value = 24;
  day.value = '';
  month.value = currentMonth();
}
onBeforeUnmount(() => {
  observer?.disconnect();
  ++readGeneration;
});
// Only opaque identifiers go in the URL. Temporary filters belong to this tab, library and view.
const viewSchema = studioSchema.shape.databases.element.shape.tables.element.shape.views.element;
const viewStorageKey = () =>
  'dooknow.mini.view:' +
  JSON.stringify([props.scope, db.value.id, table.value.id, savedViewId.value]);
const savedView = computed(() =>
  savedViewId.value
    ? table.value?.views.find((v) => viewKey(table.value, v) === savedViewId.value)
    : undefined,
);
function restoreView() {
  const saved = savedView.value;
  automaticView = !saved;
  const initial: MiniView = saved || {
    ...defaultView(),
    mode: compact.value ? '卡片' : '表格',
  };
  if (table.value && !unavailable.value) {
    try {
      const local = JSON.parse(sessionStorage.getItem(viewStorageKey()) || 'null');
      const parsed = viewSchema.safeParse(local?.view);
      if (
        parsed.success &&
        local.base === JSON.stringify(saved || null) &&
        [parsed.data.group, parsed.data.sort].every(
          (id) => !id || table.value.fields.some((f) => f.id === id),
        )
      ) {
        automaticView = !saved && local.automatic === true;
        view.value = {
          ...parsed.data,
          name: initial.name,
          mode: automaticView ? initial.mode : parsed.data.mode,
        };
        return;
      }
    } catch {
      // Private browsing can disable session storage.
    }
  }
  view.value = { ...initial };
}
watch(
  view,
  () => {
    if (!table.value || unavailable.value) return;
    try {
      sessionStorage.setItem(
        viewStorageKey(),
        JSON.stringify({
          base: JSON.stringify(savedView.value || null),
          automatic: automaticView,
          view: view.value,
        }),
      );
    } catch {
      // Selection and filtering still work without persistence.
    }
  },
  { deep: true },
);
function publishLocation(replace = false) {
  if (unavailable.value) return;
  const database = db.value?.id || '';
  const tableId = table.value?.id;
  const savedView = savedViewId.value || undefined;
  if (
    database === (props.location?.database || '') &&
    tableId === (props.location?.table || undefined) &&
    savedView === (props.location?.savedView || undefined)
  )
    return;
  emit('locate', { database, table: tableId, savedView }, replace);
}
function chooseView(saved?: MiniView, replace = false) {
  savedViewId.value = saved ? viewKey(table.value, saved) : '';
  automaticView = !saved;
  view.value = saved ? { ...saved } : { ...defaultView(), mode: compact.value ? '卡片' : '表格' };
  publishLocation(replace);
}
function openLocation(next: MiniLocation, replace = false) {
  const database =
    next.database ||
    (next.table && props.data.databases.find((d) => d.tables.some((t) => t.id === next.table))?.id);
  dbId.value = database || '';
  tableId.value = next.table || '';
  savedViewId.value = next.savedView || '';
  resetTable();
  unavailable.value =
    database && db.value?.id !== database
      ? '数据库'
      : next.table && table.value?.id !== next.table
        ? '数据表'
        : next.savedView && !savedView.value
          ? '已保存视图'
          : '';
  restoreView();
  publishLocation(replace);
}
watch(
  [
    () => props.scope,
    () => props.location?.database,
    () => props.location?.table,
    () => props.location?.savedView,
  ],
  ([scope, database, tableId, savedView], [previousScope]) => {
    // Ignore the parent reflecting a local selection. That must not discard an open record.
    if (
      scope === previousScope &&
      !unavailable.value &&
      database === (db.value?.id || '') &&
      tableId === table.value?.id &&
      (savedView || '') === savedViewId.value
    )
      return;
    openLocation(
      database || tableId || savedView ? { database, table: tableId, savedView } : selection(),
      true,
    );
  },
  { immediate: true },
);
watch(
  [() => db.value?.id, () => table.value?.id, () => props.saving, unavailable],
  ([database, table, saving, missing]) => {
    if (!database || !table || saving || missing) return;
    try {
      localStorage.setItem(lastTableKey(), JSON.stringify({ database, table }));
    } catch {
      /* optional preference */
    }
  },
  { immediate: true },
);
watch(
  [() => table.value?.id, needsTable, unavailable, () => props.saving, hydrating],
  ([id, needed, missing, saving, loading]) => {
    if (id && needed && !missing && !saving && !loading && !loadError.value) void ensureRows(id);
  },
  { immediate: true },
);
watch(
  () => [view.value.mode, view.value.group, view.value.filter, view.value.sort, view.value.desc],
  () => {
    offset.value = 0;
    limit.value = 50;
    groupLimit.value = 24;
    day.value = '';
    if (
      view.value.mode === '日历' &&
      usedDates.value.length &&
      !usedDates.value.some((d) => d.startsWith(month.value + '-'))
    )
      month.value = usedDates.value[0].slice(0, 7);
  },
  { immediate: true },
);
function switchContext(event: Event, kind: '库' | '表') {
  const select = event.target as HTMLSelectElement;
  if (!requestLeave()) {
    select.value = kind === '库' ? db.value.id : table.value.id;
    return;
  }
  openLocation(
    kind === '库' ? { database: select.value } : { database: db.value.id, table: select.value },
  );
}
function fit(databases: Studio['databases']) {
  const bytes = allocation(databases);
  if (bytes > studioLimit) {
    message.value =
      '此次修改将超过工作台的 8 MB 限制，超出 ' +
      (bytes - studioLimit).toLocaleString() +
      ' 字节，请先缩减记录。';
    return false;
  }
  return true;
}
async function createDb() {
  if (!requestLeave()) return;
  if (props.data.databases.length >= 100) {
    message.value = '最多可建 100 个数据库';
    return;
  }
  const name = await naming.value?.ask({
    title: '数据库名称',
    used: props.data.databases.map((d) => d.name),
  });
  if (!name) return;
  const item = { id: uuid(), name, tables: [newTable('资料')] };
  if (!fit([...props.data.databases, item])) return;
  props.data.databases.push(item);
  openLocation({ database: item.id, table: item.tables[0].id });
  emit('save');
}
async function createTable() {
  if (!requestLeave()) return;
  if (db.value.tables.length >= 60) {
    message.value = '每库最多可建 60 张表';
    return;
  }
  const name = await naming.value?.ask({
    title: '新表名称',
    used: db.value.tables.map((t) => t.name),
  });
  if (!name) return;
  const t = newTable(name);
  if (
    !fit(
      props.data.databases.map((d) =>
        d.id === db.value.id ? { ...d, tables: [...d.tables, t] } : d,
      ),
    )
  )
    return;
  db.value.tables.push(t);
  openLocation({ database: db.value.id, table: t.id });
  emit('save');
}
async function rename(kind: '库' | '表') {
  if (!(await ensureRows(kind === '库' ? undefined : table.value.id))) return;
  const target = kind === '库' ? db.value : table.value;
  const scope = kind === '库' ? props.data.databases : db.value.tables;
  const name = await naming.value?.ask({
    title: '重命名' + kind,
    used: scope.map((e) => e.name),
    original: target.name,
  });
  if (!name || name === target.name) return;
  target.name = name;
  emit('save');
}
async function remove(kind: '库' | '表') {
  if (!requestLeave()) return;
  const target = kind === '库' ? db.value : table.value;
  if (
    !(await inspectRemoval(
      kind === '库' ? { database: target.id } : { table: target.id },
      kind + '「' + target.name + '」',
    ))
  )
    return;
  const answer = await naming.value?.ask({
    title: '确认删除' + kind,
    remove: {
      name: target.name,
      rows:
        'tables' in target
          ? target.tables.reduce((sum, t) => sum + t.rows.length, 0)
          : target.rows.length,
      tables: 'tables' in target ? target.tables.length : undefined,
    },
  });
  if (answer !== target.name || target !== (kind === '库' ? db.value : table.value)) return;
  if (kind === '库') props.data.databases = props.data.databases.filter((d) => d.id !== target.id);
  else db.value.tables = db.value.tables.filter((t) => t.id !== target.id);
  openLocation({ database: db.value?.id, table: table.value?.id }, true);
  emit('save');
}
function commit(next: MiniTable) {
  if (props.deferred?.[next.id] || table.value.id !== next.id) {
    message.value = '数据表尚未完整载入，未提交本次修改。';
    return false;
  }
  const issue = miniTableIssue(next);
  if (issue) {
    message.value = issue;
    return false;
  }
  const future = props.data.databases.map((d) =>
    d.id === db.value.id ? { ...d, tables: d.tables.map((t) => (t.id === next.id ? next : t)) } : d,
  );
  if (!fit(future)) return false;
  Object.assign(table.value, next);
  message.value = '';
  emit('save');
  return true;
}
function editField(f: MiniField) {
  if (fieldDirty.value && !confirm('放弃正在编辑的字段？')) return;
  field.value = { ...f };
  fieldOriginal.value = JSON.stringify(f);
  editingField.value = true;
  message.value = '';
  void nextTick(() => fieldForm.value?.querySelector('input')?.focus());
}
async function changeSchema(remove = false) {
  if (!(await ensureRows(table.value.id))) return;
  if (edit.value || pending.value.length || reading.value || transfer.value) {
    message.value = '请先完成当前录入或导入';
    return;
  }
  const t = table.value,
    f = field.value;
  const prior = t.fields.find((i) => i.id === f.id);
  try {
    const impact = remove
      ? await inspectRemoval({ table: t.id, field: f.id }, '字段「' + f.name + '」')
      : undefined;
    if (remove && (!impact || field.value !== f || t !== table.value)) return;
    const updated = changeField(t, f, remove);
    if (
      remove &&
      !confirm(
        '移除「' +
          prior?.name +
          '」及全部行中对应的值？使用这张表的轻应用需重新核对授权。' +
          (impact?.views.length
            ? '以下视图将清空相应分组或排序字段：' + impact.views.join('、')
            : ''),
      )
    )
      return;
    if (
      !remove &&
      prior &&
      prior.kind !== '公式' &&
      f.kind === '公式' &&
      t.rows.some((r) => r.cells[f.id]) &&
      !confirm('改为公式会清除该列原有值，确定继续？')
    )
      return;
    if (!commit(updated)) return;
    if (remove) {
      if (view.value.group === f.id) view.value.group = '';
      if (view.value.sort === f.id) view.value.sort = '';
    }
    resetForm();
    message.value = '字段已更新，使用这张表的公开表单和 Webhook 需重新核对授权。';
  } catch (e) {
    message.value = e instanceof Error ? e.message : String(e);
  }
}
async function begin(row?: MiniRow, seed?: { field: MiniField; value: string }) {
  if (reading.value || pending.value.length || transfer.value) return;
  const full = table.value.fields.some((f) => f.kind === '关联');
  if (!(await ensureRows(full ? undefined : table.value.id))) return;
  if (tools.value && !fieldDirty.value) tools.value.open = false;
  if (recordDirty.value && !confirm('放弃这条未保存的记录？')) return;
  const draft = row
    ? { id: row.id, cells: { ...row.cells } }
    : {
        id: uuid(),
        cells: Object.fromEntries(
          table.value.fields.filter((f) => f.kind !== '公式').map((f) => [f.id, f.initial]),
        ),
      };
  if (seed) draft.cells[seed.field.id] = seed.value;
  edit.value = draft;
  editingOriginal.value = JSON.stringify(draft);
  relationFilter.value = {};
  message.value = '';
  badField.value = '';
  void nextTick(() => rowForm.value?.querySelector<HTMLElement>('input,textarea,select')?.focus());
}
function submit() {
  const row = edit.value;
  if (!row) return;
  badField.value = '';
  for (const f of table.value.fields) {
    const problem = validateCell(f, row.cells[f.id] ?? '');
    if (problem) {
      badField.value = f.id;
      message.value = f.name + ' · ' + problem;
      rowForm.value?.querySelector<HTMLElement>('[id="mini-cell-' + f.id + '"]')?.focus();
      return;
    }
  }
  const t = table.value;
  const next = t.rows.slice(),
    index = next.findIndex((r) => r.id === row.id);
  if (index >= 0) next[index] = row;
  else next.unshift(row);
  if (commit({ ...t, rows: next })) {
    if (view.value.mode === '日历' && selectedDate.value) {
      const value = row.cells[selectedDate.value.id];
      day.value = value || 'unscheduled';
      if (value) month.value = value.slice(0, 7);
    }
    edit.value = undefined;
  }
}
async function removeRow(row: MiniRow) {
  const label = '记录「' + headline(row).slice(0, 100) + '」';
  if (!(await inspectRemoval({ row: row.id }, label))) return;
  if (!confirm('删除' + label + '？未发现有效引用或未完成流程，操作将同步到底表。')) return;
  const t = table.value;
  if (commit({ ...t, rows: t.rows.filter((r) => r.id !== row.id) }) && edit.value?.id === row.id)
    edit.value = undefined;
}
function show(row: MiniRow, f?: MiniField): string {
  if (!f) return '';
  return displayCell(table.value, row, f, linkOptions.value, filePaths.value);
}
function attachmentUrl(path: string) {
  return '/api/library-files/download?' + new URLSearchParams({ path });
}
async function linked(value: string) {
  if (!value || !linkOptions.value.has(value)) return;
  if (!value.startsWith('row:')) {
    emit('link', value);
    return;
  }
  if (!requestLeave()) return;
  const target = Object.entries(props.deferred ?? {}).find(
    ([, info]) => info.labels?.[value.slice(4)],
  );
  if (target && !(await ensureRows(target[0]))) return;
  for (const database of props.data.databases)
    for (const t of database.tables) {
      const row = t.rows.find((r) => 'row:' + r.id === value);
      if (row) {
        if (t.id !== table.value?.id) openLocation({ database: database.id, table: t.id });
        begin(row);
        return;
      }
    }
}
const byDate = computed(() => {
  const map = new Map<string, MiniRow[]>(),
    f = selectedDate.value;
  if (f)
    for (const r of rows.value) {
      const key = r.cells[f.id] || 'unscheduled';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(r);
    }
  return map;
});
function calendarShift(by: number) {
  month.value = changeMonth(month.value, by);
  day.value = '';
}
function dayLabel(d: string) {
  return d === 'unscheduled' ? '未设置日期' : d;
}
const headlineField = computed(
  () => table.value?.fields.find((f) => f.kind === '文本') || table.value?.fields[0],
);
const displayFields = computed(() => {
  const first = headlineField.value;
  if (!first) return [];
  return [first, ...table.value.fields.filter((f) => f.id !== first.id)];
});
const cardFields = computed(() =>
  displayFields.value.filter((f) => f.id !== headlineField.value?.id || f.kind !== '文本'),
);
function headline(row: MiniRow) {
  return show(row, headlineField.value) || '未命名记录';
}
function shortName(value: string) {
  if (value.length <= 72) return value;
  return value.slice(0, /[\uD800-\uDBFF]/.test(value[71]) ? 71 : 72) + '…';
}
const groupField = computed(
  () =>
    table.value?.fields.find((f) => f.id === view.value.group) ||
    (view.value.mode === '看板' ? table.value?.fields.find((f) => f.kind === '枚举') : undefined),
);
const canDrop = computed(
  () =>
    view.value.mode === '看板' && groupField.value?.kind === '枚举' && !edit.value && !props.saving,
);
const batchRows = computed(() =>
  view.value.mode === '日历'
    ? groups.value.flatMap((group) => group.items)
    : orderedRows(table.value, view.value, show),
);
const rowReferences = computed(() => countRowReferences(props.data.databases, table.value.rows));
async function openBatch() {
  if (hasUnsavedChanges() || props.dirty || props.saving || !(await ensureRows())) return;
  if (edit.value || hasUnsavedChanges() || props.saving || props.dirty) return;
  if (!batchRows.value.length) {
    message.value = '没有可编辑的记录，请调整筛选条件。';
    return;
  }
  batchOpen.value = true;
}
async function applyBatch(change: BatchFill) {
  if (props.saving || props.dirty || props.deferred || !batchOpen.value || batchBusy.value)
    throw Error('请先核对本页修改，重新打开批量编辑。');
  batchBusy.value = true;
  try {
    await api('/api/studio/tables/' + encodeURIComponent(table.value.id) + '/batch', 'POST', {
      ...change,
      scope: props.scope,
      studioVersion: props.version,
    });
    emit('refresh');
  } finally {
    batchBusy.value = false;
  }
}
const groups = computed(() => {
  if (view.value.mode === '日历') {
    if (!selectedDate.value) return [];
    if (day.value)
      return [
        { key: day.value, label: dayLabel(day.value), items: byDate.value.get(day.value) || [] },
      ];
    return [...byDate.value]
      .filter(([key]) => key.startsWith(month.value + '-'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, items]) => ({ key, label: key, items }));
  }
  const f = groupField.value;
  const map = new Map<string, { key: string; label: string; items: MiniRow[] }>();
  if (f?.kind === '枚举' && view.value.mode === '看板') {
    for (const v of enumValues(f)) map.set(v, { key: v, label: v, items: [] });
    if (!f.required) map.set('', { key: '', label: '未分组', items: [] });
  }
  for (const row of rows.value) {
    const key = f ? evaluate(table.value, row, f) : '';
    if (!map.has(key))
      map.set(key, { key, label: show(row, f) || (f ? '未分组' : '全部记录'), items: [] });
    map.get(key)!.items.push(row);
  }
  return [...map.values()];
});
function drop(key: string) {
  const id = dragRow.value;
  dragRow.value = '';
  const f = groupField.value,
    t = table.value;
  if (!canDrop.value || !id || !f || validateCell(f, key)) return;
  const row = t.rows.find((r) => r.id === id);
  if (!row || row.cells[f.id] === key) return;
  commit({
    ...t,
    rows: t.rows.map((r) => (r.id === id ? { ...r, cells: { ...r.cells, [f.id]: key } } : r)),
  });
}
async function saveView() {
  const t = table.value;
  if (!(await ensureRows(t.id))) return;
  const name = await naming.value?.ask({
    title: '保存视图名称',
    used: t.views.map((v) => v.name),
    original: view.value.name === '默认' ? '' : view.value.name,
    view: true,
  });
  if (!name || t !== table.value) return;
  const item = { ...view.value, name };
  if (commit({ ...t, views: [...t.views.filter((v) => v.name !== name), item] })) chooseView(item);
}
async function removeView(v: MiniView) {
  if (!(await ensureRows(table.value.id))) return;
  if (!confirm('移除视图「' + v.name + '」？表内记录保留。')) return;
  const t = table.value;
  if (
    commit({ ...t, views: t.views.filter((item) => item.name !== v.name) }) &&
    savedViewId.value === viewKey(t, v)
  )
    chooseView(undefined, true);
}
async function ingest(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0],
    t = table.value;
  input.value = '';
  if (
    !file ||
    reading.value ||
    pending.value.length ||
    transfer.value ||
    fieldDirty.value ||
    edit.value
  )
    return;
  if (!(await ensureRows())) return;
  const generation = ++readGeneration;
  pending.value = [];
  reading.value = true;
  message.value = '';
  try {
    if (file.size > 2000000) throw Error('请选择 2 MB 以内的文件');
    let matrix: string[][];
    if (/\.json$/i.test(file.name)) {
      const parsed: unknown = JSON.parse((await file.text()).replace(/^\ufeff/, ''));
      if (generation !== readGeneration || t !== table.value) return;
      if (!Array.isArray(parsed)) {
        const preview = prepareMiniTransfer(
          parsed,
          props.data.databases,
          props.links,
          filePaths.value,
        );
        transfer.value = preview;
        return;
      }
      matrix = jsonMatrix(parsed);
    } else matrix = await readMatrix(file, undoGuards.value);
    if (generation !== readGeneration || t !== table.value) return;
    if (!t) throw Error('请先建立目标表，或导入包含库表结构的关联数据库 JSON。');
    pending.value = importRows(t, matrix);
  } catch (e) {
    if (generation === readGeneration) message.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (generation === readGeneration) reading.value = false;
  }
}
async function exportTable(format: string) {
  const t = table.value;
  if (!(await ensureRows(t.id))) return;
  try {
    await exportData(t, format);
  } catch (e) {
    message.value = String(e);
  }
}
async function exportTransfer() {
  if (
    !confirm(
      '将全部 ' +
        props.data.databases.length +
        ' 个数据库的字段、视图和记录保存到本机 JSON 文件，包含私人记录、关联标识和附件路径。确认导出？',
    )
  )
    return;
  if (!(await ensureRows())) return;
  download(
    new Blob([miniTransferJson(props.data.databases)], { type: 'application/json' }),
    'DooKnow-关联数据库.json',
  );
}
function commitTransfer() {
  const preview = transfer.value;
  if (!preview || props.saving || reading.value || edit.value || fieldDirty.value) return;
  const future = [...props.data.databases, ...preview.databases];
  if (future.length > 100 || !fit(future)) return;
  const first = preview.databases[0];
  transfer.value = undefined;
  props.data.databases.push(...preview.databases);
  openLocation({ database: first.id, table: first.tables[0]?.id });
  emit('save');
  message.value =
    '已追加 ' + preview.databases.length + ' 个数据库，共 ' + preview.records + ' 条记录。';
}
function commitImport() {
  if (!pending.value.length || reading.value) return;
  const t = table.value;
  if (commit({ ...t, rows: [...t.rows, ...pending.value] })) pending.value = [];
}
</script>

<template>
  <section ref="panel" class="mini-data" :inert="batchBusy && !batchOpen">
    <MiniNameDialog ref="naming" />
    <p v-if="hydrating" role="status">正在载入所需记录…</p>
    <p v-else-if="loadError" role="alert">
      {{ loadError }}
      <button v-if="needsTable" type="button" @click="ensureRows(table.id)">重试载入</button>
      <button v-else type="button" @click="loadError = ''">关闭提示</button>
    </p>
    <small role="status" v-if="queryHint">{{ queryHint }}</small>
    <button type="button" v-if="queryFailed" @click="retryQuery++">重试本页</button>
    <p v-if="checking" role="status">正在检查引用、轻应用和待处理流程…</p>
    <section
      class="ui-panel dependency-warning"
      v-if="dependencyFailure || dependencyView"
      ref="dependencyBox"
      tabindex="-1"
      role="alert"
    >
      <div class="ui-section-heading">
        <h3>已保留{{ targetLabel }}</h3>
        <button @click="dismissImpact">关闭检查</button>
      </div>
      <p v-if="dependencyFailure">{{ dependencyFailure }}</p>
      <template v-if="dependencyView">
        <p v-if="dependencyView.references.length">
          仍有
          {{ dependencyView.references.length }}
          处引用。打开来源后可清空关联字段或改绑，再保存并重试。
        </p>
        <button
          v-for="r in dependencyView.references.slice(0, 25)"
          :key="r.row + r.field"
          class="item"
          @click="locateReference(r.row, r.field)"
        >
          定位引用 · {{ r.title }}
        </button>
        <p v-if="dependencyView.references.length > 25">先显示 25 处。处理后重新检查其余引用。</p>
        <p v-if="dependencyView.tools.length">
          请先在轻应用设计页解除字段、改绑其他数据表或停用工具。
        </p>
        <div class="ui-toolbar" v-if="dependencyView.tools.length">
          <button v-for="t in dependencyView.tools" :key="t.id" @click="emit('design', t.id)">
            {{ t.title }}{{ t.published ? ' · 已公开' : '' }}{{ t.hook ? ' · Webhook' : '' }} →
          </button>
        </div>
        <p v-if="dependencyView.flows">
          有 {{ dependencyView.flows }} 条未结束流程，请先到轻应用的流程收件箱处理或取消。
        </p>
        <p v-if="dependencyView.formulas.length">
          请先调整引用此列的公式「{{ dependencyView.formulas.join('、') }}」。
        </p>
        <p v-if="dependencyView.views.length">
          受影响的保存视图 · {{ dependencyView.views.join('、') }}
        </p>
      </template>
    </section>
    <section v-if="unavailable" class="ui-panel mini-blank" role="status">
      <h3>{{ unavailable }}已不存在或无权访问</h3>
      <p>请核对当前资料库，或重新选择要查看的数据。</p>
      <button class="accent" @click="openLocation({ database: db?.id, table: table?.id }, true)">
        {{ unavailable === '已保存视图' ? '打开原表' : '返回可用数据库' }}
      </button>
    </section>
    <div v-else-if="db" class="mini-location ui-toolbar" :class="{ 'mini-has-table': table }">
      <select
        aria-label="选择数据库"
        :title="db.name"
        :value="db.id"
        @change="switchContext($event, '库')"
      >
        <option v-for="d in data.databases" :key="d.id" :value="d.id">{{ d.name }}</option>
      </select>
      <select
        v-if="table"
        aria-label="选择数据表"
        :title="table.name"
        :value="table.id"
        @change="switchContext($event, '表')"
      >
        <option v-for="t in db.tables" :key="t.id" :value="t.id">{{ t.name }}</option>
      </select>
      <button v-else class="accent" @click="createTable">新建表</button>
      <button class="mini-icon" title="新建数据库" aria-label="新建数据库" @click="createDb">
        <Icon name="plus" />
      </button>
    </div>
    <PageState
      v-if="!unavailable && !table"
      icon="table"
      :title="db ? '导入已有数据库' : '创建第一张表'"
      :description="
        db
          ? '导入会创建新库，保留原有数据。'
          : '新建数据库后即可填写资料，也可以导入 2 MB 以内的关联数据库 JSON 文件。'
      "
    >
      <button v-if="!db" class="accent" @click="createDb">新建数据库</button>
      <label class="mini-import" :class="{ disabled: reading || transfer || saving }">
        <Icon name="download" :size="16" />导入关联数据库 JSON
        <input
          type="file"
          accept=".json"
          :disabled="reading || !!transfer || saving"
          @change="ingest"
        />
      </label>
    </PageState>
    <details v-if="!unavailable && db && !table">
      <summary>管理库表</summary>
      <div class="line">
        <button @click="rename('库')">重命名库</button>
        <button :disabled="saving || reading" @click="exportTransfer">
          导出全部数据库 JSON（含关联）
        </button>
        <button class="danger" @click="remove('库')">删除库</button>
      </div>
    </details>
    <p v-if="message" role="status" class="mini-message">{{ message }}</p>
    <section v-if="transfer" class="tile">
      <p :role="importTooBig ? 'alert' : 'status'">{{ importHint }}</p>
      <h3>核对关联数据库</h3>
      <p>
        将新建 {{ transfer.databases.length }} 个库、{{ transfer.tables }} 张表，共
        {{ transfer.records }} 条记录。库名冲突时会自动改名，不覆盖已有库表。
      </p>
      <p v-for="item in transfer.databases" :key="item.id">
        {{ item.name }} ·
        {{ item.tables.map((t) => t.name + '（' + t.rows.length + ' 条）').join('、') || '空库' }}
      </p>
      <p>
        会保留字段、公式、已保存视图及包内跨表关联。不会导入笔记正文、任务、轻应用授权或附件文件。
      </p>
      <p v-if="edit || fieldDirty">请先完成当前字段或记录的编辑。</p>
    </section>
    <div v-if="references && (references.external || references.missing)" role="alert">
      <p v-if="references.external">
        {{ references.external }}
        处外部关联只保留标识或路径，请核对当前工作区中对应的笔记、文件及任务。
      </p>
      <p v-if="references.missing">
        有 {{ references.missing }} 处引用当前无法匹配。导入后保留原值，需手动核对。
      </p>
      <p v-for="(example, i) in references.examples" :key="i">{{ example }}</p>
    </div>
    <div class="line" v-if="transfer">
      <button
        :disabled="saving || reading || !!edit || fieldDirty || importTooBig"
        @click="commitTransfer"
      >
        确认追加 {{ transfer.databases.length }} 个数据库
      </button>
      <button @click="transfer = undefined">取消数据库导入</button>
    </div>
    <template v-if="!unavailable && table && !needsTable">
      <details ref="tools" class="mini-tools">
        <summary class="mini-tools-title" title="库表管理、嵌入、字段与导入导出">
          <Icon name="settings" :size="16" />
          <span class="mini-wide">字段与导入导出</span><span class="mini-small">工具</span>
        </summary>
        <div class="mini-tools-body ui-panel">
          <div class="mini-tool-sections">
            <details>
              <summary>管理库表</summary>
              <div class="line">
                <button @click="createTable">新建表</button>
                <button @click="rename('库')">重命名库</button>
                <button @click="rename('表')">重命名表</button>
                <button class="danger" @click="remove('表')">删除表</button>
                <button class="danger" @click="remove('库')">删除库</button>
              </div>
            </details>
            <details>
              <summary>嵌入笔记</summary>
              <p>
                在笔记中单独一行粘贴标记。整表会显示全部记录，筛选后请先保存视图并选择对应的标记。
              </p>
              <p>整表 · <code v-text="miniMarker(table)"></code></p>
              <p v-for="saved in table.views" :key="saved.name">
                {{ saved.name }} · {{ saved.mode }} ·
                <code v-text="miniMarker(table, saved)"></code>
              </p>
              <p>已保存视图会跟随同名视图更新。分享和导出笔记只保留标记。</p>
            </details>
          </div>
          <h3>字段设置</h3>
          <div class="line">
            <button
              v-for="f in table.fields"
              :key="f.id"
              :aria-label="'编辑字段 ' + f.name"
              :aria-pressed="field.id === f.id"
              @click="editField(f)"
            >
              {{ f.name }} · {{ f.kind }}
            </button>
          </div>
          <form ref="fieldForm" class="line" @submit.prevent="changeSchema()">
            <input
              :placeholder="editingField ? '修改字段名' : '新字段名'"
              aria-label="字段名"
              v-model="field.name"
              maxlength="120"
              required
            />
            <select
              v-model="field.kind"
              aria-label="字段类型"
              @change="
                field.options = '';
                field.initial = '';
              "
            >
              <option v-for="k in fieldKinds" :key="k">{{ k }}</option>
            </select>
            <input
              v-if="field.kind === '公式' || field.kind === '枚举'"
              v-model="field.options"
              :aria-label="field.kind === '公式' ? '计算公式' : '枚举选项'"
              maxlength="512"
              :placeholder="field.kind === '公式' ? '乘(数量,单价)' : '红,黄,绿'"
            />
            <template v-if="field.kind !== '公式'">
              <input
                v-if="!['关联', '附件'].includes(field.kind)"
                v-model="field.initial"
                aria-label="默认值"
                maxlength="16384"
                placeholder="默认值"
              />
              <label><input v-model="field.required" type="checkbox" />必填</label>
            </template>
            <button>{{ editingField ? '更新字段' : '添加字段' }}</button>
            <button v-if="editingField" type="button" @click="changeSchema(true)">移除字段</button>
            <button v-if="fieldDirty || editingField" type="button" @click="resetForm">
              取消字段编辑
            </button>
          </form>
          <p v-if="field.kind === '公式'">
            可用函数为{{ formulaNames.join('、') }}。以乘(数量,单价)为例，请填写两个普通字段名。
          </p>
          <h3>导入与导出</h3>
          <p>
            录入文件请使用首行列名。Excel 读取首张工作表，JSON
            支持二维数组及对象数组。公式导出计算结果，导入时重新计算。
          </p>
          <p>
            下方单表文件只保留关联标识。跨表迁移请使用“导出全部数据库
            JSON（含关联）”，再由这里导入。
          </p>
          <div class="line">
            <label
              >导入文件
              <input
                type="file"
                accept=".csv,.xlsx,.json"
                :disabled="
                  reading || !!edit || fieldDirty || !!transfer || !!pending.length || saving
                "
                @change="ingest"
            /></label>
            <label
              ><input type="checkbox" v-model="undoGuards" :disabled="reading" />还原 DooKnow CSV
              安全前缀</label
            >
            <button
              v-for="format in ['csv', 'xlsx', 'json']"
              :key="format"
              @click="exportTable(format)"
            >
              导出 {{ format }}
            </button>
            <button :disabled="saving || reading" @click="exportTransfer">
              导出全部数据库 JSON（含关联）
            </button>
          </div>
          <p v-if="reading">正在检查数据…</p>
          <div v-if="pending.length">
            <p>即将追加 {{ pending.length }} 条，预览前 5 条。</p>
            <p :role="importTooBig ? 'alert' : 'status'">{{ importHint }}</p>
            <div class="overflow">
              <table>
                <thead>
                  <tr>
                    <th v-for="f in table.fields" :key="f.id">{{ f.name }} · {{ f.kind }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in pending.slice(0, 5)" :key="r.id">
                    <td v-for="f in table.fields" :key="f.id">{{ show(r, f) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="line">
              <button :disabled="saving || importTooBig" @click="commitImport">
                追加 {{ pending.length }} 行</button
              ><button @click="pending = []">取消导入</button>
            </div>
          </div>
        </div>
      </details>
      <div class="ui-toolbar mini-toolbar">
        <select aria-label="展示形式" v-model="view.mode" @change="keepView">
          <option>表格</option>
          <option>卡片</option>
          <option>看板</option>
          <option>日历</option>
        </select>
        <input
          v-model="view.filter"
          type="search"
          class="mini-query"
          :class="{ exposed: filtersOpen || !!view.filter }"
          placeholder="筛选记录"
          aria-label="筛选记录"
          maxlength="500"
        />
        <button
          type="button"
          :aria-expanded="filtersOpen"
          :aria-pressed="filtersOpen || hasFilters"
          aria-label="筛选与排序"
          title="筛选、排序与分组"
          class="mini-filter"
          @click="filtersOpen = !filtersOpen"
        >
          <Icon name="filter" :size="16" /><span>筛选</span>
        </button>
        <button @click="saveView" class="mini-save" aria-label="保存当前视图" title="保存当前视图">
          <Icon name="save" :size="16" /><span class="mini-wide">保存当前视图</span>
        </button>
        <button
          class="accent mini-add"
          @click="begin()"
          :disabled="reading || !!pending.length || !!transfer"
        >
          录入记录
        </button>
      </div>
      <div class="ui-toolbar mini-filters" v-show="filtersOpen">
        <select v-model="view.sort" aria-label="排序">
          <option value="">原始顺序</option>
          <option v-for="f in table.fields" :key="f.id" :value="f.id">{{ f.name }}</option>
        </select>
        <label><input type="checkbox" v-model="view.desc" />降序</label>
        <select
          v-model="view.group"
          :aria-label="view.mode === '日历' ? '日历日期字段' : '按字段分组'"
        >
          <option value="">
            {{
              view.mode === '日历'
                ? '首个日期字段'
                : view.mode === '看板'
                  ? '首个枚举字段'
                  : '不分组'
            }}
          </option>
          <option
            v-for="f in view.mode === '日历' ? dateFields : table.fields"
            :key="f.id"
            :value="f.id"
          >
            {{ f.name }}
          </option>
        </select>
        <button
          v-if="hasFilters"
          class="quiet"
          @click="Object.assign(view, { filter: '', sort: '', group: '', desc: false })"
        >
          清空筛选与排序
        </button>
      </div>
      <div class="line mini-views" v-if="table.views.length" role="group" aria-label="已保存视图">
        <button @click="chooseView()" :aria-pressed="!savedViewId">默认视图</button>
        <span v-for="v in table.views" :key="v.name"
          ><button @click="chooseView(v)" :title="v.name" :aria-pressed="savedView === v">
            {{ v.name }}</button
          ><button :aria-label="'删除视图 ' + v.name" @click="removeView(v)">×</button></span
        >
      </div>
      <form v-if="edit" class="tile" ref="rowForm" novalidate @submit.prevent="submit">
        <div class="grid">
          <div v-for="f in table.fields" :key="f.id" class="mini-cell">
            <label :for="'mini-cell-' + f.id"
              >{{ f.name }}<span v-if="f.required" aria-hidden="true"> *</span></label
            >
            <output :id="'mini-cell-' + f.id" v-if="f.kind === '公式'">{{
              show(edit, f) || '—'
            }}</output>
            <select
              v-else-if="f.kind === '枚举' || f.kind === '附件'"
              :id="'mini-cell-' + f.id"
              :aria-invalid="badField === f.id"
              :required="f.required"
              v-model="edit.cells[f.id]"
            >
              <option value="">请选择</option>
              <option
                v-if="f.kind === '附件' && edit.cells[f.id] && !filePaths.has(edit.cells[f.id])"
                :value="edit.cells[f.id]"
              >
                附件已失效
              </option>
              <option v-for="item in f.kind === '附件' ? files : enumValues(f)" :key="item">
                {{ item }}
              </option>
            </select>
            <template v-else-if="f.kind === '关联'">
              <input
                v-model="relationFilter[f.id]"
                :aria-label="'搜索关联 ' + f.name"
                placeholder="搜索关联对象"
              />
              <select
                :id="'mini-cell-' + f.id"
                :aria-invalid="badField === f.id"
                v-model="edit.cells[f.id]"
                :required="f.required"
              >
                <option value="">请选择关联对象</option>
                <option
                  v-for="[id, title] in relationChoices(f, edit.cells[f.id])"
                  :key="id"
                  :value="id"
                >
                  {{ title }}
                </option>
              </select>
            </template>
            <input
              v-else
              :id="'mini-cell-' + f.id"
              :value="edit.cells[f.id]"
              :aria-invalid="badField === f.id"
              :type="
                f.kind === '日期'
                  ? 'date'
                  : f.kind === '网址'
                    ? 'url'
                    : isNumeric(f)
                      ? 'number'
                      : 'text'
              "
              :step="f.kind === '评分' ? '1' : 'any'"
              :min="f.kind === '评分' ? 1 : f.kind === '进度' ? 0 : undefined"
              :max="f.kind === '评分' ? 5 : f.kind === '进度' ? 100 : undefined"
              :required="f.required"
              :maxlength="16384"
              @input="edit.cells[f.id] = ($event.target as HTMLInputElement).value"
            />
            <small v-if="badField === f.id" role="alert">{{ message }}</small>
          </div>
        </div>
        <div class="line">
          <button class="accent" :disabled="saving">保存记录</button
          ><button type="button" @click="edit = undefined">取消录入</button>
        </div>
      </form>
      <template v-if="view.mode === '日历'">
        <p v-if="!selectedDate">请先在字段设置中添加日期字段。</p>
        <template v-else>
          <div class="line">
            <button aria-label="上一月" @click="calendarShift(-1)">‹</button>
            <input
              type="month"
              aria-label="选择月份"
              :value="month"
              min="0001-01"
              max="9999-12"
              @change="
                month = ($event.target as HTMLInputElement).value || currentMonth();
                day = '';
              "
            />
            <button aria-label="下一月" @click="calendarShift(1)">›</button>
            <button
              @click="
                month = currentMonth();
                day = today();
              "
            >
              今天
            </button>
            <button @click="day = ''">本月全部</button>
            <button @click="day = 'unscheduled'">
              未设置日期 · {{ byDate.get('unscheduled')?.length || 0 }}
            </button>
          </div>
          <section aria-label="记录日历" class="mini-calendar">
            <strong v-for="label in ['一', '二', '三', '四', '五', '六', '日']" :key="label"
              >周{{ label }}</strong
            >
            <button
              v-for="date in dayCells"
              :key="date"
              :aria-label="date + ' · ' + (byDate.get(date)?.length || 0) + ' 条'"
              :aria-pressed="date === day"
              :class="{ outside: !date.startsWith(month), today: date === today() }"
              :disabled="!validDate(date)"
              @click="
                day = date;
                month = date.slice(0, 7);
              "
            >
              <span>{{ Number(date.slice(-2)) }}</span
              ><strong v-if="byDate.get(date)?.length">{{ byDate.get(date)?.length }}</strong>
            </button>
          </section>
          <div v-if="day && day !== 'unscheduled'" class="line">
            <button @click="begin(undefined, { field: selectedDate, value: day })">
              在 {{ day }} 录入
            </button>
          </div>
        </template>
      </template>
      <p v-if="canDrop">将卡片拖到另一列即可修改枚举值，也可以点击「修改」选择新值。</p>
      <div class="ui-toolbar mini-bulk" v-if="rowCount && table.fields.some(canFill)">
        <button
          type="button"
          :disabled="
            saving ||
            hydrating ||
            dirty ||
            !!edit ||
            hasUnsavedChanges() ||
            (windowed && !matched?.total)
          "
          @click="openBatch"
        >
          批量编辑与查重
        </button>
        <span class="hint" v-if="hasFilters">按当前筛选结果选择记录</span>
      </div>
      <BatchUndo
        :key="table.id"
        :scope="scope"
        :table="table.id"
        :revision="version"
        :fields="table.fields"
        :disabled="!!(saving || dirty || hydrating || edit || hasUnsavedChanges())"
        @pending="batchBusy = $event"
        @refresh="emit('refresh')"
      />
      <BatchRecords
        v-if="batchOpen"
        :rows="batchRows"
        :page-ids="matched?.ids"
        :fields="table.fields"
        :references="rowReferences"
        :submit="applyBatch"
        @close="batchOpen = false"
      />
      <nav
        class="mini-pages"
        ref="pageNav"
        aria-label="数据表分页"
        v-if="windowed && matched?.total"
      >
        <button type="button" @click="turnPage(-1)" :disabled="!offset">上一页</button>
        <span>{{ offset + 1 }}–{{ offset + rows.length }} / {{ matched.total }} 条</span>
        <button
          type="button"
          @click="turnPage(1)"
          :disabled="offset + rows.length >= matched.total"
        >
          下一页
        </button>
      </nav>
      <p v-if="!groups.length && view.mode !== '日历' && (!windowed || matched)" class="mini-empty">
        {{ rowCount ? '暂无匹配记录，请调整筛选条件。' : '暂无记录，点击「录入记录」开始填写。' }}
      </p>
      <div :class="{ board: view.mode === '看板' }">
        <section
          v-for="g in groups.slice(0, groupLimit)"
          :key="g.key"
          class="tile"
          @dragover.prevent
          @drop.prevent="drop(g.key)"
        >
          <div class="ui-section-heading mini-group-heading">
            <h3>{{ shortName(g.label) }} · {{ matched?.total ?? g.items.length }}</h3>
            <details v-if="summaryFields.length" class="mini-stats">
              <summary>统计 · {{ summaryFields.length }} 项</summary>
              <p v-for="f in summaryFields" :key="f.id">
                {{ f.name }} ·
                {{ matched?.summary[f.id] ?? summary(g.items.map((r) => show(r, f))) }}
              </p>
            </details>
          </div>
          <div :class="view.mode === '表格' ? 'overflow' : 'mini-cards'">
            <table v-if="view.mode === '表格'" class="mini-grid" :aria-label="table.name">
              <thead>
                <tr>
                  <th v-for="f in displayFields" :key="f.id" scope="col">{{ f.name }}</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in g.items.slice(0, limit)" :key="r.id">
                  <td v-for="f in displayFields" :key="f.id">
                    <button
                      v-if="f.kind === '关联' && linkOptions.has(r.cells[f.id])"
                      @click="linked(r.cells[f.id])"
                    >
                      {{ show(r, f) }}
                    </button>
                    <a
                      v-else-if="
                        f.kind === '网址' && r.cells[f.id] && !validateCell(f, r.cells[f.id])
                      "
                      :href="r.cells[f.id]"
                      target="_blank"
                      rel="noopener noreferrer"
                      >{{ show(r, f) }}</a
                    >
                    <a
                      v-else-if="f.kind === '附件' && filePaths.has(r.cells[f.id])"
                      :href="attachmentUrl(r.cells[f.id])"
                      download
                      >{{ show(r, f) }}</a
                    >
                    <MiniCellText v-else :text="show(r, f)" :field="f.name" :search="view.filter" />
                  </td>
                  <td>
                    <RecordActions
                      :name="shortName(headline(r))"
                      :disabled="saving || reading || !!transfer || !!pending.length"
                      removable
                      @edit="begin(r)"
                      @remove="removeRow(r)"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
            <article
              v-else
              v-for="r in g.items.slice(0, limit)"
              :key="r.id"
              class="mini-card"
              :draggable="canDrop"
              @dragstart="dragRow = r.id"
              @dragend="dragRow = ''"
            >
              <header class="mini-card-title">
                <h4>
                  <MiniCellText
                    :text="headline(r)"
                    :field="headlineField?.name ?? '名称'"
                    :search="view.filter"
                  />
                </h4>
                <RecordActions
                  :name="shortName(headline(r))"
                  :disabled="saving || reading || !!transfer || !!pending.length"
                  removable
                  @edit="begin(r)"
                  @remove="removeRow(r)"
                />
              </header>
              <table
                v-if="cardFields.length"
                class="mini-card-fields"
                :aria-label="shortName(headline(r))"
              >
                <tbody>
                  <tr v-for="f in cardFields" :key="f.id">
                    <th scope="row">{{ f.name }}</th>
                    <td>
                      <button
                        v-if="f.kind === '关联' && linkOptions.has(r.cells[f.id])"
                        @click="linked(r.cells[f.id])"
                      >
                        {{ show(r, f) }}</button
                      ><a
                        v-else-if="f.kind === '附件' && filePaths.has(r.cells[f.id])"
                        :href="attachmentUrl(r.cells[f.id])"
                        download
                        >{{ show(r, f) }}</a
                      >
                      <a
                        v-else-if="
                          f.kind === '网址' && r.cells[f.id] && !validateCell(f, r.cells[f.id])
                        "
                        :href="r.cells[f.id]"
                        target="_blank"
                        rel="noopener noreferrer"
                        >{{ show(r, f) }}</a
                      >
                      <MiniCellText
                        v-else
                        :text="show(r, f) || '—'"
                        :field="f.name"
                        :search="view.filter"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </article>
          </div>
          <button v-if="!windowed && g.items.length > limit" @click="limit += 50">继续显示</button>
          <button
            v-if="windowed && matched && offset + rows.length < matched.total"
            @click="turnPage(1)"
          >
            查看下一页
          </button>
          <button
            v-if="canDrop && groupField"
            @click="begin(undefined, { field: groupField, value: g.key })"
          >
            在此列录入
          </button>
        </section>
      </div>
      <button v-if="groups.length > groupLimit" @click="groupLimit += 24">加载更多分组</button>
    </template>
  </section>
</template>

<style scoped>
.mini-pages {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px clamp(4px, 1vw, 12px);
  font-size: 14px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.mini-data .mini-pages button {
  padding-inline: 8px;
}
.dependency-warning {
  margin-bottom: 14px;
  overflow-wrap: anywhere;
  border-color: var(--ui-danger-text);
}
.dependency-warning .ui-section-heading {
  gap: 8px;
  flex-wrap: wrap;
}
.dependency-warning button {
  white-space: normal;
  overflow-wrap: anywhere;
}

.mini-data {
  container: mini-data / inline-size;
  position: relative;
  min-width: 0;
}
.mini-data > .mini-location {
  --mini-tools-width: 154px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  max-width: 640px;
  gap: 8px;
  align-items: stretch;
}
.mini-location.mini-has-table {
  margin-inline-end: calc(var(--mini-tools-width) + 8px);
}
.mini-location select {
  width: 100%;
  text-overflow: ellipsis;
  font-weight: 600;
}
.mini-data .mini-tools {
  padding: 0;
  border: none;
  background: transparent;
  margin: 0;
}
.mini-tools .mini-tools-title,
.mini-data .ui-toolbar button:not(.accent) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.mini-tools-title::-webkit-details-marker {
  display: none;
}
.mini-tools .mini-tools-title {
  position: absolute;
  inset-block-start: 0;
  inset-inline-end: 0;
  min-height: var(--ui-control);
  width: 154px;
  box-sizing: border-box;
  font-size: var(--ui-body);
  font-weight: 500;
  border: 1px solid var(--ui-field-line);
  background: var(--surface);
  border-radius: var(--ui-radius);
}
.mini-tools[open] .mini-tools-title {
  color: var(--blue);
  background: var(--blue-soft);
  border-color: var(--blue);
}
.mini-small {
  display: none;
}
.mini-tools-body,
.mini-toolbar,
.mini-filters,
.mini-blank {
  margin-block: var(--ui-gap);
}
.mini-data .mini-import {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  min-height: var(--ui-control);
  color: var(--blue);
  border: 1px solid var(--ui-field-line);
  border-radius: var(--ui-radius);
  cursor: pointer;
}
.mini-import:not(.disabled):hover {
  background: var(--blue-soft);
}
.mini-import:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.mini-import.disabled {
  opacity: 0.55;
  cursor: default;
}
.mini-import input[type='file'] {
  position: absolute;
  inset: 0;
  height: 100%;
  width: 100%;
  opacity: 0;
  cursor: inherit;
}
.mini-tool-sections {
  display: grid;
  gap: var(--ui-gap);
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  align-items: start;
  margin-bottom: var(--ui-gap);
}
.mini-tool-sections details {
  margin: 0;
}
.mini-tools-body code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mini-tools-body h3 {
  margin-block: var(--ui-pad) var(--ui-gap);
}
.mini-tools-body label {
  overflow-wrap: anywhere;
}
.mini-tools-body .line > input {
  flex: 1 1 160px;
}
.mini-toolbar .mini-query {
  flex: 1 1 150px;
}
.mini-data .mini-icon {
  padding-inline: 0;
  width: var(--ui-control);
}
.mini-data .mini-toolbar .mini-add {
  margin-left: auto;
}
.mini-data .mini-filters {
  background: var(--surface);
  padding: var(--ui-gap);
  border-radius: var(--ui-radius);
}
.mini-views > span {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
}
.mini-data .mini-views > span > button:first-child {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-start-end-radius: 0;
  border-end-end-radius: 0;
}
.mini-views > span > button:last-child {
  border-start-start-radius: 0;
  border-end-start-radius: 0;
  margin-inline-start: -1px;
}
.mini-data .mini-views button[aria-pressed='true'] {
  color: var(--blue);
  background: var(--blue-soft);
  border-color: var(--blue);
}
.mini-filters select {
  max-width: min(100%, 300px);
}
.mini-data .mini-empty {
  padding-block: var(--ui-pad);
}
.mini-bulk {
  margin-block: 8px;
}
.mini-bulk button {
  font-size: 14px;
  color: var(--blue);
}
.mini-group-heading {
  gap: 6px;
  margin-bottom: var(--ui-gap);
}
.mini-group-heading h3 {
  margin: 0;
}
.mini-group-heading .mini-stats {
  background: none;
  border: 0;
  padding: 0;
  margin: 0;
  color: var(--muted);
  font-size: var(--ui-caption);
}
.mini-stats summary {
  padding-block: 5px;
  color: var(--blue);
}
.mini-group-heading .mini-stats[open] {
  width: 100%;
  background: var(--surface);
  padding: 0 var(--ui-gap);
}
.mini-data .mini-grid {
  border-collapse: separate;
  border-spacing: 0;
  isolation: isolate;
}
.mini-grid th,
.mini-grid td {
  min-width: 110px;
  overflow-wrap: anywhere;
}
.mini-grid :is(td, th):first-child {
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: 158px;
  max-width: 220px;
  background: var(--panel);
  box-shadow: 1px 0 var(--border);
  font-weight: 600;
}
.mini-grid :is(td, th):last-child {
  position: sticky;
  right: 0;
  z-index: 1;
  background: var(--panel);
  box-shadow: -1px 0 var(--border);
  width: calc(var(--ui-control) + 10px);
  min-width: calc(var(--ui-control) + 10px);
  padding: 5px;
  text-align: center;
}
.mini-grid thead th:is(:first-child, :last-child) {
  background: var(--surface);
}
.mini-grid tbody tr:hover td {
  background: var(--surface);
}
.mini-card-title {
  display: flex;
  gap: 8px;
  justify-content: space-between;
  align-items: center;
}
.mini-card-title h4 {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: var(--ui-section);
}
.mini-data .mini-card-fields {
  table-layout: fixed;
  margin-top: 4px;
}
.mini-data .mini-card-fields :is(th, td) {
  min-width: 0;
  max-width: none;
  padding: 4px 0;
  border: 0;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.mini-data .mini-card-fields th {
  width: 33%;
  padding-right: 8px;
  background: transparent;
  color: var(--muted);
  font-size: var(--ui-caption);
  font-weight: 500;
}
.mini-data .mini-card-fields td {
  font-size: var(--ui-body);
}
.mini-data :is(.mini-grid, .mini-card-fields) a {
  color: var(--blue);
}
.mini-data :is(.mini-grid, .mini-card-fields) td > :is(a, button:not(.record-action-trigger)) {
  max-height: 6em;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: start;
  overflow-wrap: anywhere;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
}
.mini-data .board {
  overscroll-behavior-x: contain;
  scroll-snap-type: x proximity;
}
.mini-data .board > section {
  scroll-snap-align: start;
}
@container mini-data (max-width: 619px) {
  .mini-data .mini-location {
    --mini-tools-width: 72px;
    gap: 5px;
  }
  .mini-location.mini-has-table {
    margin-inline-end: 77px;
  }
  .mini-location select {
    padding-inline: 5px;
  }
  .mini-tools .mini-tools-title {
    width: 72px;
    gap: 4px;
  }
  .mini-small {
    display: inline;
  }
  .mini-wide {
    display: none;
  }
  .mini-toolbar {
    gap: 6px;
  }
  .mini-toolbar .mini-query {
    display: none;
  }
  .mini-toolbar .mini-query.exposed {
    display: block;
    order: 1;
    flex-basis: 100%;
  }
  .mini-data .mini-save {
    padding-inline: 0;
    width: var(--ui-control);
  }
  .mini-data .mini-filter,
  .mini-data .mini-add {
    padding-inline: 8px;
  }
  .mini-grid :is(td, th):first-child {
    min-width: 112px;
    max-width: 126px;
    width: 34%;
  }
  .mini-grid :is(td, th) {
    padding-inline: 6px;
  }
  .mini-data .mini-card-fields th {
    font-size: 13px;
  }
  .mini-group-heading .mini-stats {
    font-size: 14px;
  }
  .mini-data .mini-tool-sections {
    grid-template-columns: minmax(0, 1fr);
  }
  .mini-data .mini-tool-sections details {
    padding: 8px 10px;
  }
}
/* A narrow pair of selects otherwise leaves only two characters per name. */
@container mini-data (max-width: 380px) {
  .mini-data .mini-location.mini-has-table {
    margin-inline-end: 0;
    grid-template-columns: minmax(0, 1fr) var(--ui-control) var(--mini-tools-width);
  }
  .mini-location.mini-has-table select:nth-child(2) {
    grid-column: 1 / -1;
    grid-row: 2;
  }
  .mini-location.mini-has-table .mini-icon {
    grid-column: 2;
    grid-row: 1;
  }
}
@container mini-data (max-width:342px) {
  .mini-toolbar .mini-filter span {
    display: none;
  }
  .mini-data .mini-filter {
    width: var(--ui-control);
  }
  .mini-toolbar select {
    padding-inline: 6px;
  }
  .mini-grid :is(td, th):first-child {
    min-width: 98px;
    max-width: 106px;
  }
}
.mini-message {
  white-space: pre-line;
}
.mini-cell {
  min-width: 0;
}
.mini-cell :is(input, select, output) {
  display: block;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.mini-cell [aria-invalid='true'] {
  border-color: var(--ui-danger-text);
}
.mini-calendar {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 4px;
  text-align: center;
}
.mini-calendar button {
  min-width: 0;
  min-height: 48px;
  display: flex;
  justify-content: space-between;
  gap: 4px;
  padding: 8px;
  align-items: center;
}
.mini-calendar button strong {
  font-size: 0.8em;
  background: var(--blue-soft);
  color: var(--blue);
  border-radius: 50%;
  min-width: 1.7em;
  padding: 2px;
}
.mini-calendar .today {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}
.mini-calendar .outside {
  opacity: 0.62;
}
.board {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: min(320px, 90%);
  gap: 12px;
  overflow-x: auto;
  align-items: stretch;
}
.mini-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
  gap: 8px;
}
.mini-card {
  background: var(--panel);
  border: 1px solid var(--studio-line);
  border-radius: 10px;
  padding: 12px;
  min-width: 0;
}
.mini-card[draggable='true'] {
  cursor: grab;
}
.mini-card h4 {
  margin: 0;
}
@media (max-width: 560px) {
  .mini-calendar button {
    flex-direction: column;
    justify-content: center;
    min-height: 54px;
    padding: 4px;
    gap: 1px;
  }
  .mini-calendar > strong {
    font-size: 12px;
  }
}
</style>
