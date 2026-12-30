<script setup lang="ts">
import Icon from '../Icon.vue';
defineEmits<{ back: [] }>();
</script>

<template>
  <div class="todo-notebook-link">
    <button
      type="button"
      title="打开 DooKnow 笔记"
      aria-label="返回 DooKnow"
      @click="$emit('back')"
    >
      <Icon name="book" :size="21" /><span>DooKnow</span>
    </button>
  </div>
</template>

<style scoped>
.todo-notebook-link,
.todo-notebook-link button {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.todo-notebook-link::after {
  content: '';
  height: 18px;
  margin-inline: 8px 2px;
  width: 1px;
  background: var(--todo-line, var(--border));
}
.todo-notebook-link button {
  gap: 7px;
  padding: 0 8px;
  margin-left: -8px;
  height: 36px;
  border: none;
  border-radius: 8px;
  color: var(--todo-accent, var(--blue));
  background: transparent;
  font: inherit;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
}
.todo-notebook-link button:is(:hover, :focus-visible) {
  background: var(--todo-tint, var(--blue-soft));
}
@media (max-width: 768px) {
  .todo-notebook-link button {
    height: 40px;
    padding-inline: 9px;
  }
  .todo-notebook-link button span {
    display: none;
  }
  .todo-notebook-link::after {
    margin-inline: 0 3px;
  }
}
</style>
