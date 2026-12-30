<script setup lang="ts">
import { computed } from 'vue';
import type { ToDooFilter } from '../../../../shared/to-doo-contracts';
import { toDooDeadlineOverdue, type ToDooItem } from '../../to-doo-workbench';
import ToDooIcon from './ToDooIcon.vue';

const props = defineProps<{
  items: ToDooItem[];
  today: string;
  now: number;
  zone: string;
  partial: boolean;
  disabled: boolean;
}>();
const emit = defineEmits<{ filter: [value: ToDooFilter] }>();

// Counts refer to occurrences in Today's query, including children hidden by a folded parent.
// On paged data let the server filter the entire scope instead of inferring totals locally.
const shortcuts = computed(() => {
  let overdue = 0,
    doing = 0,
    high = 0;
  if (!props.partial) {
    for (const item of props.items) {
      if (item.status === 'doing') doing++;
      if (item.task.priority === 'high') high++;
      if (
        toDooDeadlineOverdue(item.occurrence?.due, item.status, props.today, props.now, props.zone)
      )
        overdue++;
    }
  }
  const choices = [
    { label: '已逾期', icon: 'clock', count: overdue, tone: 'late', filter: { overdue: true } },
    { label: '进行中', icon: 'play', count: doing, tone: 'doing', filter: { statuses: ['doing'] } },
    {
      label: '高优先级',
      icon: 'flag',
      count: high,
      tone: 'high',
      filter: { priorities: ['high'] },
    },
  ] satisfies { label: string; icon: string; count: number; tone: string; filter: ToDooFilter }[];
  return choices.filter((choice) => props.partial || choice.count);
});
</script>

<template>
  <div class="todo-today-filters" role="group" aria-label="今天的待办速览">
    <span class="todo-today-total" aria-live="polite">
      {{ partial ? '已载入' : '待办' }} <strong>{{ items.length }}</strong>
    </span>
    <button
      v-for="choice in shortcuts"
      :key="choice.tone"
      type="button"
      :class="choice.tone"
      :aria-label="
        '筛选今天的' + choice.label + '任务' + (partial ? '' : '，' + choice.count + ' 项')
      "
      :disabled="disabled"
      @click="emit('filter', choice.filter)"
    >
      <ToDooIcon :name="choice.icon" :size="15" />
      {{ choice.label }}<strong v-if="!partial">{{ choice.count }}</strong>
    </button>
  </div>
</template>
<style scoped>
.todo-today-filters,
.todo-today-total,
.todo-today-filters button {
  display: flex;
  align-items: center;
  gap: var(--todo-space-8);
  flex-wrap: wrap;
}
.todo-today-filters {
  margin-block: var(--todo-space-12) var(--todo-space-4);
  padding-bottom: var(--todo-space-8);
  border-bottom: 1px solid var(--todo-line);
  color: var(--todo-muted);
  font-size: var(--todo-caption-size);
}
.todo-today-total {
  color: var(--todo-ink);
  padding-inline: var(--todo-space-4) var(--todo-space-12);
  font-size: var(--todo-font-size);
  font-weight: 500;
}
.todo-today-filters strong {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.todo-today-filters button {
  --tone: var(--todo-accent);
  flex-wrap: nowrap;
  min-height: var(--todo-compact-control-height);
  padding-inline: var(--todo-space-12);
  border-radius: var(--todo-control-radius);
  background: color-mix(in srgb, var(--tone) 8%, var(--todo-paper));
  color: color-mix(in srgb, var(--tone) 84%, var(--todo-ink));
  border: 1px solid transparent;
  font: inherit;
}
.todo-today-filters button.late {
  --tone: var(--todo-danger-text);
}
.todo-today-filters button.high {
  --tone: var(--todo-priority-red);
}
.todo-today-filters button:hover:not(:disabled),
.todo-today-filters button:focus-visible {
  border-color: currentColor;
}
@container (max-width: 500px) {
  .todo-today-filters {
    margin-block-start: 6px;
    padding-bottom: 6px;
    gap: var(--todo-space-4);
    justify-content: space-between;
  }
  .todo-today-filters button,
  .todo-today-total {
    padding-inline: var(--todo-space-4);
    gap: var(--todo-space-4);
    font-size: var(--todo-caption-size);
  }
  .todo-today-total {
    margin-inline-end: auto;
  }
}
@container (max-width: 406px) {
  .todo-today-filters button svg {
    display: none;
  }
}
@media (pointer: coarse) {
  .todo-today-filters button {
    min-height: var(--todo-button-height);
  }
}
</style>
