<script setup lang="ts">
import type { EditorKind } from '../editor/contracts';

defineProps<{
  kind: EditorKind;
  reading?: boolean;
  split: boolean;
  disabled?: boolean;
  readLabel?: string;
}>();
const emit = defineEmits<{ edit: [kind: EditorKind]; read: []; split: [enabled: boolean] }>();
</script>

<template>
  <div class="mode-tabs" role="group" aria-label="编辑方式">
    <button
      type="button"
      :disabled="disabled"
      :aria-pressed="!reading && kind === 'document'"
      :class="{ active: !reading && kind === 'document' }"
      @click="emit('edit', 'document')"
    >
      文档编辑
    </button>
    <button
      type="button"
      aria-label="Markdown 源码"
      :disabled="disabled"
      :aria-pressed="!reading && kind === 'source'"
      :class="{ active: !reading && kind === 'source' }"
      @click="emit('edit', 'source')"
    >
      <span class="mode-prefix">Markdown </span>源码
    </button>
    <button
      type="button"
      :disabled="disabled"
      :aria-pressed="!!reading"
      :class="{ active: reading }"
      @click="emit('read')"
    >
      {{ readLabel || '阅读' }}
    </button>
  </div>
  <label v-if="kind === 'source' && !reading" class="source-preview-toggle">
    <input
      type="checkbox"
      aria-label="同时预览"
      :disabled="disabled"
      :checked="split"
      @change="emit('split', ($event.target as HTMLInputElement).checked)"
    />
    <span class="source-preview-label">同时预览</span>
    <span class="source-preview-short">分屏</span>
  </label>
</template>
