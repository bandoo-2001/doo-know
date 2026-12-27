<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { MiniField, MiniRow } from '../../../shared/studio';
import {
  canFill,
  matchingGroups,
  fillRows,
  type BatchFill,
  type RowReferences,
} from '../../../shared/mini-batch';
import { enumValues, numericKinds } from '../../../shared/mini-fields';

const props = defineProps<{
  fields: MiniField[];
  rows: MiniRow[];
  pageIds?: string[];
  references: RowReferences;
  submit: (value: BatchFill) => Promise<void>;
  tool?: boolean;
}>();
const emit = defineEmits<{ close: [] }>();
const dialog = ref<HTMLDialogElement>();
const body = ref<HTMLElement>();
const fields = computed(() => props.fields.filter(canFill));
const first = fields.value.find((f) => f.kind === '文本') ?? fields.value[0];
const checkId = ref(first?.id || '');
const matchOnly = ref(false);
const selected = ref(new Set<string>());
const fieldId = ref(fields.value[0]?.id || '');
const field = computed(() => fields.value.find((f) => f.id === fieldId.value));
const value = ref('');
const limit = ref(40);
const preview = ref(false);
const busy = ref(false);
const error = ref('');
const duplicates = computed(() => matchingGroups(props.rows, checkId.value));
const labels = computed(() => {
  const map = new Map<string, number>();
  duplicates.value.forEach((items, index) => {
    for (const row of items) map.set(row.id, index + 1);
  });
  return map;
});
const source = computed(() => (matchOnly.value ? duplicates.value.flat() : props.rows));
const inPage = computed(() => {
  const ids = new Set(props.pageIds || []);
  return source.value.filter((row) => ids.has(row.id));
});
const split = computed(() => !!props.pageIds && props.pageIds.length < props.rows.length);
const range = ref<'本页' | '全部匹配' | '手动勾选'>('手动勾选');
function chooseRows(all: boolean) {
  selected.value = new Set((all ? source.value : inPage.value).map((row) => row.id));
  range.value = all ? '全部匹配' : '本页';
}
const checked = computed(() => source.value.filter((row) => selected.value.has(row.id)));
const edited = computed(() =>
  checked.value.filter((r) => (r.cells[fieldId.value] ?? '') !== value.value),
);
const items = computed(() => {
  if (preview.value) return edited.value;
  if (!split.value || matchOnly.value) return source.value;
  const page = new Set(props.pageIds);
  return [...inPage.value, ...source.value.filter((row) => !page.has(row.id))];
});
const referenced = computed(() => edited.value.filter((row) => props.references[row.id]).length);
const focused = computed(() => props.fields.find((f) => f.id === checkId.value)?.name);
function reset() {
  selected.value = new Set();
  error.value = '';
  limit.value = 40;
  preview.value = false;
}
watch([checkId, matchOnly], reset);
watch(fieldId, () => {
  value.value = '';
  error.value = '';
});
watch(value, () => {
  error.value = '';
});
function toggle(id: string) {
  range.value = '手动勾选';
  if (selected.value.has(id)) selected.value.delete(id);
  else selected.value.add(id);
}
function close() {
  if (busy.value) return;
  dialog.value?.close();
  emit('close');
}
function back() {
  if (busy.value) return;
  if (preview.value) {
    preview.value = false;
    error.value = '';
  } else close();
}
async function review() {
  if (busy.value || !field.value) return;
  error.value = '';
  const change = { ids: checked.value.map((r) => r.id), field: fieldId.value, value: value.value };
  try {
    fillRows(props.rows, fields.value, change, props.tool);
    if (!preview.value) {
      preview.value = true;
      limit.value = 40;
      await nextTick();
      body.value?.scrollTo(0, 0);
      return;
    }
    busy.value = true;
    await props.submit(change);
    busy.value = false;
    close();
  } catch (e) {
    busy.value = false;
    error.value = (e as Error).message;
  }
}
onMounted(() => dialog.value?.showModal());
</script>

<template>
  <dialog
    ref="dialog"
    aria-label="批量编辑与查重"
    class="batch-records"
    @cancel.prevent="back"
    @keydown.stop
  >
    <header>
      <h3>{{ preview ? '核对批量修改' : '批量编辑与查重' }}</h3>
      <button type="button" :disabled="busy" @click="close">取消</button>
    </header>
    <div class="batch-body" ref="body">
      <template v-if="!preview">
        <p>
          当前筛选范围共
          {{ rows.length }}
          条，包含未翻到的记录。查重忽略空值、首尾空格和字母大小写，不会自动删除记录。
        </p>
        <div class="batch-pair">
          <label
            >查重字段
            <select v-model="checkId">
              <option v-for="f in fields" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
          </label>
          <button type="button" :aria-pressed="matchOnly" @click="matchOnly = !matchOnly">
            {{ matchOnly ? '返回筛选结果' : '只看重复项' }} · {{ duplicates.length }} 组
          </button>
        </div>
        <div class="batch-pair" v-if="field">
          <label
            >填写字段
            <select v-model="fieldId">
              <option v-for="f in fields" :key="f.id" :value="f.id">{{ f.name }}</option>
            </select>
          </label>
          <label
            >统一填写为
            <select v-if="field.kind === '枚举'" v-model="value">
              <option value="">{{ field.required ? '请选择' : '清空' }}</option>
              <option v-for="v in enumValues(field)" :value="v" :key="v">{{ v }}</option>
            </select>
            <input
              v-else
              :value="value"
              @input="value = ($event.target as HTMLInputElement).value"
              maxlength="16384"
              :type="
                field.kind === '日期' ? 'date' : numericKinds.has(field.kind) ? 'number' : 'text'
              "
              :placeholder="field.required ? '必填' : '留空将清空所选值'"
            />
          </label>
        </div>
        <div class="batch-actions">
          <button type="button" v-if="split" :disabled="!inPage.length" @click="chooseRows(false)">
            选择本页 {{ inPage.length }} 条
          </button>
          <button type="button" @click="chooseRows(true)">
            {{ split ? '全部匹配 ' + source.length + ' 条' : '全选当前结果' }}
          </button>
          <button type="button" :disabled="!selected.size" @click="selected.clear()">
            取消全选
          </button>
          <span v-if="matchOnly">按「{{ focused }}」分组</span>
          <span v-else-if="split">本页记录排在前面，可跨页勾选</span>
        </div>
      </template>
      <div v-else class="batch-summary">
        <strong>将「{{ field?.name }}」改为 {{ value || '（清空）' }}</strong>
        <p>范围 · {{ range }} {{ checked.length }} 条{{ matchOnly ? '（仅重复项）' : '' }}</p>
        <p>仅保留本入口最近一次填写的撤销记录，有效期 30 天。</p>
        <p>
          修改 {{ edited.length }} 条，跳过 {{ checked.length - edited.length }} 条相同值。 其中
          {{ referenced }} 条被其他记录引用，引用关系将保留。其他字段不变。
        </p>
      </div>
      <p v-if="!items.length">当前范围没有{{ matchOnly ? '重复' : '匹配' }}记录。</p>
      <label
        v-for="r in items.slice(0, limit)"
        :key="r.id"
        class="batch-row"
        :class="{ checked: selected.has(r.id) }"
      >
        <input
          v-if="!preview"
          type="checkbox"
          :checked="selected.has(r.id)"
          @change="toggle(r.id)"
        />
        <span>
          <strong>{{ (first && r.cells[first.id]) || '未命名记录' }}</strong>
          <small v-if="labels.has(r.id)"
            >第 {{ labels.get(r.id) }} 组 · {{ focused }} {{ r.cells[checkId] }}</small
          >
          <small v-if="references[r.id]">被 {{ references[r.id] }} 条记录引用</small>
          <span class="batch-value"
            >{{ field?.name }} · {{ r.cells[fieldId] || '（空）'
            }}<b v-if="preview"> → {{ value || '（清空）' }}</b></span
          >
        </span>
      </label>
      <button v-if="limit < items.length" type="button" @click="limit += 40">显示更多记录</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <footer>
      <button v-if="preview" type="button" :disabled="busy" @click="back">返回调整</button>
      <span v-else>已选 {{ checked.length }} 条</span>
      <button
        type="button"
        class="accent"
        :disabled="busy || !checked.length || !field"
        @click="review"
      >
        {{ busy ? '正在保存…' : preview ? '确认修改 ' + edited.length + ' 条' : '预览修改' }}
      </button>
    </footer>
  </dialog>
</template>

<style scoped>
.batch-records {
  width: min(690px, 95vw);
  max-width: 95vw;
  max-height: 90dvh;
  margin: auto;
  padding: 0;
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  overflow-wrap: anywhere;
}
.batch-records[open] {
  display: flex;
  flex-direction: column;
}
.batch-records::backdrop {
  background: rgb(5 15 36 / 32%);
}
.batch-body {
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 var(--ui-pad);
}
.batch-records :is(footer, header),
.batch-actions {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.batch-records :is(footer, header) {
  justify-content: space-between;
  padding: 12px var(--ui-pad);
}
.batch-records h3 {
  font-size: var(--ui-section);
  margin: 0;
}
.batch-records footer {
  padding-bottom: max(12px, env(safe-area-inset-bottom));
  border-top: 1px solid var(--border);
}
.batch-pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: end;
}
.batch-records .batch-pair label {
  min-width: 0;
  color: var(--muted);
  font-size: 14px;
}
.batch-pair :is(select, input) {
  width: 100%;
  display: block;
  font-size: 16px;
  color: var(--text);
}
.batch-pair,
.batch-actions,
.batch-summary {
  margin-bottom: 12px;
}
.batch-records button[aria-pressed='true'],
.batch-records button.accent {
  background: var(--blue);
  color: var(--on-accent);
}
.batch-records .batch-row {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 10px 8px;
  border-top: 1px solid var(--border);
}
.batch-row.checked {
  background: var(--blue-soft);
}
.batch-row input {
  flex: none;
}
.batch-row small {
  margin-left: 8px;
  font-size: var(--ui-caption);
  color: var(--muted);
}
.batch-row .batch-value {
  display: block;
  margin-top: 4px;
  font-size: 14px;
  white-space: pre-wrap;
}
.batch-row b {
  color: var(--blue);
}
.batch-records > [role='alert'] {
  padding-inline: var(--ui-pad);
  max-height: 16dvh;
  overflow: auto;
  color: var(--ui-danger-text);
}
@media (max-width: 540px) {
  .batch-records :is(button, input:not([type='checkbox']), select) {
    min-height: 44px;
    padding-inline: 7px;
  }
  .batch-actions button {
    flex: 1;
  }
}
</style>
