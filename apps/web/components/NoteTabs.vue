<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { TreeEntry } from '../../../shared/contracts';
const props = defineProps<{
  scope: string;
  locked: boolean;
  current: string;
  entries: TreeEntry[];
}>();
const emit = defineEmits<{ open: [id: string]; home: [] }>();
type Tab = { id: string; pin: boolean };
const tabs = ref<Tab[]>([]);
const names = computed(() => {
  const required = new Set(tabs.value.map((t) => t.id)),
    matched = new Map<string, string>();
  for (const e of props.entries) {
    if (e.id && required.has(e.id)) matched.set(e.id, e.name);
    if (matched.size === required.size) break;
  }
  return matched;
});
let dragged = '';
function persist() {
  try {
    localStorage.setItem(props.scope, JSON.stringify(tabs.value));
  } catch {
    /* session only */
  }
}
watch(
  () => props.scope,
  () => {
    try {
      const old: unknown = JSON.parse(localStorage.getItem(props.scope) || '[]');
      tabs.value = Array.isArray(old)
        ? old.filter((t) => typeof t?.id === 'string' && typeof t.pin === 'boolean').slice(0, 24)
        : [];
    } catch {
      tabs.value = [];
    }
  },
  { immediate: true },
);
watch(
  () => [props.current, props.scope],
  () => {
    if (!tabs.value.some((t) => t.id === props.current)) {
      if (tabs.value.length >= 24) {
        const index = tabs.value.findIndex((t) => !t.pin);
        if (index < 0) return;
        tabs.value.splice(index, 1);
      }
      tabs.value.push({ id: props.current, pin: false });
      persist();
    }
  },
  { immediate: true },
);
function close(index: number) {
  if (props.locked && props.current === tabs.value[index]?.id) return;
  const [item] = tabs.value.splice(index, 1);
  persist();
  if (item.id === props.current) {
    const next = tabs.value[index] || tabs.value[index - 1];
    if (next) emit('open', next.id);
    else emit('home');
  }
}
function drop(index: number) {
  const from = tabs.value.findIndex((t) => t.id === dragged);
  if (from < 0) return;
  tabs.value.splice(index, 0, ...tabs.value.splice(from, 1));
  persist();
  dragged = '';
}
</script>
<template>
  <nav v-if="tabs.length > 1 || tabs[0]?.pin" class="note-tabs" aria-label="笔记标签页">
    <div
      v-for="(tab, i) in tabs"
      :key="tab.id"
      draggable="true"
      @dragstart="dragged = tab.id"
      @dragend="dragged = ''"
      @dragover.prevent
      @drop.prevent="drop(i)"
      :class="{ current: current === tab.id }"
    >
      <button
        :aria-label="tab.pin ? '取消固定标签' : '固定标签'"
        :aria-pressed="tab.pin"
        @click="
          tab.pin = !tab.pin;
          persist();
        "
      >
        {{ tab.pin ? '◆' : '◇' }}
      </button>
      <button
        class="name"
        :aria-current="tab.id === current ? 'page' : undefined"
        :aria-label="'切换笔记 ' + (names.get(tab.id) || '已移除')"
        @click="emit('open', tab.id)"
      >
        {{ names.get(tab.id) || '已移除' }}
      </button>
      <button
        v-if="!tab.pin"
        :disabled="tab.id === current && locked"
        :title="tab.id === current && locked ? '请先保存当前笔记' : '关闭标签'"
        aria-label="关闭标签"
        @click="close(i)"
      >
        ×
      </button>
    </div>
  </nav>
</template>
<style scoped>
.note-tabs,
.note-tabs div {
  display: flex;
  align-items: center;
}
.note-tabs {
  overflow: auto;
  gap: 5px;
  max-width: 100%;
  padding: 3px;
}
.note-tabs div {
  background: var(--bg);
  border-radius: 7px;
  flex: none;
}
.note-tabs .current {
  box-shadow: inset 0 -2px #468d85;
}
.note-tabs button {
  border: none;
  background: transparent;
  cursor: pointer;
  color: inherit;
  padding: 6px;
}
.name {
  max-width: 155px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
