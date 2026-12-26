<script setup lang="ts">
import { ref, computed } from 'vue';
import type { Studio } from '../../../shared/studio';
import type { TreeEntry } from '../../../shared/contracts';
import { uuid, download } from './mini';

type Entry = Studio['reading'][number];
type Quote = Entry['quotes'][number];
const props = defineProps<{ data: Studio; entries: TreeEntry[]; saving?: boolean }>();
const emit = defineEmits<{
  save: [];
  open: [id: string, line?: number];
  file: [id: string, page?: number];
  clip: [capture: { title: string; sourceUrl: string; markdown: string }];
}>();
const source = ref(''),
  name = ref(''),
  query = ref(''),
  active = ref(''),
  text = ref(''),
  comment = ref(''),
  line = ref<number | ''>(0),
  editing = ref(-1),
  original = ref(''),
  error = ref(''),
  unread = ref(false);
const documents = computed(() =>
  props.entries.filter((e) => (e.type === 'note' || e.type === 'office') && e.id),
);
const catalogue = computed(() => new Map(documents.value.map((e) => [e.id!, e])));
const filtered = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return props.data.reading.filter(
    (r) =>
      (!unread.value || r.progress !== 100) &&
      [r.name, r.source, ...r.quotes.flatMap((q) => [q.text, q.comment])].some((s) =>
        s.toLocaleLowerCase().includes(term),
      ),
  );
});
const visible = computed(() => {
  const current = props.data.reading.find((r) => r.id === active.value);
  return current && !filtered.value.includes(current)
    ? [current, ...filtered.value]
    : filtered.value;
});
function draft() {
  return JSON.stringify({ text: text.value, comment: comment.value, line: line.value || 0 });
}
const dirtyQuote = computed(() => !!active.value && draft() !== original.value);
function hasUnsavedChanges() {
  return !!(dirtyQuote.value || source.value || name.value);
}
function requestLeave() {
  return !hasUnsavedChanges() || confirm('离开会清空尚未添加的资料或正在编辑的摘录，继续吗？');
}
defineExpose({ hasUnsavedChanges, requestLeave });

function webLink(value: string) {
  if (!/^https?:\/\//i.test(value) || /[\\\r\n\t]/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.href.length > 2048) return;
    return url.href;
  } catch {
    return;
  }
}
function fragment(source: string, selected: string) {
  const href = webLink(source);
  const value = selected.trim().replace(/\s+/gu, ' ');
  if (!href || !value) return;
  const url = new URL(href);
  // Hyphens and commas are syntax in a text-fragment directive, even inside
  // the selected text. Keep the original anchor but replace any old directive.
  const encode = (s: string) => encodeURIComponent(s).replace(/-/g, '%2D');
  try {
    let selector = encode(value);
    if (selector.length > 2048) {
      const points = Array.from(value);
      selector = encode(points.slice(0, 80).join('')) + ',' + encode(points.slice(-80).join(''));
    }
    url.hash = url.hash.slice(1).split(':~:')[0] + ':~:text=' + selector;
    return url.href;
  } catch {
    return;
  }
}
function safeMarkdown(value: string) {
  return value.replace(/[\\`*_~\[\]<>#!&$]/g, '\\$&');
}
function clip(item: Entry, quote?: Quote) {
  const sourceUrl = webLink(item.source);
  if (!sourceUrl) return;
  const markdown = quote
    ? safeMarkdown(quote.text) + (quote.comment ? '\n\n批注 · ' + safeMarkdown(quote.comment) : '')
    : safeMarkdown(sourceUrl);
  emit('clip', { title: item.name, sourceUrl, markdown });
}
function pdf(item: Entry) {
  const entry = catalogue.value.get(item.source);
  return entry?.type === 'office' && entry.fileType === 'pdf';
}
function hasLocation(item: Entry) {
  return catalogue.value.get(item.source)?.type === 'note' || pdf(item);
}
function changed(item: Entry, stamp?: string) {
  const current = catalogue.value.get(item.source)?.updatedAt;
  return !!stamp && !!current && stamp !== current;
}
function apply(reading: Entry[]) {
  if (new TextEncoder().encode(JSON.stringify({ ...props.data, reading })).byteLength > 1800000) {
    error.value = '此次修改将超过工作台的 1.8 MB 限制，请先精简其他资料。';
    return false;
  }
  props.data.reading = reading;
  error.value = '';
  emit('save');
  return true;
}
function replace(item: Entry, update: Partial<Entry>) {
  return apply(props.data.reading.map((r) => (r.id === item.id ? { ...r, ...update } : r)));
}
function add() {
  const item = catalogue.value.get(source.value);
  const target = item?.id || webLink(source.value.trim());
  if (!target) {
    error.value = '请选择笔记或办公文档，或填写不含账号密码的有效 HTTP(S) 地址。';
    return;
  }
  if (props.data.reading.some((r) => r.source === target)) {
    error.value = '已加入阅读列表';
    return;
  }
  if (props.data.reading.length >= 2000) {
    error.value = '阅读列表已满，请先整理。';
    return;
  }
  if (
    apply([
      {
        id: uuid(),
        name: (name.value.trim() || item?.name || target).slice(0, 120),
        source: target,
        sourceVersion: item?.updatedAt,
        progress: 0,
        quotes: [],
      },
      ...props.data.reading,
    ])
  ) {
    source.value = '';
    name.value = '';
  }
}
function visit(item: Entry, location?: number) {
  const target = catalogue.value.get(item.source);
  if (target?.type === 'office')
    emit('file', item.source, pdf(item) ? location || item.page : undefined);
  else if (target?.type === 'note') emit('open', item.source, location || undefined);
}
function setProgress(item: Entry, value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 100 || item.progress === value) return;
  const page =
    pdf(item) && item.pages ? Math.max(1, Math.round((item.pages * value) / 100)) : undefined;
  replace(item, {
    progress: value,
    page,
    sourceVersion: catalogue.value.get(item.source)?.updatedAt,
  });
}
function resetQuote() {
  active.value = '';
  text.value = comment.value = original.value = '';
  line.value = 0;
  editing.value = -1;
}
function editQuote(item: Entry, index = -1) {
  if (active.value === item.id && editing.value === index) return;
  if (dirtyQuote.value && !confirm('放弃当前未保存的摘录或批注？')) return;
  const quote = item.quotes[index];
  active.value = item.id;
  editing.value = index;
  text.value = quote?.text ?? '';
  comment.value = quote?.comment ?? '';
  line.value = quote?.line || 0;
  original.value = draft();
  error.value = '';
}
function cancelQuote() {
  if (!dirtyQuote.value || confirm('确认放弃正在编辑的摘录和批注？')) resetQuote();
}
function excerpt(item: Entry) {
  if (item.id !== active.value) return;
  const position = line.value === '' ? 0 : line.value;
  if (!text.value.trim() || text.value.length > 16384 || comment.value.length > 16384) {
    error.value = '请填写摘录原文。摘录和批注各限 16384 字。';
    return;
  }
  if (
    !Number.isSafeInteger(position) ||
    position < 0 ||
    (pdf(item) && item.pages && position > item.pages)
  ) {
    error.value = '原文位置无效，请核对行号或页码。';
    return;
  }
  const old = item.quotes[editing.value];
  if (!old && item.quotes.length >= 500) {
    error.value = '每项资料最多保存 500 条摘录。';
    return;
  }
  const unchanged = !!old && old.text === text.value && old.line === position;
  const quote: Quote = {
    text: text.value,
    comment: comment.value,
    line: position,
    sourceVersion: unchanged ? old.sourceVersion : catalogue.value.get(item.source)?.updatedAt,
    start: unchanged ? old.start : undefined,
  };
  const quotes = item.quotes.slice();
  if (old) quotes[editing.value] = quote;
  else quotes.push(quote);
  if (replace(item, { quotes })) resetQuote();
}
function removeQuote(item: Entry, index: number) {
  if (item.id === active.value && dirtyQuote.value) {
    error.value = '请先保存或取消正在编辑的摘录。';
    return;
  }
  if (!confirm('删除这条摘录和批注？原件保留。')) return;
  if (
    replace(item, { quotes: item.quotes.filter((_, i) => i !== index) }) &&
    item.id === active.value
  )
    resetQuote();
}
function exportQuotes() {
  download(
    new Blob(
      [
        filtered.value
          .map(
            (r) =>
              '## ' +
              safeMarkdown(r.name) +
              '\n' +
              r.quotes
                .map(
                  (q) =>
                    '> ' +
                    safeMarkdown(q.text).replaceAll('\n', '\n> ') +
                    '\n\n' +
                    safeMarkdown(q.comment) +
                    '\n\n来源 ' +
                    safeMarkdown(catalogue.value.get(r.source)?.path || r.source) +
                    (q.line ? ' · 第 ' + q.line + (pdf(r) ? ' 页' : ' 行') : ''),
                )
                .join('\n\n'),
          )
          .join('\n\n'),
      ],
      { type: 'text/markdown;charset=utf-8' },
    ),
    '阅读摘录.md',
  );
}
function remove(id: string) {
  if (active.value === id && dirtyQuote.value) {
    error.value = '请先保存或取消正在编辑的摘录。';
    return;
  }
  if (
    confirm('从阅读列表移除这项资料和对应批注？原件将保留。') &&
    apply(props.data.reading.filter((r) => r.id !== id)) &&
    active.value === id
  )
    resetQuote();
}
</script>
<template>
  <form class="line" @submit.prevent="add">
    <select
      :value="catalogue.has(source) ? source : ''"
      @change="source = ($event.target as HTMLSelectElement).value"
      aria-label="选择笔记或办公文档"
    >
      <option value="">选择笔记或办公文档</option>
      <option v-for="e in documents" :key="e.id" :value="e.id">
        {{ e.type === 'office' ? e.fileType.toUpperCase() : '笔记' }} · {{ e.path }}
      </option>
    </select>
    <input
      :value="catalogue.has(source) ? '' : source"
      @input="source = ($event.target as HTMLInputElement).value"
      placeholder="https://"
      aria-label="网页地址"
      maxlength="2048"
    />
    <input v-model="name" placeholder="显示名称" maxlength="120" />
    <button class="accent" :disabled="saving">稍后阅读</button>
  </form>
  <p>
    网页摘录使用浏览器的文字定位，原文变化或浏览器不支持时可在页面内搜索。需持久高亮时，先将摘录剪藏为笔记，或用“保存网页”提取正文，再在阅读模式中选中文字。
  </p>
  <p v-if="error" role="alert">{{ error }}</p>
  <div class="line">
    <input v-model="query" placeholder="搜索摘录、批注和标题" />
    <label><input type="checkbox" v-model="unread" />仅未读完</label>
    <button @click="exportQuotes">导出摘录</button>
  </div>
  <p v-if="visible.length !== filtered.length">正在编辑的资料已保留在首位，不计入筛选导出。</p>
  <section class="tile" v-for="item in visible" :key="item.id">
    <div class="line">
      <template v-if="webLink(item.source)">
        <a :href="webLink(item.source)" target="_blank" rel="noopener noreferrer">{{
          item.name
        }}</a>
        <button @click="clip(item)">剪藏网址</button>
      </template>
      <button v-else-if="catalogue.has(item.source)" @click="visit(item)">{{ item.name }}</button>
      <strong v-else>{{ item.name }}</strong>
      <label
        >进度
        <input
          type="range"
          min="0"
          max="100"
          :value="item.progress"
          @change="setProgress(item, Number(($event.target as HTMLInputElement).value))"
        />
        {{ item.progress }}%
      </label>
      <span v-if="pdf(item) && item.page"
        >第 {{ item.page }} 页{{ item.pages ? ' / 共 ' + item.pages + ' 页' : '' }}</span
      >
      <button @click="setProgress(item, item.progress === 100 ? 0 : 100)">
        {{ item.progress === 100 ? '标为未读' : '标为已读' }}
      </button>
      <button @click="editQuote(item)">添加摘录</button>
      <button @click="remove(item.id)">移除</button>
    </div>
    <p v-if="!webLink(item.source) && !catalogue.has(item.source)" role="alert">
      原文已移除或当前目录未载入，摘录仍保留。
    </p>
    <p v-else-if="changed(item, item.sourceVersion)" role="alert">
      原文已有变化，继续阅读前请核对位置。
    </p>
    <form v-if="active === item.id" class="line" @submit.prevent="excerpt(item)">
      <textarea v-model="text" required placeholder="摘录原文" maxlength="16384" />
      <textarea v-model="comment" placeholder="批注" maxlength="16384" />
      <label v-if="hasLocation(item)"
        >{{ pdf(item) ? '来源页码' : '来源行号' }}
        <input
          type="number"
          min="0"
          :max="pdf(item) ? item.pages : undefined"
          step="1"
          v-model.number="line"
          :aria-label="pdf(item) ? '来源页码' : '来源行号'"
        />
      </label>
      <button :disabled="saving">{{ editing < 0 ? '保存摘录' : '更新摘录' }}</button>
      <button type="button" @click="cancelQuote">取消编辑</button>
    </form>
    <article v-for="(q, i) in item.quotes" :key="i">
      <mark>{{ q.text }}</mark>
      <p>{{ q.comment }}</p>
      <p v-if="changed(item, q.sourceVersion)" role="alert">
        摘录后原文有变动，原位置或高亮可能失效。
      </p>
      <div class="line">
        <template v-if="webLink(item.source)">
          <a
            v-if="fragment(item.source, q.text)"
            :href="fragment(item.source, q.text)"
            target="_blank"
            rel="noopener noreferrer"
            >定位网页原文</a
          >
          <button @click="clip(item, q)">剪藏此摘录</button>
        </template>
        <button v-else-if="catalogue.has(item.source)" @click="visit(item, q.line)">
          {{
            q.line && hasLocation(item)
              ? '回到原文第 ' + q.line + (pdf(item) ? ' 页' : ' 行')
              : '打开原文'
          }}
        </button>
        <button @click="editQuote(item, i)">编辑摘录</button>
        <button @click="removeQuote(item, i)">删除摘录</button>
      </div>
    </article>
  </section>
</template>
<style scoped>
article {
  border-top: 1px solid #8799aa44;
  padding-top: 10px;
}
article :is(mark, p) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
