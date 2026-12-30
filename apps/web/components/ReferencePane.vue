<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch, onBeforeUnmount, onMounted } from 'vue';
import MarkdownIt from 'markdown-it';
import { frontmatterRange } from '../../../shared/frontmatter-range';
import DOMPurify from 'dompurify';
import type { TreeEntry, NoteDocument } from '../../../shared/contracts';
import { api } from '../api';
import type { Studio } from '../../../shared/studio';
import Icon from './Icon.vue';
import { asyncPanel } from '../async-panel';
const OfficePdf = asyncPanel(() => import('./OfficePdf.vue'));
const props = defineProps<{
  entries: TreeEntry[];
  noteId: string;
  visible: boolean;
  disabled: boolean;
}>();
const emit = defineEmits<{
  close: [];
  quote: [value: { text: string; path: string; line: number; pdf: boolean }];
}>();
const choices = computed(() =>
  props.entries.filter(
    (e) =>
      e.id &&
      e.id !== props.noteId &&
      ((e.type === 'note' && (!e.documentType || e.documentType === 'markdown')) ||
        (e.type === 'office' && e.fileType === 'pdf')),
  ),
);
const filter = ref(''),
  selected = ref(''),
  html = ref(''),
  loading = ref(false),
  failure = ref(''),
  pdfPage = ref(1);
const found = computed(() =>
  choices.value.filter((e) =>
    e.path.toLocaleLowerCase().includes(filter.value.trim().toLocaleLowerCase()),
  ),
);
const entry = computed(() => choices.value.find((e) => e.id === selected.value));
const loadedVersion = ref<string>();
const bytes = shallowRef<ArrayBuffer>();
const archiving = ref(false),
  archiveMessage = ref('');
const body = ref<HTMLElement>(),
  quote = ref(''),
  line = ref(1),
  chooser = ref<HTMLSelectElement>();
const scroll = new Map<string, number>();
const md = new MarkdownIt({ html: false, linkify: false, breaks: true });
// A reference pane must never load external resources or navigate away from the draft.
md.renderer.rules.image = (tokens, i) =>
  md.utils.escapeHtml('〔图片 · ' + (tokens[i].content || '附件') + '〕');
md.renderer.rules.link_open = () => '<span class="citation-link">';
md.renderer.rules.link_close = () => '</span>';
function render(content: string) {
  // Keep the original line numbers even when hiding YAML properties.
  const front = frontmatterRange(content);
  const text = front
    ? content.slice(0, front.end).replace(/[^\r\n]/g, '') + content.slice(front.end)
    : content;
  const tokens = md.parse(text, {});
  for (const token of tokens)
    if (token.map && (token.nesting === 1 || token.type === 'code_block' || token.type === 'fence'))
      token.attrSet('data-line', String(token.map[0] + 1));
  return DOMPurify.sanitize(md.renderer.render(tokens, md.options, {}));
}
let request: AbortController | undefined;
watch(selected, async (id, last) => {
  if (body.value && last) scroll.set(last, body.value.scrollTop);
  request?.abort();
  const source = entry.value;
  loadedVersion.value = source?.updatedAt;
  bytes.value = undefined;
  quote.value = '';
  archiveMessage.value = '';
  html.value = '';
  failure.value = '';
  loading.value = false;
  pdfPage.value = 1;
  if (!id || !source) return;
  const signal = (request = new AbortController()).signal;
  loading.value = true;
  try {
    if (source.type === 'office') {
      const response = await fetch(
        '/api/office/documents/' + encodeURIComponent(id) + '/download',
        {
          credentials: 'same-origin',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
        },
      );
      if (!response.ok) throw Error('PDF 暂不可读取，请检查原件。');
      const data = await response.arrayBuffer();
      if (!signal.aborted) bytes.value = data;
    } else {
      const result = await api<NoteDocument>(
        '/api/notes/' + encodeURIComponent(id),
        'GET',
        undefined,
        { signal },
      );
      if (!signal.aborted) {
        html.value = render(result.content);
        await nextTick();
        if (body.value) body.value.scrollTop = scroll.get(id) || 0;
      }
    }
  } catch (e) {
    if (!signal.aborted) failure.value = (e as Error).message;
  } finally {
    if (!signal.aborted) loading.value = false;
  }
});
watch(entry, (e) => {
  if (!e && selected.value) selected.value = '';
});
watch(
  () => props.visible,
  (v) => {
    if (v && !selected.value) nextTick(() => chooser.value?.focus());
  },
);
function capture() {
  const selection = window.getSelection();
  if (!props.visible || !selection?.rangeCount || selection.isCollapsed || !body.value) return;
  const range = selection.getRangeAt(0);
  if (!body.value.contains(range.commonAncestorContainer)) return;
  const el =
    range.startContainer.nodeType === 1
      ? (range.startContainer as Element)
      : range.startContainer.parentElement;
  const block = el?.closest('[data-line]');
  const start = Number(block?.getAttribute('data-line') || 1);
  let offset = 0;
  if (block) {
    const before = range.cloneRange();
    before.selectNodeContents(block);
    before.setEnd(range.startContainer, range.startOffset);
    offset = before.cloneContents().querySelectorAll('br').length;
  }
  line.value = start + offset;
  quote.value = selection.toString().trim();
}
async function saveQuote() {
  const target = entry.value;
  const text = quote.value;
  if (!target?.id || !text || text.length > 16384 || archiving.value) return;
  const source = target.id;
  const sourceVersion = loadedVersion.value;
  const path = '/api/studio/reading?' + new URLSearchParams({ source, context: '1' });
  const position = bytes.value ? pdfPage.value : line.value;
  archiving.value = true;
  archiveMessage.value = '';
  try {
    // Add a quote to the existing source without changing its reading position.
    const { entry: prior, base } = await api<{
      entry: Studio['reading'][number] | null;
      base: unknown;
    }>(path);
    if (entry.value?.id !== source || !props.visible) return;
    await api(path, 'POST', {
      title: target.name.slice(0, 120),
      base,
      progress: prior?.progress ?? 0,
      page: prior?.page,
      pages: prior?.pages,
      sourceVersion: prior ? prior.sourceVersion : sourceVersion,
      quote: { text, comment: '', line: position, sourceVersion },
    });
    if (entry.value?.id === source) archiveMessage.value = '已保存到阅读中心的摘录库';
  } catch (error) {
    if (entry.value?.id === source) archiveMessage.value = '未能确认摘录，请重试。' + String(error);
  } finally {
    archiving.value = false;
  }
}
function insert() {
  const target = entry.value;
  if (!target || !quote.value || quote.value.length > 16384) return;
  emit('quote', {
    text: quote.value,
    path: target.path,
    line: bytes.value ? pdfPage.value : line.value,
    pdf: !!bytes.value,
  });
}
onMounted(() => {
  document.addEventListener('selectionchange', capture);
  chooser.value?.focus();
});
onBeforeUnmount(() => {
  request?.abort();
  document.removeEventListener('selectionchange', capture);
});
</script>
<template>
  <aside aria-label="对照阅读" class="reference-reader" @keydown.esc.stop.prevent="emit('close')">
    <header>
      <Icon name="book" :size="18" />
      <h2>对照阅读</h2>
      <span>只读</span
      ><button type="button" title="收起参考" aria-label="收起参考" @click="emit('close')">
        <Icon name="close" :size="18" />
      </button>
    </header>
    <div class="reference-choose">
      <input
        v-model="filter"
        type="search"
        aria-label="筛选参考资料"
        placeholder="按文件名或目录筛选"
      />
      <select ref="chooser" v-model="selected" aria-label="选择参考资料">
        <option value="">选择笔记或 PDF</option>
        <option v-for="item in found" :key="item.id" :value="item.id">{{ item.path }}</option>
      </select>
    </div>
    <p v-if="loading" role="status">正在打开参考资料…</p>
    <p v-else-if="failure" role="alert">{{ failure }}</p>
    <p v-else-if="!selected">选择一份资料，选中需要的文字，即可连同来源插入当前笔记。</p>
    <div class="reference-body" :class="{ 'pdf-reference': bytes }" ref="body">
      <OfficePdf
        v-if="bytes"
        :key="selected"
        :bytes="bytes"
        :id="selected"
        :title="entry?.name || 'PDF'"
        reference
        @page-change="
          (p) => {
            pdfPage = p;
            quote = '';
          }
        "
        @error="failure = $event"
      />
      <article v-else-if="html" class="reference-text" v-html="html"></article>
    </div>
    <p v-if="archiveMessage" role="status">{{ archiveMessage }}</p>
    <footer>
      <span v-if="quote"
        >{{ bytes ? '第 ' + pdfPage + ' 页' : '第 ' + line + ' 行' }} · {{ quote.length }} 字{{
          quote.length > 16384 ? '，请缩短选区' : ''
        }}</span
      >
      <span v-else>选中文字以摘录</span>
      <button
        type="button"
        class="archive-quote"
        :disabled="archiving || !quote || quote.length > 16384"
        @mousedown.prevent
        @click="saveQuote"
      >
        存入摘录库
      </button>
      <button
        type="button"
        :disabled="disabled || !quote || quote.length > 16384"
        @mousedown.prevent
        @click="insert"
      >
        插入摘录与来源
      </button>
    </footer>
  </aside>
</template>
<style scoped>
.reference-reader {
  display: flex;
  flex-direction: column;
  position: fixed;
  z-index: 61;
  inset: 0 0 0 auto;
  width: var(--reference-width);
  background: var(--panel);
  color: var(--text);
  border-left: 1px solid var(--border);
  font-size: 14px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.reference-reader header,
.reference-reader footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  min-height: 55px;
  border-bottom: 1px solid var(--border);
}
.reference-reader h2 {
  font-size: 16px;
  margin: 0;
}
.reference-reader span,
.reference-reader > p {
  color: var(--muted);
  font-size: 13px;
}
.reference-reader > p {
  padding: 0 16px;
}
.reference-reader button {
  border: none;
  border-radius: 8px;
  color: inherit;
  background: transparent;
  cursor: pointer;
  min-height: 40px;
  margin-left: auto;
  min-width: 38px;
}
.reference-reader footer button.archive-quote {
  color: var(--blue);
  background: var(--blue-soft);
}
.reference-reader footer {
  flex-wrap: wrap;
  gap: 6px;
  padding-block: 8px;
  border-top: 1px solid var(--border);
  padding-bottom: max(10px, env(safe-area-inset-bottom));
}
.reference-reader footer button {
  padding: 6px 11px;
  background: var(--blue);
  color: var(--on-accent);
  flex: none;
}
.reference-reader button:disabled {
  opacity: 0.5;
  cursor: default;
}
.reference-choose {
  display: grid;
  padding: 12px;
  gap: 8px;
}
.reference-choose :is(select, input) {
  padding: 9px;
  min-width: 0;
  width: 100%;
  font: inherit;
  font-size: 16px;
  color: inherit;
  background: var(--surface);
  border: 1px solid var(--ui-field-line);
  border-radius: 9px;
}
.reference-body {
  flex: 1;
  overflow: auto;
  min-height: 0;
  overscroll-behavior: contain;
}
.reference-body.pdf-reference {
  display: flex;
  overflow: hidden;
  padding: 0 8px 10px;
}
.reference-text {
  padding: 0 18px 20px;
  line-height: 1.85;
  font-size: 16px;
  user-select: text;
}
.reference-text :deep(pre) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--surface);
  padding: 10px;
}
.reference-text :deep(h1) {
  font-size: 22px;
}
.reference-text :deep(h2) {
  font-size: 19px;
}
.reference-text :deep(.citation-link) {
  color: var(--blue);
}
.reference-text :deep(blockquote) {
  margin-inline: 0;
  padding-left: 12px;
  border-left: 3px solid var(--border);
}
@media (max-width: 899px) {
  .reference-reader {
    width: min(100vw, 510px);
    box-shadow: -10px 0 34px #13204420;
  }
}
</style>
