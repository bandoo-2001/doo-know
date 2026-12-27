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
const folders = computed(() =>
  Array.from(
    new Set(props.entries.filter((e) => e.type === 'note').map((e) => folder(e.path))),
  ).sort(),
);
const matches = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return folders.value.filter((path) => (path || '根目录').toLowerCase().includes(needle));
});
const notes = computed(() =>
  props.entries.filter(
    (e) => e.type === 'note' && (!selected.value.length || selectedPaths.value.has(folder(e.path))),
  ),
);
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
          <button class="quiet" v-if="selected.length" @click="selected = []">全部目录</button>
        </div>
        <div class="grid">
          <label v-for="f in matches" :key="f"
            ><input type="checkbox" :value="f" v-model="selected" /> {{ f || '根目录' }}</label
          >
          <p v-if="!matches.length">没有匹配的目录</p>
        </div>
        <label
          >仅按文件名筛选 <input type="search" v-model="filter" placeholder="筛选笔记"
        /></label>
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
      <button v-if="selected.length > 3" class="quiet" @click="selected = []">
        清除全部 {{ selected.length }} 个目录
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
  gap: 3px;
}
.folder-list .grid label {
  display: flex;
  gap: 8px;
  align-items: center;
  min-height: var(--ui-control);
  cursor: pointer;
}
.folder-list .grid input {
  flex: none;
}
.folder-list .ui-toolbar input {
  flex: 1 1 150px;
}
.selection button {
  font-size: var(--ui-caption);
  overflow-wrap: anywhere;
}
</style>
