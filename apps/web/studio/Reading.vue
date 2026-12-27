<script setup lang="ts">
import PageState from '../components/PageState.vue';
import QuoteLibrary from './QuoteLibrary.vue';
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { pageMemory } from './page-memory';
import type { DeferredTables, Studio } from '../../../shared/studio';
import { studioLimit, studioUsage } from '../../../shared/studio-integrity';
import type { TreeEntry } from '../../../shared/contracts';
import { uuid, download } from './mini';

type Entry = Studio['reading'][number];
type Quote = Entry['quotes'][number];
const props = defineProps<{
  data: Studio;
  deferred?: DeferredTables;
  scope?: string;
  entries: TreeEntry[];
  saving?: boolean;
}>();
const emit = defineEmits<{
  save: [];
  open: [id: string, line?: number];
  file: [id: string, page?: number];
  clip: [capture: { title: string; sourceUrl: string; markdown: string; fromQuotes?: boolean }];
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
const shelf = ref<HTMLElement>();
const library = ref<InstanceType<typeof QuoteLibrary>>();
const libraryOpen = ref(false);
const relocating = ref(false);
async function relocate(item: Entry, index: number) {
  if (dirtyQuote.value && !confirm('放弃当前未提交的摘录编辑并重新定位？')) return;
  resetQuote();
  libraryOpen.value = false;
  query.value = '';
  unread.value = false;
  editQuote(item, index);
  relocating.value = true;
  await nextTick();
  shelf.value?.querySelector<HTMLElement>('.quote-form')?.scrollIntoView({ block: 'center' });
}
function toggleLibrary() {
  if (libraryOpen.value && library.value?.hasDraft() && !confirm('放弃尚未保存的标签和项目选择？'))
    return;
  libraryOpen.value = !libraryOpen.value;
}
function classify(item: Entry, position: number, tags: string[], projectId: string) {
  if (!props.data.reading.includes(item) || !item.quotes[position] || props.saving) return false;
  const quotes = item.quotes.slice();
  const next = { ...quotes[position] };
  if (tags.length) next.tags = tags;
  else delete next.tags;
  if (projectId) next.projectId = projectId;
  else delete next.projectId;
  quotes[position] = next;
  return replace(item, { quotes });
}
const adding = ref(!props.data.reading.length);
const memory = pageMemory(props.scope, 'reading-position');
const last = ref('');
const expanded = ref<string[]>([]);
let viewport: HTMLElement | null = null,
  offset = 0;
const continuable = computed(() =>
  props.data.reading.filter(
    (item) => item.progress < 100 && (webLink(item.source) || catalogue.value.has(item.source)),
  ),
);
const resume = computed(
  () =>
    continuable.value.find((item) => item.id === last.value) ||
    continuable.value.find((item) => item.progress > 0) ||
    continuable.value[0],
);
function remember() {
  memory.write(
    JSON.stringify({
      q: query.value,
      unread: unread.value,
      last: last.value,
      expanded: expanded.value,
      offset,
    }),
  );
}
function scrollPosition() {
  offset = viewport?.scrollTop || 0;
}
function track(item: Entry) {
  last.value = item.id;
  remember();
}
function toggleQuotes(item: Entry) {
  expanded.value = expanded.value.includes(item.id)
    ? expanded.value.filter((id) => id !== item.id)
    : [...expanded.value, item.id];
}
function quotes(item: Entry) {
  const term = query.value.trim().toLocaleLowerCase();
  const all = item.quotes.map((quote, i) => ({ quote, i }));
  if (expanded.value.includes(item.id)) return all;
  if (term) {
    const found = all.filter(({ quote }) =>
      [quote.text, quote.comment].some((part) => part.toLocaleLowerCase().includes(term)),
    );
    if (found.length) return found;
  }
  return all.slice(-1);
}
onMounted(async () => {
  viewport = shelf.value?.closest('main') || null;
  try {
    const stored = JSON.parse(memory.read() || 'null');
    if (stored) {
      if (typeof stored.q === 'string') query.value = stored.q.slice(0, 500);
      unread.value = stored.unread === true;
      if (typeof stored.last === 'string') last.value = stored.last;
      if (Array.isArray(stored.expanded))
        expanded.value = stored.expanded
          .filter((id: unknown) => typeof id === 'string')
          .slice(0, 2000);
      if (Number.isFinite(stored.offset)) offset = stored.offset;
    }
  } catch {
    /* Invalid preferences do not prevent opening the shelf. */
  }
  await nextTick();
  if (viewport) {
    viewport.scrollTop = offset;
    viewport.addEventListener('scroll', scrollPosition, { passive: true });
  }
});
onBeforeUnmount(() => {
  viewport?.removeEventListener('scroll', scrollPosition);
  viewport = null;
  remember();
});
watch([query, unread, expanded], remember);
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
  return !!(dirtyQuote.value || source.value || name.value || library.value?.hasDraft());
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
  if (studioUsage({ ...props.data, reading }, props.deferred).total > studioLimit) {
    error.value =
      '此次修改将超过工作台的 ' + studioLimit / 1000000 + ' MB 限制，请先精简其他资料。';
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
    query.value = '';
    adding.value = false;
  }
}
function visit(item: Entry, location?: number) {
  track(item);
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
  relocating.value = false;
  active.value = '';
  text.value = comment.value = original.value = '';
  line.value = 0;
  editing.value = -1;
}
function editQuote(item: Entry, index = -1) {
  if (active.value === item.id && editing.value === index) return;
  if (dirtyQuote.value && !confirm('放弃当前未保存的摘录或批注？')) return;
  relocating.value = false;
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
  const unchanged = !!old && !relocating.value && old.text === text.value && old.line === position;
  const quote: Quote = {
    ...(old?.tags ? { tags: old.tags } : {}),
    ...(old?.projectId ? { projectId: old.projectId } : {}),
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
  <div class="reading-view" ref="shelf">
    <div class="ui-section-heading">
      <h3 class="section-title">{{ libraryOpen ? '摘录库' : '阅读与摘录' }}</h3>
      <button type="button" :aria-pressed="libraryOpen" @click="toggleLibrary">
        {{ libraryOpen ? '返回阅读列表' : '摘录库' }}
      </button>
      <button
        v-if="!libraryOpen"
        class="quiet"
        type="button"
        :aria-expanded="adding"
        @click="adding = !adding"
      >
        {{ adding ? '收起新增' : '添加资料' }}
      </button>
      <span class="hint" v-if="!libraryOpen"
        >共 {{ data.reading.length }} 项 ·
        {{ data.reading.filter((entry) => entry.progress < 100).length }} 项未读完</span
      >
    </div>
    <QuoteLibrary
      v-if="libraryOpen"
      ref="library"
      :data="data"
      :catalogue="catalogue"
      :saving="saving"
      :classify="classify"
      :web-link="webLink"
      :fragment="fragment"
      @visit="visit"
      @relocate="relocate"
      @clip="(value) => emit('clip', value)"
    />
    <p v-if="libraryOpen && error" role="alert">{{ error }}</p>
    <template v-if="!libraryOpen">
      <section v-if="resume && !query" class="ui-panel reading-resume">
        <div>
          <small>继续阅读 · {{ resume.progress }}%</small><strong>{{ resume.name }}</strong>
        </div>
        <a
          v-if="webLink(resume.source)"
          :href="webLink(resume.source)"
          @click="track(resume)"
          target="_blank"
          rel="noopener noreferrer"
          >继续阅读</a
        >
        <button class="accent" v-else @click="visit(resume)">继续阅读</button>
      </section>
      <form v-if="adding" class="reading-input ui-panel" @submit.prevent="add">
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
      <p v-if="webLink(source)" class="hint">
        网页使用浏览器文字定位。需要持久高亮时，请先剪藏为笔记。
      </p>
      <p v-if="error" role="alert">{{ error }}</p>
      <div v-if="data.reading.length" class="line reading-filters">
        <input
          type="search"
          maxlength="500"
          aria-label="检索阅读列表"
          v-model="query"
          placeholder="搜索摘录、批注和标题"
        />
        <label><input type="checkbox" v-model="unread" />仅未读完</label>
        <button @click="exportQuotes">导出摘录</button>
      </div>
      <p v-if="visible.length !== filtered.length">正在编辑的资料已保留在首位，不计入筛选导出。</p>
      <PageState
        v-if="!data.reading.length"
        icon="book"
        title="建立阅读列表"
        description="选择库内资料或粘贴网页地址，加入稍后阅读。阅读时可以记录进度、摘录和批注。"
      >
        <button v-if="!adding" class="accent" @click="adding = true">添加第一份资料</button>
      </PageState>
      <PageState v-else-if="!visible.length" icon="search" title="没有符合筛选条件的阅读资料">
        <button
          @click="
            query = '';
            unread = false;
          "
        >
          清除筛选
        </button>
      </PageState>
      <section class="tile reading-entry" v-for="item in visible" :key="item.id">
        <div class="reading-head">
          <div class="reading-title">
            <template v-if="webLink(item.source)">
              <a
                :href="webLink(item.source)"
                @click="track(item)"
                target="_blank"
                rel="noopener noreferrer"
                >{{ item.name }}</a
              >
            </template>
            <button
              v-else-if="catalogue.has(item.source)"
              class="reading-open"
              @click="visit(item)"
              :title="'继续阅读 · ' + item.name"
            >
              {{ item.name }}
            </button>
            <strong v-else>{{ item.name }}</strong>
            <div class="reading-meter">
              <progress
                :value="item.progress"
                max="100"
                :aria-label="item.name + ' 阅读进度'"
              ></progress>
              <span>{{ item.progress }}%</span>
              <span v-if="pdf(item) && item.page"
                >第 {{ item.page }} 页{{ item.pages ? ' / 共 ' + item.pages + ' 页' : '' }}</span
              >
              <span>{{ item.quotes.length }} 条摘录</span>
            </div>
          </div>
          <div class="ui-toolbar">
            <button class="quiet" @click="editQuote(item)">添加摘录</button>
            <button @click="setProgress(item, item.progress === 100 ? 0 : 100)">
              {{ item.progress === 100 ? '标为未读' : '标为已读' }}
            </button>
            <button v-if="webLink(item.source)" @click="clip(item)">剪藏网址</button>
          </div>
        </div>
        <details class="reading-options">
          <summary>调整进度与管理</summary>
          <div class="ui-toolbar">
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
            <button class="danger" @click="remove(item.id)">移除</button>
          </div>
        </details>
        <p v-if="!webLink(item.source) && !catalogue.has(item.source)" role="alert">
          原文已移除或当前目录未载入，摘录仍保留。
        </p>
        <p v-else-if="changed(item, item.sourceVersion)" role="alert">
          原文已有变化，继续阅读前请核对位置。
        </p>
        <form v-if="active === item.id" class="line quote-form" @submit.prevent="excerpt(item)">
          <p v-if="relocating">对照原文后校正行号或页码。更新时将使用当前原文版本。</p>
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
        <article
          v-for="{ quote: q, i } in quotes(item)"
          :key="i"
          :class="{ compactQuote: !expanded.includes(item.id) }"
        >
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
                @click="track(item)"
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
            <button class="quiet" @click="editQuote(item, i)">编辑摘录</button>
            <details class="reading-options">
              <summary :aria-label="'摘录操作 ' + (i + 1)">更多</summary>
              <button class="danger" @click="removeQuote(item, i)">删除摘录</button>
            </details>
          </div>
        </article>
        <button
          type="button"
          v-if="item.quotes.length"
          class="quote-toggle"
          :aria-expanded="expanded.includes(item.id)"
          @click="toggleQuotes(item)"
        >
          {{
            expanded.includes(item.id)
              ? '收起摘录'
              : item.quotes.length === 1
                ? '展开完整摘录'
                : '展开全部 ' + item.quotes.length + ' 条摘录'
          }}
        </button>
      </section>
    </template>
  </div>
</template>
<style scoped>
.reading-view .reading-resume {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: var(--blue-soft);
  margin: 12px 0;
}
.reading-resume > div {
  min-width: 0;
}
.reading-resume :is(small, strong) {
  display: block;
}
.reading-resume :is(button, a) {
  flex: none;
}
.reading-entry article.compactQuote :is(mark, p:not([role='alert'])) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.reading-entry .quote-toggle {
  font-size: 13px;
  color: var(--blue);
  padding: 6px 0;
  background: none;
  border: none;
}
.reading-view .ui-section-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.reading-view .ui-section-heading h3 {
  margin: 0;
}
.reading-view .ui-section-heading .hint {
  margin-left: auto;
}
@media (min-width: 1100px) {
  .reading-entry {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);
    align-items: start;
    column-gap: 24px;
  }
  .reading-entry:not(:has(article)) {
    display: block;
  }
  .reading-entry .reading-head,
  .reading-entry > .reading-options,
  .reading-entry > p {
    grid-column: 1;
  }
  .reading-entry article,
  .reading-entry .quote-toggle {
    grid-column: 2;
  }
  .reading-entry article:first-of-type {
    grid-row: 1;
    border-top: 0;
    padding-top: 0;
  }
  .reading-entry .quote-toggle {
    justify-self: start;
  }
  .reading-entry form {
    grid-column: 1/-1;
  }
}

.reading-input {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 8px;
  background: var(--surface);
  margin: var(--ui-gap) 0;
}
.reading-input :is(input, select) {
  background: var(--panel);
}
.reading-filters input[type='search'] {
  flex: 1;
  max-width: 430px;
}
.reading-filters button {
  margin-left: auto;
}
.reading-view .reading-entry {
  padding: var(--ui-pad) clamp(12px, 2vw, 22px);
}
.reading-head {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
  align-items: center;
}
.reading-title {
  min-width: 0;
  flex: 1 1 260px;
}
.reading-title > :is(.reading-open, a, strong) {
  border: 0;
  background: none;
  padding: 0;
  font-size: var(--ui-section);
  font-weight: 630;
  text-align: left;
  overflow-wrap: anywhere;
  min-height: 0;
}
.reading-title > :is(.reading-open, a):hover {
  text-decoration: underline;
  color: var(--blue);
}
.reading-meter,
.reading-options label {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 10px;
  color: var(--muted);
  font-size: 13px;
  margin-top: 5px;
}
.reading-meter progress {
  height: 10px;
  accent-color: var(--blue);
  width: min(145px, 40%);
}
.reading-view details.reading-options {
  padding: 0;
  border: 0;
  background: transparent;
  margin: 6px 0;
}
.reading-entry details.reading-options summary {
  width: fit-content;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
  padding: 4px 0;
}
.reading-options .ui-toolbar {
  gap: 24px;
}
.reading-entry article {
  border-top: 1px solid var(--border);
  padding-top: var(--ui-gap);
}
.reading-entry article .line {
  margin: 4px 0 0;
}
.reading-entry article :is(mark, p) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.reading-entry mark {
  display: block;
  background: var(--blue-soft);
  color: var(--text);
  border-inline-start: 3px solid var(--blue);
  padding: 8px 12px;
  border-radius: 0 6px 6px 0;
}
.quote-form textarea {
  flex: 1 1 40%;
  min-height: 80px;
}
@media (max-width: 850px) {
  .reading-input {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 540px) {
  .reading-input {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .reading-input :is(select, input[type='url'], input[aria-label]) {
    grid-column: 1/-1;
  }
  .reading-filters input[type='search'] {
    flex-basis: 100%;
  }
  .quote-form textarea {
    flex-basis: 100%;
  }
  .reading-options .ui-toolbar {
    gap: 8px;
  }
}
</style>
