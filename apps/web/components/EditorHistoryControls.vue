<script setup lang="ts">
import type { MarkdownToolbarState } from '../editor/toolbar-state';
import Icon from './Icon.vue';
defineProps<{ state: MarkdownToolbarState; disabled: boolean }>();
const emit = defineEmits<{ history: [action: 'undo' | 'redo'] }>();
</script>

<template>
  <div class="history-controls">
    <button
      class="icon-button"
      type="button"
      aria-label="撤销"
      title="撤销 · Ctrl/Cmd+Z"
      :disabled="disabled || !state.canUndo"
      @mousedown.prevent
      @click="emit('history', 'undo')"
    >
      <Icon name="undo" :size="18" />
    </button>
    <button
      class="icon-button"
      type="button"
      aria-label="重做"
      title="重做 · Ctrl/Cmd+Shift+Z"
      :disabled="disabled || !state.canRedo"
      @mousedown.prevent
      @click="emit('history', 'redo')"
    >
      <Icon name="redo" :size="18" />
    </button>
  </div>
</template>
