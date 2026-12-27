<script setup lang="ts">
import { computed, ref } from 'vue';
import type { TreeEntry } from '../../../shared/contracts';
import StructuredNotes from '../components/StructuredNotes.vue';
const props = defineProps<{
  entries: TreeEntry[];
  scope: string;
  draftScope?: import('../drafts').DraftScope;
}>();
const emit = defineEmits<{ open: [id: string] }>();
const folder = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const selected = ref<string[]>([]),
  query = ref(''),
  filter = ref(''),
  mode = ref<'table' | 'cards' | 'board' | 'calendar'>('table');
const selectedPaths = computed(() => new Set(selected.value));
const counts = computed(() => {
  const result = new Map<string, number>();
  for (const entry of props.entries) {
    if (entry.type !== 'note') continue;
    const path = folder(entry.path);
    result.set(path, (result.get(path) || 0) + 1);
  }
  return result;
});
const folders = computed(() => [...counts.value.keys()].sort());
const matches = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return folders.value.filter((path) => (path || '根目录').toLowerCase().includes(needle));
});
const notes = computed(() =>
  props.entries.filter(
    (e) => e.type === 'note' && (!selected.value.length || selectedPaths.value.has(folder(e.path))),
  ),
);
function selectMatches() {
  selected.value = [...new Set([...selected.value, ...matches.value])];
}
function resetFolders() {
  query.value = '';
  selected.value = [];
}
function refresh() {
  window.dispatchEvent(new CustomEvent('dooknow-workspace-changed'));
}
</script>
<template>
  <section class="cross-folders">
    <details class="folder-picker">
      <summary>选择目录 · {{ selected.length || '全部' }}</summary>
      <div class="folder-list ui-panel">
        <div class="ui-toolbar">
          <input type="search" v-model="query" placeholder="搜索目录" aria-label="搜索目录" />
          <button
            v-if="query.trim() && matches.length"
            :disabled="matches.every((path) => selectedPaths.has(path))"
            @click="selectMatches"
          >
            勾选匹配的 {{ matches.length }} 个目录
          </button>
          <button class="quiet" v-if="selected.length || query" @click="resetFolders">
            全部目录
          </button>
        </div>
        <div class="grid" role="group" aria-label="笔记目录">
          <label v-for="f in matches" :key="f" :class="{ chosen: selectedPaths.has(f) }">
            <input type="checkbox" :value="f" v-model="selected" :aria-label="f || '根目录'" />
            <span>{{ f || '根目录' }}</span>
            <small>{{ counts.get(f) }} 篇</small>
          </label>
          <p v-if="!matches.length">
            {{ folders.length ? '没有匹配的目录' : '还没有包含笔记的目录' }}
          </p>
        </div>
        <div class="ui-toolbar">
          <input
            type="search"
            v-model="filter"
            aria-label="仅按文件名筛选"
            placeholder="仅按文件名筛选"
          />
          <span class="hint">所选范围共 {{ notes.length }} 篇笔记</span>
        </div>
      </div>
    </details>
    <select v-model="mode" aria-label="笔记视图">
      <option value="table">表格</option>
      <option value="cards">卡片</option>
      <option value="board">看板</option>
      <option value="calendar">日历</option>
    </select>
    <div class="ui-toolbar selection" v-if="filter || selected.length">
      <button v-if="filter" @click="filter = ''">文件名含「{{ filter }}」 ×</button>
      <button
        v-for="path in selected.slice(0, 3)"
        :key="path"
        :aria-label="'取消选择目录 ' + (path || '根目录')"
        @click="selected = selected.filter((value) => value !== path)"
      >
        {{ path || '根目录' }} ×
      </button>
      <span v-if="selected.length > 3" class="hint">另有 {{ selected.length - 3 }} 个目录</span>
      <button
        v-if="selected.length > 1 || (selected.length && filter)"
        class="quiet"
        @click="
          resetFolders();
          filter = '';
        "
      >
        清除目录与文件名筛选
      </button>
    </div>
    <StructuredNotes
      cross-directory
      :scope="draftScope"
      :key="scope"
      :entries="notes"
      :mode="mode"
      :filter="filter"
      :preferences-key="'dooknow.cross.' + scope"
      @open="(entry) => entry.id && emit('open', entry.id)"
      @saved="refresh"
    />
  </section>
</template>
<style scoped>
.cross-folders {
  position: relative;
  min-width: 0;
}
.cross-folders .folder-picker {
  padding: 0;
  margin: 0;
  background: none;
  border: none;
}
.folder-picker summary {
  width: fit-content;
  max-width: calc(100% - 90px);
  box-sizing: border-box;
  border: 1px solid var(--ui-field-line);
  border-radius: var(--ui-radius);
  background: var(--surface);
  padding: 6px 10px;
  min-height: var(--ui-control);
  line-height: calc(var(--ui-control) - 14px);
}
.cross-folders > select {
  position: absolute;
  top: 0;
  right: 0;
}
.folder-list,
.selection {
  margin-top: var(--ui-gap);
}
.folder-list .grid {
  max-height: min(38dvh, 290px);
  overflow: auto;
  overscroll-behavior: contain;
  gap: 6px;
}
.folder-list .grid label {
  display: flex;
  gap: 8px;
  align-items: center;
  min-height: var(--ui-control);
  padding: 5px 9px;
  border-radius: var(--ui-radius);
  cursor: pointer;
}
.folder-list .grid label:is(.chosen, :hover) {
  background: var(--blue-soft);
  color: var(--blue);
}
.folder-list .grid small {
  margin-left: auto;
  color: var(--muted);
  white-space: nowrap;
}
.folder-list .grid input {
  flex: none;
  margin: 0;
}
.folder-list .ui-toolbar input {
  flex: 1 1 150px;
}
.selection button {
  font-size: var(--ui-caption);
  overflow-wrap: anywhere;
}
</style>
