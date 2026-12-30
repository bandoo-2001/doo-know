<script setup lang="ts">
import { ref, watch } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import { api } from '../api';
import { waitForGitStatusRead } from '../git/status';
import Icon from './Icon.vue';

const props = defineProps<{ path: string; subtree?: boolean }>();
const emit = defineEmits<{ ready: [value: boolean] }>();
type Review = {
  matches: { id: string; title: string; relativePath: string }[];
  incomplete: boolean;
};
const review = ref<Review>();
const loading = ref(false);
const error = ref('');
const attempt = ref(0);

watch([() => props.path, attempt], async ([path], _, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  emit('ready', false);
  review.value = undefined;
  error.value = '';
  loading.value = true;
  try {
    const query = new URLSearchParams({ path, ...(props.subtree ? { subtree: '1' } : {}) });
    const result = await api<Review>('/api/library-files/references?' + query, 'GET', undefined, { timeoutMs: 60000 });
    if (!current) return;
    review.value = result;
    await waitForGitStatusRead();
    if (current) emit('ready', true);
  } catch (cause) {
    if (current) error.value = cause instanceof Error ? cause.message : '无法检查引用';
  } finally {
    if (current) loading.value = false;
  }
}, { immediate: true });
</script>

<template>
  <section class="move-reference-review" aria-label="引用检查" :aria-busy="loading">
    <div class="reference-summary">
      <strong><Icon name="link" :size="15" />引用检查</strong>
      <slot />
    </div>
    <p v-if="loading" role="status">{{ review ? '正在等待 Git 状态读取完成…' : '正在检查引用…' }}</p>
    <template v-else-if="error">
      <p role="alert">引用检查失败：{{ error }}</p>
      <AButton size="small" @click="attempt++">重新检查</AButton>
    </template>
    <template v-else-if="review">
      <p v-if="review.matches.length">
        <b>{{ review.matches.length }} 篇文档</b>引用了{{ subtree ? '此文件夹或其中的文件' : '这个文件' }}。
      </p>
      <p v-else-if="!review.incomplete">未发现其他文档引用{{ subtree ? '此文件夹或其中的文件' : '这个文件' }}。</p>
      <p v-if="review.incomplete" role="status">部分文档未能检查，可能还有其他引用。</p>
      <ul v-if="review.matches.length">
        <li v-for="item in review.matches" :key="item.id">
          <Icon name="file" :size="16" />
          <a :href="'/?note=' + encodeURIComponent(item.id)" target="_blank" rel="noopener noreferrer">
            {{ item.title }}
          </a>
          <small :title="item.relativePath">{{ item.relativePath }}</small>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.move-reference-review {
  border-top: 1px solid var(--border);
  padding-top: 14px;
  overflow-wrap: anywhere;
}
.reference-summary,
.reference-summary strong {
  display: flex;
  align-items: center;
  gap: 6px;
}
.reference-summary {
  justify-content: space-between;
  flex-wrap: wrap;
}
.reference-summary strong svg, .move-reference-review b { color: var(--blue); }
.move-reference-review p {
  margin: 6px 0 0;
  color: var(--muted);
  font-size: 12px;
}
.move-reference-review ul {
  max-height: min(166px, 25dvh);
  overflow: auto;
  overscroll-behavior: contain;
  list-style: none;
  border: 1px solid var(--border);
  border-radius: 8px;
  margin: 10px 0 0;
  padding: 0;
  scrollbar-width: thin;
}
.move-reference-review li {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr);
  gap: 1px 8px;
  padding: 8px 10px;
  align-items: center;
}
.move-reference-review li + li { border-top: 1px solid var(--border); }
.move-reference-review li:is(:hover, :focus-within) { background: var(--surface); }
.move-reference-review li svg { color: var(--muted); }
.move-reference-review a {
  color: var(--text);
  text-decoration: none;
  font-weight: 500;
}
.move-reference-review a:is(:hover, :focus-visible) { color: var(--blue); text-decoration: underline; }
.move-reference-review small {
  grid-column: 2;
  color: var(--muted);
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
</style>
