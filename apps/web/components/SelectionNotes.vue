<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, ApiError } from '../api';
import type { Studio } from '../../../shared/studio';
type Entry = Studio['reading'][number];
type Quote = Entry['quotes'][number];
type Base = { scope: string; id: string | null; token: string };
type ReadingState = { entry: Entry | null; base: Base; preserved?: boolean };
type Submission = Pick<Entry, 'progress' | 'page' | 'pages' | 'sourceVersion'> & {
  title: string;
  base: Base;
  quote?: Quote;
};
const props = defineProps<{
  source: string;
  sourceVersion?: string;
  title: string;
  target?: HTMLElement;
  page?: number;
  pages?: number;
}>();
const emit = defineEmits<{ resume: [page: number] }>();
const entry = ref<Entry>(),
  base = ref<Base>(),
  busy = ref(false),
  loading = ref(false),
  message = ref(''),
  markerMessage = ref(''),
  selection = ref(''),
  tooLong = ref(false),
  line = ref(0),
  offset = ref<number>(),
  pending = ref<Submission>();
const sourceChanged = computed(() => {
  const current = entry.value,
    version = props.sourceVersion;
  return (
    !!current &&
    (!!(current.pages && props.pages && current.pages !== props.pages) ||
      !!(
        version &&
        [current.sourceVersion, ...current.quotes.map((q) => q.sourceVersion)].some(
          (s) => s && s !== version,
        )
      ))
  );
});
const unavailable = computed(
  () =>
    busy.value || loading.value || !base.value || !!pending.value || !!(props.page && !props.pages),
);
let epoch = 0,
  observer: MutationObserver | undefined;
function hasUnsavedChanges() {
  return busy.value || !!pending.value;
}
function requestLeave() {
  return !busy.value && (!pending.value || confirm('这条批注尚未保存，确认放弃并离开？'));
}
defineExpose({ hasUnsavedChanges, requestLeave });
function capture() {
  const range = window.getSelection();
  const target = props.target;
  selection.value = '';
  tooLong.value = false;
  offset.value = undefined;
  if (
    !target ||
    !range?.rangeCount ||
    !range.anchorNode ||
    !range.focusNode ||
    !target.contains(range.anchorNode) ||
    !target.contains(range.focusNode) ||
    range.isCollapsed
  )
    return;
  const raw = range.toString();
  if (raw.trim().length > 16384) {
    tooLong.value = true;
    return;
  }
  selection.value = raw.trim();
  const picked = range.getRangeAt(0);
  const start = picked.startContainer;
  const element = start instanceof Element ? start : start.parentElement;
  line.value =
    props.page ||
    Number(element?.closest('[data-source-line]')?.getAttribute('data-source-line') || 0);
  const prefix = picked.cloneRange();
  prefix.selectNodeContents(target);
  prefix.setEnd(start, picked.startOffset);
  offset.value = prefix.toString().length + raw.length - raw.trimStart().length;
}
function locate(content: string, quote: Quote) {
  if (!quote.text) return -1;
  if (
    quote.start !== undefined &&
    quote.sourceVersion &&
    quote.sourceVersion === props.sourceVersion &&
    content.startsWith(quote.text, quote.start)
  )
    return quote.start;
  const first = content.indexOf(quote.text);
  return first >= 0 && content.indexOf(quote.text, first + 1) < 0 ? first : -1;
}
function marker() {
  globalThis.CSS?.highlights?.delete('dooknow-annotation');
  markerMessage.value = '';
  const target = props.target;
  const items = entry.value?.quotes.filter((q) => !props.page || q.line === props.page);
  if (!items?.length) return;
  if (!target) {
    if (props.page) markerMessage.value = '本页有摘录，可在“文字与批注”中查看高亮。';
    return;
  }
  if (!globalThis.CSS?.highlights || typeof Highlight === 'undefined') {
    markerMessage.value = '浏览器不支持文字高亮，已存摘录仍可在阅读列表中查看。';
    return;
  }
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
  const merged = nodes.map((n) => n.data).join('');
  const highlights = new Highlight();
  let missing = 0;
  for (const quote of items.slice(-100)) {
    const index = locate(merged, quote);
    if (index < 0) {
      missing++;
      continue;
    }
    const range = new Range();
    let pos = 0;
    for (const node of nodes) {
      const end = pos + node.length;
      if (index >= pos && index < end) range.setStart(node, index - pos);
      if (index + quote.text.length <= end) {
        range.setEnd(node, index + quote.text.length - pos);
        highlights.add(range);
        break;
      }
      pos = end;
    }
  }
  CSS.highlights.set('dooknow-annotation', highlights);
  markerMessage.value = [
    missing ? missing + ' 条摘录未找到唯一匹配，高亮已暂停，原批注仍保留。' : '',
    items.length > 100 ? '此处仅标出最近 100 条摘录。' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
watch(
  [() => props.target, () => props.page, () => props.sourceVersion],
  ([target]) => {
    observer?.disconnect();
    selection.value = '';
    tooLong.value = false;
    if (target) {
      observer = new MutationObserver(marker);
      observer.observe(target, { subtree: true, childList: true, characterData: true });
      // The reader may have selected text while the preview ref was being attached.
      capture();
    }
    marker();
  },
  { immediate: true, flush: 'post' },
);

const url = () =>
  '/api/studio/reading?' + new URLSearchParams({ source: props.source, context: '1' });
function accept(state: ReadingState) {
  if (!state.base || (base.value && state.base.scope !== base.value.scope))
    throw Error('当前知识库已变更，请重新打开资料后核对阅读进度。');
  base.value = state.base;
  entry.value = state.entry || undefined;
  marker();
}
async function load() {
  const pass = epoch;
  loading.value = true;
  try {
    const state = await api<ReadingState>(url());
    if (pass !== epoch) return false;
    accept(state);
    message.value = '';
    return true;
  } catch (e) {
    if (pass === epoch) message.value = '未能读取阅读进度。' + String(e);
    return false;
  } finally {
    if (pass === epoch) loading.value = false;
  }
}
function changeSource() {
  epoch++;
  busy.value = false;
  entry.value = undefined;
  base.value = undefined;
  pending.value = undefined;
  selection.value = '';
  message.value = '';
  marker();
  void load();
}
watch(() => props.source, changeSource);
onMounted(() => {
  document.addEventListener('selectionchange', capture);
  capture();
  void load();
});
onBeforeUnmount(() => {
  epoch++;
  document.removeEventListener('selectionchange', capture);
  observer?.disconnect();
  globalThis.CSS?.highlights?.delete('dooknow-annotation');
});
function progress() {
  if (props.page && props.pages)
    return props.page === props.pages
      ? 100
      : Math.min(99, Math.round((props.page * 100) / props.pages));
  const box = props.target;
  if (!box) return 0;
  return Math.min(
    100,
    Math.max(
      0,
      Math.round((box.scrollTop * 100) / Math.max(1, box.scrollHeight - box.clientHeight)),
    ),
  );
}
async function submit(input: Submission) {
  if (busy.value || loading.value) return;
  const pass = epoch;
  busy.value = true;
  if (input.quote) pending.value = input;
  try {
    const result = await api<ReadingState>(url(), 'POST', input);
    if (pass !== epoch) return;
    if (!result.entry) throw Error('未收到已保存的阅读位置');
    accept(result);
    pending.value = undefined;
    message.value = input.quote
      ? result.preserved
        ? '已保存摘录，保留了另一端更新的阅读进度。'
        : '已保存摘录'
      : '已保存当前位置';
  } catch (e) {
    if (pass !== epoch) return;
    if (e instanceof ApiError && e.status === 409) {
      const synced = await load();
      if (synced && pass === epoch)
        message.value = input.quote
          ? '原阅读条目已经变动。请先复制下方未保存的摘录和批注，再核对新条目。'
          : '其他页面已更新阅读位置。已读取最新进度，如要改为本页，请再次保存当前位置。';
    } else message.value = String(e);
  } finally {
    if (pass === epoch) busy.value = false;
  }
}
async function store(annotate: boolean) {
  if (unavailable.value || !base.value || (annotate && !selection.value)) return;
  const input: Submission = {
    title: props.title.slice(0, 120),
    progress: progress(),
    base: base.value,
    sourceVersion: props.sourceVersion,
    ...(props.page && props.pages ? { page: props.page, pages: props.pages } : {}),
  };
  if (annotate) {
    const text = selection.value,
      position = line.value,
      start = offset.value;
    const comment = prompt('为选中文字添加批注，可留空');
    if (comment === null) return;
    input.quote = { text, line: position, start, comment, sourceVersion: props.sourceVersion };
  }
  await submit(input);
}
function discard() {
  if (!busy.value && pending.value && confirm('确认放弃尚未保存的批注？')) {
    pending.value = undefined;
    message.value = '';
  }
}
async function resume() {
  if (busy.value || loading.value || pending.value || !(await load())) return;
  const current = entry.value;
  if (!current) {
    message.value = '还没有保存的阅读进度。';
    return;
  }
  if (props.pages) {
    const page = current.page ?? Math.round((current.progress * props.pages) / 100);
    emit('resume', Math.min(props.pages, Math.max(1, page)));
  } else if (props.target)
    props.target.scrollTop =
      (Math.max(0, props.target.scrollHeight - props.target.clientHeight) * current.progress) / 100;
}
</script>
<template>
  <div class="selection-notes">
    <button class="progress-action" @mousedown.prevent @click="store(false)" :disabled="unavailable">
      保存当前位置
    </button>
    <button
      class="progress-action"
      @click="resume"
      :disabled="busy || loading || !!pending || !!(page && !pages)"
    >
      读取已存进度<span v-if="entry"> · {{ entry.page && pages ? '第 ' + entry.page + ' 页' : entry.progress + '%' }}</span>
    </button>
    <button v-if="selection" @mousedown.prevent @click="store(true)" :disabled="unavailable">
      高亮与批注
    </button>
    <small v-if="message" role="status">{{ message }}</small>
    <small v-if="sourceChanged" role="alert">原文已有变化，旧摘录和阅读位置可能偏移。</small>
    <small v-if="markerMessage" role="status">{{ markerMessage }}</small>
    <small v-if="tooLong" role="alert">单次摘录限 16384 字，请缩短选区。</small>
    <section v-if="pending?.quote && !busy" class="unsaved-quote">
      <strong>待保存的摘录</strong>
      <blockquote>{{ pending.quote.text }}</blockquote>
      <textarea v-model="pending.quote.comment" maxlength="16384" aria-label="待保存的批注" />
      <button
        @click="submit(pending)"
        :disabled="
          loading ||
          pending.quote.comment.length > 16384 ||
          (!!pending.base.id && pending.base.id !== base?.id)
        "
      >
        重试保存批注
      </button>
      <button @click="discard">放弃批注</button>
    </section>
  </div>
</template>
<style>
.selection-notes {
  display: flex;
  gap: 4px 8px;
  align-items: center;
  flex-wrap: wrap;
  padding: 3px 10px;
  flex: none;
}
.selection-notes button {
  font: inherit;
  color: var(--muted);
  font-size: 13px;
  padding: 5px 8px;
  min-height: var(--ui-control, 36px);
  border-radius: var(--ui-radius, 8px);
  background: none;
  border: none;
  cursor: pointer;
}
.selection-notes button:disabled {
  opacity: 0.55;
  cursor: default;
}
.selection-notes button:hover {
  color: var(--text);
  background: #899bac20;
}
.selection-notes [role='alert'] {
  color: var(--ui-danger-text, #bd513e);
}
.selection-notes small { overflow-wrap: anywhere; }
@media (max-width: 420px) {
  .selection-notes { padding-inline: 6px; gap: 4px; }
  .selection-notes button { padding-inline: 4px; }
}
.selection-notes .unsaved-quote {
  width: 100%;
  max-height: 25dvh;
  overflow: auto;
}
.selection-notes .unsaved-quote :is(blockquote, textarea) {
  display: block;
  max-width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
::highlight(dooknow-annotation) {
  background: #ffda6499;
  color: inherit;
}
</style>
