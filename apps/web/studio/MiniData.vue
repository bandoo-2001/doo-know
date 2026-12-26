<script setup lang="ts">
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue';
import {
  fieldKinds,
  type Studio,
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

const props = defineProps<{
  data: Studio;
  scope: string;
  links: { id: string; title: string }[];
  files: string[];
  saving?: boolean;
}>();
const emit = defineEmits<{ save: []; link: [id: string] }>();
const lastTableKey = 'dooknow.mini.selection:' + props.scope;
function selection() {
  try {
    const saved = JSON.parse(localStorage.getItem(lastTableKey) || 'null');
    const database = props.data.databases.find((d) => d.id === saved?.database);
    const selected = database?.tables.find((t) => t.id === saved?.table);
    if (database && selected) return { database: database.id, table: selected.id };
  } catch {
    /* Keep the initial selection in this session when storage is unavailable. */
  }
  return { database: '', table: '' };
}
const initial = selection();
const dbId = ref(initial.database),
  tableId = ref(initial.table),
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
const summaryFields = computed(
  () => table.value?.fields.filter((f) => numericKinds.has(f.kind) || f.kind === '公式') || [],
);
const isNumeric = (field: MiniField) => numericKinds.has(field.kind);
const selectedDate = computed(
  () => dateFields.value.find((f) => f.id === view.value.group) || dateFields.value[0],
);
const dateFields = computed(() => table.value?.fields.filter((f) => f.kind === '日期') || []);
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
const linkOptions = computed(() => miniLinks(props.data.databases, props.links));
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
    reading.value ||
    !!transfer.value ||
    !!pending.value.length ||
    fieldDirty.value ||
    recordDirty.value
  );
}
function requestLeave() {
  return !hasUnsavedChanges() || confirm('放弃未保存的字段、记录或待导入数据？');
}
defineExpose({ hasUnsavedChanges, requestLeave });
function resetTable() {
  ++readGeneration;
  reading.value = false;
  edit.value = undefined;
  pending.value = [];
  transfer.value = undefined;
  resetForm();
  view.value = defaultView();
  message.value = '';
  badField.value = '';
  limit.value = 50;
  groupLimit.value = 24;
  day.value = '';
  month.value = currentMonth();
}
onBeforeUnmount(() => {
  ++readGeneration;
});
watch(
  [() => db.value?.id, () => table.value?.id, () => props.saving],
  ([database, table, saving]) => {
    if (!database || !table || saving) return;
    try {
      localStorage.setItem(lastTableKey, JSON.stringify({ database, table }));
    } catch {
      /* optional preference */
    }
  },
  { immediate: true },
);
watch(() => table.value?.id, resetTable, { flush: 'sync' });
watch(
  () => [view.value.mode, view.value.group, view.value.filter],
  () => {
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
);
function switchContext(event: Event, kind: '库' | '表') {
  const select = event.target as HTMLSelectElement;
  if (!requestLeave()) {
    select.value = kind === '库' ? db.value.id : table.value.id;
    return;
  }
  if (kind === '库') {
    dbId.value = select.value;
    tableId.value = '';
  } else tableId.value = select.value;
}
function readName(promptText: string, used: string[], original = '') {
  const name = prompt(promptText, original)?.trim();
  if (!name) return;
  if (name.length > 120 || /[\r\n\t]/.test(name) || (name !== original && used.includes(name))) {
    message.value = '名称不能重复，请填写 1 至 120 字符的单行内容';
    return;
  }
  return name;
}
function fit(databases: Studio['databases']) {
  if (new TextEncoder().encode(JSON.stringify({ ...props.data, databases })).byteLength > 1800000) {
    message.value = '此次修改将超过工作台的 1.8 MB 限制，请先缩减记录或分批整理。';
    return false;
  }
  return true;
}
function createDb() {
  if (!requestLeave()) return;
  if (props.data.databases.length >= 100) {
    message.value = '最多可建 100 个数据库';
    return;
  }
  const name = readName(
    '数据库名称',
    props.data.databases.map((d) => d.name),
  );
  if (!name) return;
  const item = { id: uuid(), name, tables: [newTable('资料')] };
  if (!fit([...props.data.databases, item])) return;
  props.data.databases.push(item);
  dbId.value = item.id;
  tableId.value = item.tables[0].id;
  emit('save');
}
function createTable() {
  if (!requestLeave()) return;
  if (db.value.tables.length >= 60) {
    message.value = '每库最多可建 60 张表';
    return;
  }
  const name = readName(
    '新表名称',
    db.value.tables.map((t) => t.name),
  );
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
  tableId.value = t.id;
  emit('save');
}
function rename(kind: '库' | '表') {
  const target = kind === '库' ? db.value : table.value;
  const scope = kind === '库' ? props.data.databases : db.value.tables;
  const name = readName(
    '重命名' + kind,
    scope.map((e) => e.name),
    target.name,
  );
  if (!name || name === target.name) return;
  target.name = name;
  emit('save');
}
function remove(kind: '库' | '表') {
  if (!requestLeave()) return;
  const target = kind === '库' ? db.value : table.value;
  if (
    prompt('将删除其中的全部记录，关联和表单可能失效。请输入「' + target.name + '」确认删除。') !==
    target.name
  )
    return;
  if (kind === '库') props.data.databases = props.data.databases.filter((d) => d.id !== target.id);
  else db.value.tables = db.value.tables.filter((t) => t.id !== target.id);
  emit('save');
}
function commit(next: MiniTable) {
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
function changeSchema(remove = false) {
  if (edit.value || pending.value.length || reading.value || transfer.value) {
    message.value = '请先完成当前录入或导入';
    return;
  }
  const t = table.value,
    f = field.value;
  const prior = t.fields.find((i) => i.id === f.id);
  try {
    const updated = changeField(t, f, remove);
    if (
      remove &&
      !confirm('移除「' + prior?.name + '」及全部行中对应的值？使用这张表的轻应用需重新核对授权。')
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
function begin(row?: MiniRow, seed?: { field: MiniField; value: string }) {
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
function removeRow(row: MiniRow) {
  if (!confirm('删除选中的记录？指向该记录的关联将显示失效。')) return;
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
function linked(value: string) {
  if (!value || !linkOptions.value.has(value)) return;
  if (!value.startsWith('row:')) {
    emit('link', value);
    return;
  }
  if (!requestLeave()) return;
  for (const database of props.data.databases)
    for (const t of database.tables) {
      const row = t.rows.find((r) => 'row:' + r.id === value);
      if (row) {
        dbId.value = database.id;
        tableId.value = t.id;
        begin(row);
        return;
      }
    }
}
const rows = computed(() => (table.value ? orderedRows(table.value, view.value, show) : []));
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
function headline(row: MiniRow) {
  const t = table.value;
  return show(row, t.fields.find((f) => f.kind === '文本') || t.fields[0]) || '未命名记录';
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
function saveView() {
  const name = readName('保存视图名称', [], view.value.name === '默认' ? '' : view.value.name);
  if (!name) return;
  const t = table.value;
  if (t.views.some((v) => v.name === name) && !confirm('覆盖已保存的视图「' + name + '」？'))
    return;
  const item = { ...view.value, name };
  if (commit({ ...t, views: [...t.views.filter((v) => v.name !== name), item] }))
    view.value = { ...item };
}
function removeView(v: MiniView) {
  if (!confirm('移除视图「' + v.name + '」？表内记录保留。')) return;
  const t = table.value;
  commit({ ...t, views: t.views.filter((item) => item.name !== v.name) });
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
        if (fit([...props.data.databases, ...preview.databases])) transfer.value = preview;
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
function exportTransfer() {
  if (
    !confirm(
      '将全部 ' +
        props.data.databases.length +
        ' 个数据库的字段、视图和记录保存到本机 JSON 文件，包含私人记录、关联标识和附件路径。确认导出？',
    )
  )
    return;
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
  dbId.value = first.id;
  tableId.value = first.tables[0]?.id || '';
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
  <div class="line">
    <button class="accent" @click="createDb">新建数据库</button>
    <template v-if="db">
      <select aria-label="选择数据库" :value="db.id" @change="switchContext($event, '库')">
        <option v-for="d in data.databases" :key="d.id" :value="d.id">{{ d.name }}</option>
      </select>
      <select
        v-if="table"
        aria-label="选择数据表"
        :value="table.id"
        @change="switchContext($event, '表')"
      >
        <option v-for="t in db.tables" :key="t.id" :value="t.id">{{ t.name }}</option>
      </select>
      <button @click="createTable">新建表</button>
      <button :disabled="saving || reading" @click="exportTransfer">
        导出全部数据库 JSON（含关联）
      </button>
      <details class="settings">
        <summary>管理库表</summary>
        <div class="line">
          <button @click="rename('库')">重命名库</button
          ><button v-if="table" @click="rename('表')">重命名表</button>
          <button v-if="table" @click="remove('表')">删除表</button
          ><button @click="remove('库')">删除库</button>
        </div>
      </details>
    </template>
  </div>
  <p v-if="message" role="status" class="mini-message">{{ message }}</p>
  <p v-if="!db">创建第一张表，记录项目资料、资产或阅读清单。</p>
  <label v-if="!table"
    >导入关联数据库 JSON
    <input
      type="file"
      accept=".json"
      :disabled="reading || !!transfer || saving"
      @change="ingest"
    />
  </label>
  <section v-if="transfer" class="tile">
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
    <button :disabled="saving || reading || !!edit || fieldDirty" @click="commitTransfer">
      确认追加 {{ transfer.databases.length }} 个数据库
    </button>
    <button @click="transfer = undefined">取消数据库导入</button>
  </div>
  <template v-if="table">
    <details>
      <summary>嵌入笔记</summary>
      <p>在笔记中单独一行粘贴标记。整表会显示全部记录，筛选后请先保存视图并选择对应的标记。</p>
      <p>整表 · <code v-text="miniMarker(table)"></code></p>
      <p v-for="saved in table.views" :key="saved.name">
        {{ saved.name }} · {{ saved.mode }} · <code v-text="miniMarker(table, saved)"></code>
      </p>
      <p>已保存视图会跟随同名视图更新。分享和导出笔记只保留标记。</p>
    </details>
    <details>
      <summary>字段与导入导出</summary>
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
      <p>
        录入文件请使用首行列名。Excel 读取首张工作表，JSON
        支持二维数组及对象数组。公式导出计算结果，导入时重新计算。
      </p>
      <p>
        下方单表文件只保留关联标识。跨表迁移请使用“导出全部数据库 JSON（含关联）”，再由这里导入。
      </p>
      <div class="line">
        <label
          >导入文件
          <input
            type="file"
            accept=".csv,.xlsx,.json"
            :disabled="reading || !!edit || fieldDirty || !!transfer || !!pending.length || saving"
            @change="ingest"
        /></label>
        <label
          ><input type="checkbox" v-model="undoGuards" :disabled="reading" />还原 DooKnow CSV
          安全前缀</label
        >
        <button
          v-for="format in ['csv', 'xlsx', 'json']"
          :key="format"
          @click="exportData(table, format).catch((e) => (message = String(e)))"
        >
          导出 {{ format }}
        </button>
      </div>
      <p v-if="reading">正在检查数据…</p>
      <div v-if="pending.length">
        <p>即将追加 {{ pending.length }} 条，预览前 5 条。</p>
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
          <button :disabled="saving" @click="commitImport">追加 {{ pending.length }} 行</button
          ><button @click="pending = []">取消导入</button>
        </div>
      </div>
    </details>
    <div class="line">
      <button class="accent" @click="begin()" :disabled="reading || !!pending.length || !!transfer">
        录入记录
      </button>
      <select aria-label="展示形式" v-model="view.mode">
        <option>表格</option>
        <option>卡片</option>
        <option>看板</option>
        <option>日历</option>
      </select>
      <input v-model="view.filter" placeholder="筛选记录" aria-label="筛选记录" maxlength="500" />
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
            view.mode === '日历' ? '首个日期字段' : view.mode === '看板' ? '首个枚举字段' : '不分组'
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
      <button @click="saveView">保存当前视图</button>
    </div>
    <div class="line" v-if="table.views.length">
      <button @click="view = defaultView()">默认视图</button>
      <span v-for="v in table.views" :key="v.name"
        ><button @click="view = { ...v }" :aria-pressed="view.name === v.name">{{ v.name }}</button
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
    <p v-if="!groups.length">暂无匹配记录</p>
    <div :class="{ board: view.mode === '看板' }">
      <section
        v-for="g in groups.slice(0, groupLimit)"
        :key="g.key"
        class="tile"
        @dragover.prevent
        @drop.prevent="drop(g.key)"
      >
        <h3>{{ g.label }} · {{ g.items.length }}</h3>
        <p v-for="f in summaryFields" :key="f.id">
          {{ f.name }} · {{ summary(g.items.map((r) => show(r, f))) }}
        </p>
        <div :class="view.mode === '表格' ? 'overflow' : 'mini-cards'">
          <table v-if="view.mode === '表格'">
            <thead>
              <tr>
                <th v-for="f in table.fields" :key="f.id">{{ f.name }}</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in g.items.slice(0, limit)" :key="r.id">
                <td v-for="f in table.fields" :key="f.id">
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
                  <span v-else>{{ show(r, f) }}</span>
                </td>
                <td>
                  <button @click="begin(r)">修改</button><button @click="removeRow(r)">删除</button>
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
            <h4>{{ headline(r) }}</h4>
            <dl>
              <template v-for="f in table.fields" :key="f.id"
                ><dt>{{ f.name }}</dt>
                <dd>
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
                  <template v-else>{{ show(r, f) || '—' }}</template>
                </dd></template
              >
            </dl>
            <button @click="begin(r)">修改</button><button @click="removeRow(r)">删除</button>
          </article>
        </div>
        <button v-if="g.items.length > limit" @click="limit += 50">继续显示</button>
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
</template>

<style scoped>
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
  border-color: #b74135;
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
  background: #5483c42a;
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
.mini-card dl {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
  gap: 4px;
}
.mini-card dt {
  color: var(--muted);
}
.mini-card dd {
  margin: 0;
  overflow-wrap: anywhere;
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
