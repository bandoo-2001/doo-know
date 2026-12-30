<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import type { AiCitation } from '../../../../shared/ai-contracts';
import Icon from '../Icon.vue';
import { copyText } from '../../copy-text';
import { clearMath, syncMath } from '../../diagrams/math';
import { answerMarkdown } from './answer-markdown';
const props = defineProps<{ text: string; references?: AiCitation[]; streaming?: boolean }>();
const emit = defineEmits<{ reference: [e: MouseEvent] }>();
const body = ref<HTMLDivElement>(),
  dialog = ref<HTMLDialogElement>(),
  full = ref<HTMLElement>();
const status = ref('');
const headings = ref<string[]>([]);
const titles = 'h1,h2,h3,h4';
function jump(index: number) {
  const h = body.value?.querySelectorAll<HTMLElement>(titles)[index];
  if (h) {
    h.tabIndex = -1;
    h.focus({ preventScroll: true });
    h.scrollIntoView({ block: 'start' });
  }
}
let timer: number | undefined;
function render() {
  const el = body.value;
  timer = undefined;
  if (!el) return;
  // This renderer permits only formatting and host-created action buttons.
  el.innerHTML = answerMarkdown(props.text, props.references ?? []);
  if (!props.streaming)
    headings.value = Array.from(
      el.querySelectorAll(titles),
      (h) => h.textContent?.slice(0, 140) ?? '',
    );
  void syncMath(el).catch(() => {});
}
watch(
  [() => props.text, () => props.references],
  () => {
    if (!props.streaming) render();
    else if (timer === undefined) timer = window.setTimeout(render, 120);
  },
  { flush: 'post' },
);
onMounted(render);
onBeforeUnmount(() => {
  if (timer !== undefined) clearTimeout(timer);
  if (body.value) clearMath(body.value);
});
async function click(e: MouseEvent) {
  const b = e.target instanceof Element ? e.target.closest('button') : null;
  if (!b) return;
  if (b.hasAttribute('data-source')) {
    dialog.value?.close();
    emit('reference', e);
    return;
  }
  const block = b.closest('.ai-data-block');
  const table = block?.querySelector('table');
  if (table && b.hasAttribute('data-expand-block')) {
    full.value?.replaceChildren(table.cloneNode(true));
    dialog.value?.showModal();
    return;
  }
  if (!block || !b.hasAttribute('data-copy-block')) return;
  const text = table
    ? Array.from(table.rows, (row) => Array.from(row.cells, (c) => c.innerText).join('\t')).join(
        '\n',
      )
    : block.querySelector('code')?.textContent;
  if (!text) return;
  try {
    await copyText(text);
    status.value = table ? '已复制表格，可粘贴到电子表格' : '已复制代码';
  } catch {
    status.value = '复制失败，请手动选择内容';
  }
}
</script>
<template>
  <details v-if="headings.length >= 3" class="ai-answer-toc">
    <summary :aria-label="'跳转到小节 · ' + headings.length" title="跳转到小节">
      <Icon name="list" :size="16" />目录<Icon name="down" :size="13" />
    </summary>
    <button
      type="button"
      class="ai-link"
      v-for="(heading, index) of headings"
      :key="index"
      @click="jump(index)"
    >
      {{ index + 1 }}. {{ heading }}
    </button>
  </details>
  <div class="ai-answer ai-markdown" ref="body" @click="click"></div>
  <small v-if="status" role="status">{{ status }}</small>
  <dialog
    v-if="!streaming"
    ref="dialog"
    class="ai-large-table"
    aria-label="表格详情"
    @keydown.esc.stop
  >
    <button type="button" class="ai-link" @click="dialog?.close()">关闭表格</button>
    <div class="ai-markdown ai-table-scroll" ref="full" @click="click"></div>
  </dialog>
</template>
