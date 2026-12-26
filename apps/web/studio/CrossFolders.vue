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
const folders = computed(() =>
  Array.from(
    new Set(props.entries.filter((e) => e.type === 'note').map((e) => folder(e.path))),
  ).sort(),
);
const selected = ref<string[]>([]),
  filter = ref(''),
  mode = ref<'table' | 'cards' | 'board' | 'calendar'>('table');
const notes = computed(() =>
  props.entries.filter(
    (e) => e.type === 'note' && (!selected.value.length || selected.value.includes(folder(e.path))),
  ),
);
</script>
<template>
  <details>
    <summary>选择目录 · {{ selected.length || '全部' }}</summary>
    <div class="grid">
      <label v-for="f in folders" :key="f"
        ><input type="checkbox" :value="f" v-model="selected" />{{ f || '根目录' }}</label
      >
    </div>
  </details>
  <div class="line">
    <input v-model="filter" placeholder="筛选笔记" /><select v-model="mode" aria-label="笔记视图">
      <option value="table">表格</option>
      <option value="cards">卡片</option>
      <option value="board">看板</option>
      <option value="calendar">日历</option>
    </select>
  </div>
  <StructuredNotes
    :scope="draftScope"
    :key="scope"
    :entries="notes"
    :mode="mode"
    :filter="filter"
    :preferences-key="'dooknow.cross.' + scope"
    @open="(entry) => entry.id && emit('open', entry.id)"
  />
</template>
