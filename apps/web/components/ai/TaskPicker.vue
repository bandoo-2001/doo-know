<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import { api } from '../../api';
import { completeTaskPages } from '../../studio/task-pages';
import type { ToDooSnapshot } from '../../../../shared/to-doo-contracts';
type Pick = { id: string; title: string };
const props = defineProps<{ initial: Pick[] }>();
const emit = defineEmits<{ close: []; select: [picks: Pick[]] }>();
const dialog = ref<HTMLDialogElement>(),
  pending = ref(true),
  error = ref(''),
  query = ref(''),
  selected = ref(props.initial.map((v) => v.id));
const items = ref<(Pick & { line: string })[]>([]);
const visible = computed(() =>
  items.value
    .filter(
      (v) =>
        selected.value.includes(v.id) ||
        (v.title + v.line).toLowerCase().includes(query.value.trim().toLowerCase()),
    )
    .sort((a, b) => Number(selected.value.includes(b.id)) - Number(selected.value.includes(a.id)))
    .slice(0, 80),
);
onMounted(async () => {
  dialog.value?.showModal();
  try {
    const first = await api<ToDooSnapshot>(
      '/api/to-doo/state?kinds=task,occurrence,list&limit=1000',
    );
    const data = await completeTaskPages(first, (url) => api<ToDooSnapshot>(url), {
      isCurrent: () => !!dialog.value?.open,
    });
    const tasks = new Map(
      data.tasks.filter((t) => !t.deletedAt && !t.archivedAt).map((t) => [t.id, t]),
    );
    const lists = new Map(data.lists.map((v) => [v.id, v.name]));
    items.value = data.occurrences.flatMap((o) => {
      const t = tasks.get(o.taskId);
      if (!t || o.deletedAt || ['cancelled', 'skipped'].includes(o.status)) return [];
      return [
        {
          id: o.id,
          title: o.titleOverride || t.title,
          line: [
            lists.get(t.listId || '') || '收集箱',
            o.scheduledDate || o.due?.date,
            o.status === 'done' ? '已完成' : '未完成',
            t.estimateMinutes ? t.estimateMinutes + ' 分钟' : '',
          ]
            .filter(Boolean)
            .join(' · '),
        },
      ];
    });
    selected.value = selected.value.filter((id) => items.value.some((v) => v.id === id));
    if (data.page.truncated) error.value = '部分执行期未载入，可先在 To Doo 核对。';
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取失败';
  } finally {
    pending.value = false;
  }
});
</script>
<template>
  <dialog ref="dialog" aria-label="选择指定任务" @cancel.prevent="emit('close')" @keydown.esc.stop>
    <h3>选择要讨论的任务</h3>
    <small>每次最多选择 8 个执行期。只预览标题、状态、优先级、日期和估时，不附带其他日程。</small>
    <input
      type="search"
      placeholder="查找任务、清单或日期"
      aria-label="查找任务、清单或日期"
      v-model="query"
    />
    <p v-if="error" role="alert">{{ error }}</p>
    <section>
      <label v-for="v of visible" :key="v.id"
        ><input
          type="checkbox"
          v-model="selected"
          :value="v.id"
          :disabled="!selected.includes(v.id) && selected.length >= 8"
        /><span
          >{{ v.title }}<small>{{ v.line }}</small></span
        ></label
      >
      <small v-if="!visible.length">{{ pending ? '读取任务…' : '没有符合条件的执行期' }}</small>
    </section>
    <footer>
      <button type="button" @click="emit('close')">取消</button>
      <button
        type="button"
        :disabled="pending"
        @click="
          emit(
            'select',
            items.filter((v) => selected.includes(v.id)).map(({ id, title }) => ({ id, title })),
          )
        "
      >
        {{ selected.length ? '选用 ' + selected.length + ' 项任务' : '不带任务' }}
      </button>
    </footer>
  </dialog>
</template>
<style scoped>
dialog {
  font-size: 14px;
  background: var(--panel);
  color: var(--text);
  max-height: 85dvh;
  width: min(500px, 94vw);
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: 14px;
}
dialog[open] {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
dialog::backdrop {
  background: #10182470;
}
h3 {
  margin: 0;
}
small {
  display: block;
  color: var(--muted);
}
section {
  overflow: auto;
  min-height: 80px;
}
label {
  padding: 10px 0;
  display: flex;
  align-items: center;
  gap: 10px;
  border-bottom: 1px solid var(--border);
  overflow-wrap: anywhere;
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
}
button,
input[type='search'] {
  background: var(--panel);
  color: inherit;
  border: 1px solid var(--border);
  border-radius: 8px;
  min-height: 36px;
  font: inherit;
  padding: 4px 10px;
}
footer button:last-child {
  background: var(--blue);
  color: white;
}
</style>
