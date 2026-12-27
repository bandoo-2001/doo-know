<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { mergeParts, inlineChange } from '../note-merge';

const props = defineProps<{
  local: string;
  remote: string;
  draft?: string;
  editable?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ merge: [value: string] }>();
const parts = computed(() =>
  mergeParts(props.local, props.remote).map((part) => ({
    ...part,
    diff: part.changed ? inlineChange(part.local, part.remote) : undefined,
  })),
);
const picks = ref<Record<number, 'local' | 'remote'>>({});
watch([() => props.local, () => props.remote], () => (picks.value = {}));
function choose(i: number, side: 'local' | 'remote') {
  const before = parts.value.map((part, j) => part[picks.value[j] || 'local']).join('');
  if (
    props.draft != null &&
    props.draft !== before &&
    !confirm('已手动编辑合并预览。重新选择段落会重建预览，继续吗？')
  )
    return;
  picks.value[i] = side;
  emit('merge', parts.value.map((part, j) => part[picks.value[j] || 'local']).join(''));
}
</script>

<template>
  <div class="compare-text">
    <template v-for="(part, i) in parts" :key="i">
      <details v-if="!part.diff" class="unchanged">
        <summary>相同内容 · {{ part.local.length }} 字符</summary>
        <pre>{{ part.local }}</pre>
      </details>
      <div v-else class="contrast" :class="{ selectable: editable }">
        <div v-for="side in ['local', 'remote'] as const" :key="side">
          <button
            v-if="editable"
            type="button"
            :aria-pressed="(picks[i] || 'local') === side"
            :disabled="disabled"
            @click="choose(i, side)"
          >
            {{ side === 'local' ? '保留本段本地内容' : '采用本段服务器内容' }}
          </button>
          <strong v-else>{{ side === 'local' ? '本地' : '服务器' }}</strong>
          <pre>{{ part.diff.before }}<mark>{{ part.diff[side] || '（此处为空）' }}</mark>{{ part.diff.after }}</pre>
          <details v-if="part.diff.compact" class="unchanged">
            <summary>查看完整段落</summary>
            <pre>{{ part[side] || '（空段）' }}</pre>
          </details>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.compare-text {
  min-width: 0;
  color: var(--text);
  font-size: 14px;
  line-height: 1.6;
}
.compare-text .unchanged {
  padding: 4px 0;
  margin: 0;
  border: 0;
  background: none;
  color: var(--muted);
}
.compare-text .unchanged summary {
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
}
.contrast {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: 8px;
  margin-block: 8px;
}
.contrast > div {
  background: var(--surface);
  border-radius: 8px;
  min-width: 0;
  padding: 8px;
}
.compare-text pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  margin: 6px 0;
  max-height: 36dvh;
  overflow: auto;
  color: var(--text);
}
.contrast mark {
  color: inherit;
  background: color-mix(in srgb, var(--ui-warning-text) 22%, transparent);
}
.contrast > div + div mark {
  background: color-mix(in srgb, var(--ui-success-text) 22%, transparent);
}
.compare-text button {
  width: 100%;
  font: inherit;
  border: 1px solid var(--ui-field-line);
  background: var(--panel);
  color: var(--text);
  border-radius: var(--ui-radius);
  padding: 6px;
  min-height: var(--ui-control);
  cursor: pointer;
}
.compare-text button[aria-pressed='true'] {
  background: var(--blue-soft);
  color: var(--blue);
  border-color: var(--blue);
}
</style>
