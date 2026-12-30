<script setup lang="ts">
import ToDooIcon from './ToDooIcon.vue';
defineProps<{
  date: string;
  entries: {
    key: string;
    kind: 'block' | 'deadline' | 'external' | 'anniversary';
    title: string;
    time: string;
    description: string;
    done?: boolean;
    anniversaryId?: string;
  }[];
}>();
const emit = defineEmits<{ select: [key: string] }>();
</script>
<template>
  <button
    v-for="entry in entries"
    :key="entry.key"
    type="button"
    class="todo-agenda-plan"
    :class="[entry.kind, { 'is-done': entry.done }]"
    :data-anniversary-id="entry.anniversaryId"
    :data-date="date"
    @click="emit('select', entry.key)"
  >
    <span class="agenda-time">{{ entry.time }}</span>
    <span class="agenda-copy">
      <strong><ToDooIcon v-if="entry.done" name="check" :size="14" />{{ entry.title }}</strong>
      <small>{{ entry.description }}</small>
    </span>
    <ToDooIcon class="agenda-open" name="chevron" :size="15" />
  </button>
</template>
<style scoped>
.todo-agenda-plan {
  --entry-color: var(--todo-accent);
  display: grid;
  grid-template-columns: 5em minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--todo-space-8);
  width: 100%;
  min-height: var(--todo-touch-target);
  padding: var(--todo-space-12);
  text-align: left;
  color: var(--todo-ink);
  font: inherit;
  line-height: var(--todo-body-line-height);
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--todo-line);
  outline-offset: -2px;
  cursor: pointer;
}
.todo-agenda-plan:hover,
.todo-agenda-plan:focus-visible {
  background: var(--todo-soft);
}
.todo-agenda-plan.deadline {
  --entry-color: var(--todo-warning-text);
}
.todo-agenda-plan.external {
  --entry-color: var(--todo-success-text);
}
.todo-agenda-plan.anniversary {
  --entry-color: var(--todo-danger-text);
}
.agenda-time {
  align-self: start;
  font-variant-numeric: tabular-nums;
  color: var(--entry-color);
  font-weight: 500;
}
.agenda-copy {
  padding-inline-start: var(--todo-space-12);
  border-inline-start: 2px solid var(--entry-color);
  overflow-wrap: anywhere;
}
.agenda-copy strong,
.agenda-copy small {
  display: block;
}
.agenda-copy strong {
  font-weight: 500;
}
.agenda-copy strong svg {
  margin-inline-end: var(--todo-space-4);
}
.agenda-copy small {
  color: var(--todo-muted);
  font-size: var(--todo-caption-size);
  line-height: var(--todo-caption-line-height);
}
.is-done .agenda-copy strong {
  text-decoration: line-through;
  color: var(--todo-muted);
}
.agenda-open {
  color: var(--todo-muted);
}
@media (max-width: 600px) {
  .todo-agenda-plan {
    grid-template-columns: 3.5em minmax(0, 1fr) auto;
    gap: 6px;
    padding: 8px 10px;
  }
  .agenda-copy { padding-inline-start: 8px; }
  .agenda-time { font-size: 13px; }
}
</style>
