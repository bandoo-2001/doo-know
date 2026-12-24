<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch, nextTick } from 'vue';
import { copyText } from '../copy-text';

const props = defineProps<{ html?: string; fragment: boolean }>();
const root = ref<HTMLElement>(),
  size = ref(16),
  progress = ref(0),
  long = ref(false),
  message = ref(''),
  minutes = ref(0);
let observer: ResizeObserver | undefined,
  frame = 0,
  timer: ReturnType<typeof setTimeout> | undefined;
function measure() {
  frame = 0;
  const body = root.value?.parentElement?.querySelector<HTMLElement>('.markdown');
  if (!body) return;
  const rect = body.getBoundingClientRect(),
    range = rect.height - window.innerHeight;
  long.value = range > 0;
  progress.value =
    range > 0 ? Math.max(0, Math.min(100, Math.round((-rect.top * 100) / range))) : 100;
}
function schedule() {
  if (!frame) frame = requestAnimationFrame(measure);
}
function refresh() {
  const body = root.value?.parentElement?.querySelector<HTMLElement>('.markdown');
  if (!body) return;
  observer?.disconnect();
  observer?.observe(body);
  body.style.fontSize = size.value + 'px';
  const text = body.textContent || '';
  minutes.value = Math.max(
    1,
    Math.ceil(
      ((text.match(/[\u3400-\u9fff]/g) || []).length + (text.match(/[a-z0-9]+/gi) || []).length) /
        300,
    ),
  );
  schedule();
}
function zoom(n: number) {
  size.value = n;
  try {
    localStorage.setItem('dooknow.reader.font', String(n));
  } catch {}
  refresh();
}
async function copy() {
  try {
    await copyText(location.href);
    message.value = '链接已复制';
  } catch {
    message.value = '请复制浏览器地址栏链接';
  }
  clearTimeout(timer);
  timer = setTimeout(() => (message.value = ''), 2400);
}
function top() {
  root.value?.closest('article')?.scrollIntoView({ block: 'start' });
}
function printPage() {
  window.print();
}
onMounted(() => {
  try {
    const n = Number(localStorage.getItem('dooknow.reader.font'));
    if ([14, 16, 18, 20, 22, 24].includes(n)) size.value = n;
  } catch {}
  if (typeof ResizeObserver !== 'undefined') observer = new ResizeObserver(schedule);
  document.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  refresh();
});
watch(
  () => props.html,
  () => nextTick(refresh),
);
onBeforeUnmount(() => {
  observer?.disconnect();
  cancelAnimationFrame(frame);
  clearTimeout(timer);
  document.removeEventListener('scroll', schedule, true);
  window.removeEventListener('resize', schedule);
});
</script>
<template>
  <section ref="root" class="share-reading" aria-label="阅读设置">
    <span>{{ fragment ? '当前片段' : '全文' }}约 {{ minutes }} 分钟</span>
    <button :disabled="size <= 14" aria-label="减小字号" @click="zoom(size - 2)">A−</button>
    <button aria-label="恢复默认字号" @click="zoom(16)">{{ size }} px</button>
    <button :disabled="size >= 24" aria-label="增大字号" @click="zoom(size + 2)">A+</button>
    <button @click="copy">复制链接</button>
    <button @click="printPage">{{ fragment ? '打印片段' : '打印' }}</button>
    <span role="status">{{ message }}</span>
    <progress v-if="long" :value="progress" max="100" aria-label="阅读进度" />
    <button v-if="long && progress > 8" class="return" aria-label="返回顶部" @click="top">
      {{ progress }}% ↑
    </button>
  </section>
</template>
<style scoped>
.share-reading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
  color: var(--muted);
  font-size: 13px;
}
.share-reading span:first-child {
  margin-right: 6px;
}
button {
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 7px;
  color: var(--text);
  padding: 6px 10px;
  font: inherit;
  cursor: pointer;
  min-height: 34px;
}
button:hover {
  color: var(--blue);
}
button:disabled {
  opacity: 0.5;
}
progress {
  position: fixed;
  z-index: 5;
  inset: 0 0 auto;
  width: 100%;
  height: 4px;
  accent-color: var(--blue);
  border: 0;
}
.return {
  position: fixed;
  bottom: 18px;
  right: 18px;
  z-index: 4;
  box-shadow: 0 3px 15px #0002;
}
@media print {
  .share-reading,
  :global(.share-page .reader-header),
  :global(.reader-toc),
  :global(.reader-mobile-toc) {
    display: none !important;
  }
  :global(.share-page .reader-layout) {
    display: block !important;
  }
  :global(body:has(.share-page)),
  :global(#app:has(.share-page)),
  :global(.share-page) {
    height: auto !important;
    overflow: visible !important;
  }
}
</style>
