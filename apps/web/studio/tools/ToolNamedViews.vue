<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import type { ToolData } from '../../../../shared/personal-tools';
import {
  viewIssue,
  type ToolViewConfig,
  type ToolViewList,
} from '../../../../shared/tool-presentation';
import { api } from '../../api';
import { useShortcuts } from '../../object-shortcuts';
import Icon from '../../components/Icon.vue';

const props = defineProps<{
  data: ToolData;
  viewId?: string;
  current: ToolViewConfig;
  disabled: boolean;
}>();
const emit = defineEmits<{
  apply: [config?: ToolViewConfig];
  select: [id?: string, replace?: boolean];
}>();
const views = ref<ToolViewList>(props.data.views || { version: 0, items: [] });
const active = ref(''),
  name = ref(''),
  editor = ref<'new' | 'update' | 'remove'>(),
  field = ref<HTMLInputElement>();
const busy = ref(false),
  warning = ref(''),
  message = ref('');
const shortcuts = useShortcuts();
const selected = computed(() => views.value.items.find((v) => v.id === active.value));
const isDefault = computed(() => !!selected.value && views.value.defaultId === active.value);
const target = computed(() =>
  shortcuts?.catalog.value.find(
    (t) => t.destination.run === props.data.id && t.destination.toolView === active.value,
  ),
);
const pinned = computed(() => !!target.value && shortcuts?.ids.value.includes(target.value.id));
const incompatible = computed(() =>
  selected.value ? viewIssue(selected.value.config, props.data.fields) : '',
);
const dirty = computed(
  () =>
    !!selected.value &&
    JSON.stringify(normalize(selected.value.config)) !== JSON.stringify(normalize(props.current)),
);
const changedName = computed(() =>
  editor.value === 'new'
    ? !!name.value.trim()
    : editor.value === 'update' && name.value !== selected.value?.name,
);
function normalize(config: ToolViewConfig) {
  const { query, filters, sort, desc, layout, date, relative, start, end, pane, compare } = config;
  return {
    query,
    filters: Object.entries(filters)
      .filter(([, v]) => v)
      .sort(),
    sort,
    desc,
    layout,
    date,
    relative,
    start: relative === '指定日期' ? start : '',
    end: relative === '指定日期' ? end : '',
    pane,
    compare,
  };
}
function set(id?: string, navigate = false, replace = false) {
  editor.value = undefined;
  active.value = id || '';
  message.value = warning.value = '';
  if (id && !selected.value) {
    warning.value = '这份视图不存在或已移除，已恢复工具初始布局。';
    emit('apply');
  } else if (incompatible.value) {
    warning.value = incompatible.value + '，未套用过期条件。可更新或删除该视图。';
    emit('apply');
  } else emit('apply', selected.value?.config);
  if (navigate) emit('select', id, replace);
}
function switchTo(event: Event) {
  const el = event.target as HTMLSelectElement;
  const id = el.value;
  if (!requestLeave()) {
    el.value = active.value;
    return;
  }
  set(id || undefined, true);
}
onMounted(() => {
  const id = props.viewId || views.value.defaultId;
  if (id) set(id);
});
watch(
  () => props.viewId,
  (id) => {
    if ((id || '') !== active.value) set(id || views.value.defaultId);
  },
);
function begin(mode: 'new' | 'update' | 'remove') {
  editor.value = mode;
  name.value = mode === 'update' ? selected.value?.name || '' : '';
  warning.value = message.value = '';
  nextTick(() => field.value?.focus());
}
async function save(action: 'save' | 'default' | 'delete') {
  if (busy.value || props.disabled) return;
  const previous = selected.value;
  const selectedTarget = target.value,
    removePin = !!pinned.value;
  const id = editor.value === 'new' ? crypto.randomUUID() : previous?.id;
  if (!id) return;
  if (action === 'save') {
    const issue = viewIssue(props.current, props.data.fields);
    if (issue) {
      warning.value = issue;
      return;
    }
    if (!name.value.trim() || props.current.query.length > 512) {
      warning.value = '请填写视图名称，搜索词不能超过 512 字。';
      return;
    }
  }
  warning.value = message.value = '';
  busy.value = true;
  try {
    const payload =
      action === 'save'
        ? {
            action,
            view: { id, name: name.value.trim(), config: props.current },
            overwrite: editor.value === 'update',
          }
        : { action, id: action === 'default' && isDefault.value ? null : id };
    const { scope, version } = props.data;
    views.value = await api<ToolViewList>(
      '/api/studio/tools/' + encodeURIComponent(props.data.id) + '/views',
      'POST',
      { ...payload, scope, version, revision: views.value.version },
    );
    editor.value = undefined;
    if (action === 'delete') {
      if (removePin && selectedTarget) shortcuts?.toggle(selectedTarget);
      set(views.value.defaultId, true, true);
      message.value = '已删除视图，记录保持不变。';
    } else if (action === 'save') {
      set(id, true, true);
      message.value = '视图已保存。';
    } else message.value = isDefault.value ? '已设为默认视图。' : '已取消默认视图。';
    await shortcuts?.refresh();
  } catch (e) {
    warning.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
async function togglePin() {
  if (!shortcuts || !active.value || busy.value) return;
  busy.value = true;
  try {
    if (!target.value) await shortcuts.refresh();
    if (!target.value) {
      warning.value = '视图目录尚未更新，请刷新后重试。';
      return;
    }
    shortcuts.toggle(target.value);
    warning.value = shortcuts.error.value;
    message.value = pinned.value ? '已固定到此浏览器的工作台。' : '已从工作台取消固定。';
  } finally {
    busy.value = false;
  }
}
function requestLeave() {
  return !busy.value && (!changedName.value || confirm('放弃未保存的视图名称？'));
}
defineExpose({ requestLeave, hasUnsavedChanges: () => busy.value || changedName.value });
</script>
<template>
  <section class="named-views" aria-label="工具命名视图">
    <div class="view-line">
      <select
        v-if="views.items.length"
        aria-label="选择工具视图"
        :value="active"
        :disabled="busy || disabled"
        @change="switchTo"
      >
        <option value="">工具初始视图</option>
        <option v-for="v in views.items" :key="v.id" :value="v.id">
          {{ v.name }}{{ v.id === views.defaultId ? ' · 默认' : '' }}
        </option>
      </select>
      <button type="button" v-if="!editor" :disabled="busy || disabled" @click="begin('new')">
        <Icon name="plus" :size="15" />{{ selected ? '另存视图' : '保存为视图' }}
      </button>
      <template v-if="selected && !editor">
        <button type="button" :disabled="busy || disabled" @click="begin('update')">
          更新视图
        </button>
        <button
          type="button"
          v-if="shortcuts"
          :disabled="busy || disabled || !!incompatible"
          :aria-pressed="!!pinned"
          @click="togglePin"
        >
          <Icon :name="pinned ? 'check' : 'star'" :size="15" />{{
            pinned ? '取消固定' : '固定到工作台'
          }}
        </button>
        <button
          type="button"
          v-if="dirty && !incompatible"
          :disabled="busy || disabled"
          @click="set(active)"
        >
          还原筛选
        </button>
        <details>
          <summary>管理视图</summary>
          <div class="view-line">
            <button
              type="button"
              :disabled="busy || disabled || !!incompatible"
              @click="save('default')"
            >
              {{ isDefault ? '取消默认' : '设为默认' }}
            </button>
            <button
              type="button"
              :disabled="busy || disabled"
              class="remove"
              @click="begin('remove')"
            >
              删除视图
            </button>
          </div>
        </details>
      </template>
    </div>
    <form
      v-if="editor"
      class="view-form"
      @submit.prevent="save(editor === 'remove' ? 'delete' : 'save')"
    >
      <span v-if="editor === 'remove'"
        >删除视图「{{ selected?.name }}」及本机固定入口？不会删除数据记录。</span
      >
      <template v-else>
        <input
          aria-label="视图名称"
          ref="field"
          placeholder="视图名称"
          maxlength="48"
          autocomplete="off"
          required
          v-model="name"
          :disabled="busy"
        />
        <small
          >保存搜索词、筛选、排序、{{
            current.relative
          }}、统计对比和展示方式，仅当前知识库账号可用。</small
        >
      </template>
      <div class="view-line">
        <button type="submit" :disabled="busy || disabled" class="tool-primary">
          {{
            editor === 'remove' ? '确认删除视图' : editor === 'update' ? '保存视图修改' : '保存视图'
          }}
        </button>
        <button
          type="button"
          :disabled="busy"
          @click="
            editor = undefined;
            warning = '';
          "
        >
          取消
        </button>
      </div>
    </form>
    <small v-if="warning" role="alert">{{ warning }}</small>
    <small v-else-if="message" role="status">{{ message }}</small>
  </section>
</template>
<style scoped>
.named-views .view-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.named-views .view-line button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  justify-content: center;
}
.named-views .view-line select {
  max-width: min(260px, 100%);
  flex: 0 1 224px;
}
.named-views .view-line .remove {
  color: var(--ui-danger-text);
}
.named-views .view-form {
  padding: 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  display: grid;
  gap: 10px;
  margin-top: 8px;
}
.named-views summary {
  padding: 8px;
  color: var(--tool-ink);
  cursor: pointer;
  min-height: var(--ui-control);
}
.named-views details[open] {
  flex-basis: 100%;
}
.named-views .view-form input {
  max-width: 420px;
  width: 100%;
}
.named-views small {
  display: block;
  color: var(--muted);
  font-size: 13px;
}
.named-views small[role='alert'] {
  color: var(--ui-danger-text);
}
@container board (max-width:600px) {
  .named-views .view-line select {
    flex: 1 1 100%;
    max-width: 100%;
    font-size: 16px;
  }
  .named-views .view-line button {
    flex: auto;
    font-size: 13px;
    min-height: 42px;
    padding-inline: 7px;
  }
  .named-views .view-line {
    gap: 6px;
  }
}
</style>
