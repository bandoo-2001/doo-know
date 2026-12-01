<script setup lang="ts">
import { ref, watch } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import { api } from '../api';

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
    emit('ready', true);
  } catch (cause) {
    if (current) error.value = cause instanceof Error ? cause.message : '无法检查引用';
  } finally {
    if (current) loading.value = false;
  }
}, { immediate: true });
</script>

<template>
  <section class="move-reference-review" aria-label="引用检查" :aria-busy="loading">
    <p v-if="loading" role="status">正在检查引用…</p>
    <template v-else-if="error">
      <p role="alert">引用检查失败：{{ error }}</p>
      <AButton size="small" @click="attempt++">重新检查</AButton>
    </template>
    <template v-else-if="review">
      <p v-if="review.matches.length">以下 {{ review.matches.length }} 篇文档引用了{{ subtree ? '此文件夹或其中的文件' : '这个文件' }}。移动或改名后，路径链接可能需要更新。</p>
      <p v-else-if="!review.incomplete">未发现引用{{ subtree ? '此文件夹或其中的文件' : '这个文件' }}的已保存文档。</p>
      <p v-if="review.incomplete" role="status">部分文档未能检查，可能还有其他引用。</p>
      <ul v-if="review.matches.length">
        <li v-for="item in review.matches" :key="item.id">
          <a :href="'/?note=' + encodeURIComponent(item.id)" target="_blank" rel="noopener noreferrer">
            {{ item.title }}
          </a>
          <small>{{ item.relativePath }}</small>
        </li>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.move-reference-review {
  margin-block: 12px;
}
.move-reference-review p {
  margin-block: 6px;
}
.move-reference-review ul {
  max-height: 160px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.move-reference-review small {
  display: block;
  color: var(--muted);
}
</style>
