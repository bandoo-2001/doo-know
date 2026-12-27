<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue';
import { Modal as AModal, Button as AButton } from 'ant-design-vue';
import type { NoteTask, NoteTaskPage } from '../../../shared/note-tasks';
import { api } from '../api';
import { mismatches } from '../task-checks';
import { unlinkedChecks } from '../to-doo-capture';
import Icon from './Icon.vue';
const props = defineProps<{
  noteId: string;
  syncCheck?: (
    item: ReturnType<typeof mismatches>[number],
    direction: 'note' | 'task',
    version: string,
    offset: number,
  ) => Promise<void>;
  inline?: boolean;
  pinned: boolean;
  allChecks?: { text: string; line: number; from: number; to: number }[];
  checks: { text: string; line: number; from: number; to: number }[];
}>();
const emit = defineEmits<{
  close: [];
  pin: [];
  open: [task: NoteTask];
  capture: [selection?: { from: number; to: number; text: string }];
}>();
const state = ref<NoteTaskPage>(),
  busy = ref(false),
  error = ref(''),
  saving = ref('');
const statuses = {
  todo: '待办',
  doing: '进行中',
  done: '已完成',
  blocked: '受阻',
  cancelled: '已取消',
  skipped: '跳过',
};
const pending = computed(() => unlinkedChecks(props.checks, state.value?.items ?? []));
let queuedRefresh = false;
let read: AbortController | undefined;
let stopped = false;
async function load(more = false) {
  if (stopped) return;
  if (busy.value) {
    if (!more) queuedRefresh = true;
    return;
  }
  busy.value = true;
  error.value = '';
  try {
    read = new AbortController();
    const offset = more ? state.value?.items.length : 0;
    const data = await api<NoteTaskPage>(
      '/api/to-doo/note-tasks',
      'POST',
      {
        noteId: props.noteId,
        offset,
      },
      { signal: read.signal },
    );
    if (offset && state.value) {
      if (data.version !== state.value.version) throw Error('任务有变动，请刷新后继续。');
      data.items = [...state.value.items, ...data.items];
    }
    state.value = data;
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = false;
    if (queuedRefresh && !stopped) {
      queuedRefresh = false;
      void load();
    }
  }
}
const conflicts = computed(() =>
  state.value && state.value.items.length === state.value.total
    ? mismatches(props.allChecks || [], state.value.items)
    : [],
);
async function reconcile(item: ReturnType<typeof mismatches>[number], direction: 'note' | 'task') {
  if (!props.syncCheck || saving.value || busy.value || !state.value) return;
  const offset = state.value.items.findIndex((x) => x.occurrence === item.task.occurrence);
  if (offset < 0) return;
  saving.value = item.task.occurrence;
  error.value = '';
  try {
    await props.syncCheck(item, direction, state.value.version, offset);
    if (!stopped) await load();
  } catch (e) {
    if (!stopped) {
      await load();
      error.value = e instanceof Error ? e.message : String(e);
    }
  } finally {
    saving.value = '';
  }
}
async function toggle(t: NoteTask) {
  if (saving.value || busy.value) return;
  saving.value = t.occurrence;
  try {
    await api('/api/to-doo/commands', 'POST', {
      action: 'set_occurrence_status',
      requestId: crypto.randomUUID(),
      payload: {
        id: t.occurrence,
        expectedRevision: t.revision,
        status: t.status === 'done' ? 'todo' : 'done',
      },
    });
    window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    await load();
  } catch (e) {
    error.value = String(e) + '。请刷新核对或在 To Doo 中处理。';
  } finally {
    saving.value = '';
  }
}
function onEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing || saving.value) return;
  event.preventDefault();
  event.stopPropagation();
  emit('close');
}
function reload() {
  if (!saving.value && !document.hidden) void load();
}
onMounted(() => {
  if (!props.inline) document.addEventListener('keydown', onEscape, true);
  window.addEventListener('dooknow-to-doo-changed', reload);
  window.addEventListener('online', reload);
  document.addEventListener('visibilitychange', reload);
  void load();
});
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onEscape, true);
  window.removeEventListener('dooknow-to-doo-changed', reload);
  window.removeEventListener('online', reload);
  document.removeEventListener('visibilitychange', reload);
  stopped = true;
  read?.abort();
});
</script>
<template>
  <component
    :is="inline ? 'details' : AModal"
    v-bind="
      inline
        ? { class: 'pinned-tasks', open: true }
        : {
            open: true,
            title: '关联任务',
            width: 590,
            centered: true,
            footer: null,
            closable: !saving,
          }
    "
    @cancel="!saving && emit('close')"
  >
    <summary v-if="inline">关联任务 {{ state ? state.done + ' / ' + state.total : '' }}</summary>
    <div class="linked">
      <div class="completion">
        <strong role="status">{{
          state ? state.total ? '已完成 ' + state.done + ' / ' + state.total : '暂无关联任务' : busy ? '正在读取…' : '暂无进度'
        }}</strong>
        <progress
          v-if="state?.total"
          :value="state.done"
          :max="state.total"
          aria-label="关联任务进度"
        />
      </div>
      <div class="bar">
        <AButton type="primary" :disabled="!!saving" @click="emit('capture')">新建关联任务</AButton>
        <AButton :disabled="!!saving" :aria-pressed="pinned" @click="emit('pin')">{{
          pinned ? '取消固定' : '固定到本篇'
        }}</AButton>
        <AButton aria-label="刷新" title="刷新" :disabled="busy || !!saving" @click="load()">
          <template #icon><Icon name="refresh" :size="16" /></template>
        </AButton>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="!inline && state?.total" class="hint">
        只更新 To Doo 的任务状态，保留笔记原文。重复任务显示最早未完成的一期或最近完成的一期。
      </p>
      <details v-if="conflicts.length && !inline">
        <summary>同步勾选状态 · {{ conflicts.length }} 处不一致</summary>
        <p>逐项选择同步方向。写回笔记会同时保存当前编辑内容。将原文同步到任务前，请先保存笔记。</p>
        <div v-for="c in conflicts" :key="c.task.occurrence">
          <p>
            第 {{ c.check.line }} 行 · {{ c.task.title }} · 原文{{ c.done ? '已完成' : '未完成' }}
          </p>
          <AButton :disabled="busy || !!saving" @click="reconcile(c, 'task')"
            >原文 → To Doo</AButton
          >
          <AButton :disabled="busy || !!saving" @click="reconcile(c, 'note')"
            >To Doo → 原文</AButton
          >
        </div>
      </details>
      <div v-for="t in state?.items" :key="t.task" class="row">
        <input
          type="checkbox"
          :aria-label="(t.status === 'done' ? '重新打开 ' : '完成 ') + t.title"
          :checked="t.status === 'done'"
          :disabled="busy || !!saving"
          @click.prevent="toggle(t)"
        />
        <button type="button" class="go" :disabled="!!saving" @click="emit('open', t)">
          {{ t.title }}<small>{{ statuses[t.status] }} {{ t.date }} · 在 To Doo 打开 ↗</small>
        </button>
      </div>
      <p v-if="state?.total === 0 && !pending.length" class="hint">新建关联任务，或把正文中的未完成事项转为任务。</p>
      <AButton
        v-if="state && state.items.length < state.total"
        :disabled="busy || !!saving"
        @click="load(true)"
        >更多任务</AButton
      >
      <template v-else-if="state && pending.length">
        <h3>正文中的未完成事项 · {{ pending.length }}</h3>
        <div v-for="check in pending" :key="check.line" class="row">
          <span>{{ check.text }}</span>
          <AButton :disabled="!!saving" @click="emit('capture', check)">转为任务</AButton>
        </div>
      </template>
    </div>
  </component>
</template>
<style scoped>
.pinned-tasks {
  padding: 6px 16px;
  flex: none;
  background: var(--surface);
  font-size: 13px;
  border-bottom: 1px solid var(--border);
}
.pinned-tasks summary {
  cursor: pointer;
  color: var(--blue);
  font-weight: 500;
}
.pinned-tasks .linked {
  max-height: min(24dvh, 220px);
}
.linked {
  container-type: inline-size;
  max-height: 65dvh;
  overflow: auto;
  overscroll-behavior: contain;
}
.completion,
.bar,
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 2px;
}
.bar {
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 0;
}
.bar :deep(.ant-btn),
.row :deep(.ant-btn) {
  min-height: var(--ui-control, 36px);
  min-width: var(--ui-control, 36px);
  padding-inline: 10px;
  border-radius: var(--ui-radius, 8px);
}
.bar :deep(.ant-btn-primary) {
  margin-right: auto;
}
.bar :deep(.ant-btn-icon-only) {
  display: grid;
  place-items: center;
  padding: 0;
}
.completion strong {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}
@container (max-width: 290px) {
  .bar :deep(.ant-btn) { padding-inline: 6px; font-size: 13px; }
}
@container (max-width: 228px) {
  .bar :deep(.ant-btn-primary) { width: 100%; }
}
.row span,
.go {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.row {
  border-top: 1px solid var(--border);
}
.go {
  font: inherit;
  cursor: pointer;
  background: none;
  border: 0;
  color: var(--text);
  text-align: left;
}
.go:hover {
  color: var(--blue);
}
small,
.hint {
  display: block;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}
input {
  width: 17px;
  height: 17px;
  accent-color: var(--blue);
}
h3 {
  font-size: 14px;
  margin: 8px 0;
  color: var(--text);
}
progress {
  flex: 1;
  min-width: 0;
  width: 0;
  height: 7px;
  accent-color: var(--blue);
}
</style>
