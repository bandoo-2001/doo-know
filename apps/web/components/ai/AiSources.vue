<script setup lang="ts">
import { computed, ref, nextTick } from 'vue';
import { Button as AButton, Modal as AModal } from 'ant-design-vue';
import type { TreeEntry } from '../../../../shared/contracts';
import { newestEntries } from '../../notebook-home';
import Icon from '../Icon.vue';
const props = defineProps<{ entries: TreeEntry[] }>();
const selected = defineModel<string[]>({ required: true });
const emit = defineEmits<{ done: [] }>();
const open = ref(false),
  picked = ref<string[]>([]),
  query = ref(''),
  search = ref<HTMLInputElement>();
const notes = computed(() =>
  props.entries.filter(
    (e): e is TreeEntry & { id: string } =>
      (e.type === 'office' && !!e.id?.startsWith('file-')) ||
      (e.type === 'note' && !!e.id && (!e.documentType || e.documentType === 'markdown')),
  ),
);
const names = computed(() => new Map(notes.value.map((n) => [n.id, n.name.replace(/\.md$/i, '')])));
const results = computed(() => {
  const words = query.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return words.length
    ? notes.value
        .filter((n) => words.every((word) => n.path.toLowerCase().includes(word)))
        .slice(0, 50)
    : newestEntries(notes.value, 24);
});
function show() {
  query.value = '';
  picked.value = selected.value.slice();
  open.value = true;
  void nextTick(() => search.value?.focus());
}
function done() {
  selected.value = picked.value.slice();
  open.value = false;
  emit('done');
}
function remove(id: string) {
  selected.value = selected.value.filter((n) => n !== id);
}
defineExpose({ show });
</script>
<template>
  <div class="ai-pick">
    <button type="button" class="ai-attach" aria-label="指定笔记" @click="show">
      <b>@</b>{{ selected.length ? '已选 ' + selected.length + ' 篇' : '指定笔记' }}
    </button>
    <button
      v-for="id in selected"
      :key="id"
      type="button"
      class="ai-tag"
      :title="names.get(id)"
      @click="remove(id)"
    >
      <span>{{ names.get(id) || '笔记已移动' }}</span
      ><Icon name="close" :size="12" />
    </button>
  </div>
  <AModal v-if="open" v-model:open="open" title="指定参考笔记" :width="512" centered :footer="null">
    <div class="ai-picker">
      <div class="ai-lookup">
        <Icon name="search" :size="18" /><input
          ref="search"
          v-model="query"
          placeholder="搜索笔记名或目录"
          aria-label="搜索参考笔记"
          @keydown.enter.prevent
        />
      </div>
      <div class="ai-pick" v-if="picked.length">
        <button
          v-for="id in picked"
          :key="id"
          class="ai-tag"
          :title="names.get(id)"
          type="button"
          @click="picked = picked.filter((n) => n !== id)"
        >
          <span>{{ names.get(id) || '笔记已移动' }}</span
          ><Icon name="close" :size="13" />
        </button>
      </div>
      <small
        >{{ query.trim() ? '匹配的资料' : '最近修改' }} · 最多选择 8 份笔记、PDF 或办公文档</small
      >
      <div class="ai-matches">
        <label
          v-for="entry in results"
          :key="entry.id"
          :class="{ chosen: picked.includes(entry.id!) }"
        >
          <input
            type="checkbox"
            :value="entry.id"
            v-model="picked"
            :disabled="picked.length >= 8 && !picked.includes(entry.id!)"
          />
          <Icon name="file" :size="18" /><span
            >{{ entry.name.replace(/\.md$/i, '') }}<small>{{ entry.path }}</small></span
          >
        </label>
        <p v-if="!results.length">没有匹配的 Markdown 或办公文档</p>
      </div>
      <footer>
        <AButton type="text" :disabled="!picked.length" @click="picked = []">清空</AButton
        ><AButton @click="open = false">取消</AButton
        ><AButton type="primary" @click="done">{{
          picked.length ? '选定 ' + picked.length + ' 篇' : '使用整个知识库'
        }}</AButton>
      </footer>
    </div>
  </AModal>
</template>
<style scoped>
.ai-pick,
.ai-picker footer,
.ai-lookup,
.ai-matches label,
.ai-pick button {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.ai-pick {
  flex-wrap: wrap;
  flex: 1;
}
.ai-pick button {
  background: var(--blue-soft);
  color: var(--blue);
  border: 0;
  border-radius: 20px;
  font-size: 12px;
  padding: 5px 10px;
  max-width: 140px;
  cursor: pointer;
  line-height: 1.4;
}
.ai-pick button:hover {
  box-shadow: 0 0 0 1px var(--blue);
}
.ai-pick button.ai-attach {
  background: var(--surface);
  color: var(--text);
  white-space: nowrap;
  padding: 6px 12px;
  border: 1px solid var(--border);
}
.ai-attach b {
  font-family: Arial;
  font-size: 15px;
  color: var(--blue);
}
.ai-tag span,
.ai-matches span,
.ai-matches small {
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  min-width: 0;
}
.ai-picker {
  display: grid;
  gap: 12px;
  margin-top: 20px;
  grid-template-columns: minmax(0, 1fr);
}
.ai-picker small,
.ai-matches p {
  display: block;
  color: var(--muted);
  font-size: 12px;
}
.ai-picker .ai-pick {
  max-height: 15dvh;
  overflow-y: auto;
}
.ai-lookup {
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  color: var(--muted);
}
.ai-lookup:focus-within {
  border-color: var(--blue);
}
.ai-lookup input {
  background: none;
  border: 0;
  outline: none;
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-size: 15px;
}
.ai-matches {
  overflow-y: auto;
  max-height: 38dvh;
  overscroll-behavior: contain;
}
.ai-matches label {
  padding: 9px;
  gap: 12px;
  border-radius: 9px;
  cursor: pointer;
}
.ai-matches label:hover {
  background: var(--surface);
}
.ai-matches label.chosen {
  background: var(--blue-soft);
}
.ai-matches input {
  accent-color: var(--blue);
  width: 16px;
  height: 16px;
  flex: none;
}
.ai-matches svg {
  flex: none;
  color: var(--blue);
}
.ai-picker footer {
  margin-top: 4px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.ai-picker footer > :first-child {
  margin-right: auto;
}
</style>
