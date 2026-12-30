<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';

const props = defineProps<{ document: PDFDocumentProxy; page: number; busy: boolean }>();
const emit = defineEmits<{ go: [page: number] }>();
const first = ref(1),
  group = 5,
  query = ref(''),
  scanning = ref(false),
  status = ref('');
const hits = ref<{ page: number; excerpt: string }[]>([]),
  images = ref<Record<number, string>>({});
const pages = computed(() =>
  Array.from(
    { length: Math.min(props.document.numPages - first.value + 1, group) },
    (_, i) => first.value + i,
  ),
);
let scan = 0,
  draw = 0,
  task: RenderTask | undefined;
watch(
  () => props.page,
  (p) => {
    first.value = p - ((p - 1) % group);
  },
  { immediate: true },
);
watch(
  first,
  async () => {
    const revision = ++draw;
    task?.cancel();
    images.value = {};
    for (const n of pages.value) {
      try {
        const page = await props.document.getPage(n);
        if (revision !== draw) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 160 / Math.max(base.width, base.height) });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        task = page.render({ canvas, viewport });
        await task.promise;
        if (revision !== draw) return;
        images.value[n] = canvas.toDataURL('image/jpeg', 0.82);
        if (n !== props.page) page.cleanup();
      } catch {
        if (revision !== draw) return;
        images.value[n] = '';
      }
    }
  },
  { immediate: true },
);
function stop() {
  scan++;
  scanning.value = false;
}
watch(query, () => {
  stop();
  hits.value = [];
  status.value = '';
});
async function search() {
  const term = query.value.trim().toLowerCase().replace(/\s+/gu, '');
  if (!term) return;
  const revision = ++scan,
    doc = props.document;
  scanning.value = true;
  hits.value = [];
  let skipped = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    status.value = '正在查找第 ' + i + ' / ' + doc.numPages + ' 页';
    try {
      const page = await doc.getPage(i);
      if (scan !== revision) return;
      const text = await page.getTextContent();
      if (scan !== revision) return;
      const content = text.items
        .map((v) => ('str' in v ? v.str : ''))
        .join('')
        .replace(/\s+/gu, '');
      if (i !== props.page) page.cleanup();
      if (!content) skipped++;
      const at = content.toLowerCase().indexOf(term);
      if (at !== -1)
        hits.value.push({
          page: i,
          excerpt: content.slice(Math.max(0, at - 18), at + term.length + 28),
        });
      if (hits.value.length >= 100 && i < doc.numPages) {
        status.value = '仅显示前 100 个命中页，请缩小查找范围。';
        scanning.value = false;
        return;
      }
    } catch {
      if (scan !== revision) return;
      skipped++;
    }
  }
  if (scan !== revision) return;
  status.value =
    '找到 ' +
    hits.value.length +
    ' 页' +
    (skipped ? '，另有 ' + skipped + ' 页无法提取文字，可打开后单页识别。' : '');
  scanning.value = false;
}
onBeforeUnmount(() => {
  stop();
  draw++;
  task?.cancel();
});
</script>
<template>
  <div class="navigator">
    <form @submit.prevent="search">
      <input
        type="search"
        v-model="query"
        placeholder="查找 PDF 文字层"
        aria-label="查找 PDF 文字层"
        maxlength="120"
      />
      <button
        v-if="scanning"
        type="button"
        @click="
          stop();
          status = '已停止查找';
        "
      >
        停止查找
      </button>
      <button v-else :disabled="!query.trim()" type="submit">全文查找</button>
      <small role="status">{{ status }}</small>
    </form>
    <div class="hits" v-if="hits.length">
      <button
        v-for="hit of hits"
        :key="hit.page"
        type="button"
        :disabled="busy"
        @click="emit('go', hit.page)"
      >
        第 {{ hit.page }} 页 · {{ hit.excerpt }}
      </button>
    </div>
    <div class="pages">
      <button
        aria-label="上一组缩略图"
        type="button"
        :disabled="first === 1"
        @click="first -= group"
      >
        ‹
      </button>
      <button
        v-for="n of pages"
        :key="n"
        type="button"
        class="page"
        :aria-label="'缩略图第 ' + n + ' 页'"
        :aria-pressed="n === page"
        :disabled="busy"
        @click="emit('go', n)"
      >
        <img v-if="images[n]" alt="" :src="images[n]" /><span>{{ n }}</span>
      </button>
      <button
        aria-label="下一组缩略图"
        type="button"
        :disabled="first + group > document.numPages"
        @click="first += group"
      >
        ›
      </button>
    </div>
  </div>
</template>
<style scoped>
.navigator {
  flex: none;
  max-height: 32dvh;
  overflow-y: auto;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
form,
.pages {
  display: flex;
  gap: 6px;
  align-items: center;
}
form {
  flex-wrap: wrap;
}
input,
button {
  padding: 5px 9px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: inherit;
  border-radius: 7px;
  font: inherit;
  min-height: 32px;
}
input {
  flex: 1;
  min-width: 120px;
}
button {
  cursor: pointer;
}
button:disabled {
  opacity: 0.6;
}
small {
  color: var(--muted);
}
.pages {
  margin-top: 7px;
  justify-content: center;
}
.page {
  position: relative;
  padding: 2px;
  min-width: 0;
  width: 64px;
  height: 72px;
}
.page[aria-pressed='true'] {
  border-color: var(--blue);
  box-shadow: 0 0 0 1px var(--blue);
}
.page img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.page span {
  position: absolute;
  right: 2px;
  bottom: 2px;
  font-size: 11px;
  color: white;
  background: #15253cc4;
  border-radius: 4px;
  padding: 1px 5px;
}
.hits {
  display: grid;
  gap: 4px;
  max-height: 96px;
  overflow: auto;
  margin-top: 6px;
}
.hits button {
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
