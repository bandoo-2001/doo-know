<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue';
import type { TreeEntry } from '../../../shared/contracts';
import type { Studio } from '../../../shared/studio';
import PageState from '../components/PageState.vue';
import { quoteMarkdown, parseQuoteTags } from './quote-library';
type Entry = Studio['reading'][number];
const props = defineProps<{
  data: Studio;
  catalogue: Map<string, TreeEntry>;
  saving?: boolean;
  webLink: (source: string) => string | undefined;
  fragment: (source: string, text: string) => string | undefined;
  classify: (item: Entry, index: number, tags: string[], project: string) => boolean;
}>();
const emit = defineEmits<{
  visit: [item: Entry, position?: number];
  relocate: [item: Entry, position: number];
  clip: [value: { title: string; markdown: string; sourceUrl: string; fromQuotes: true }];
}>();
const query = ref(''),
  origin = ref(''),
  tag = ref(''),
  project = ref(''),
  limit = ref(30);
const edit = ref<{
  entry: Entry;
  index: number;
  tags: string;
  project: string;
  original: string;
}>();
const error = ref('');
const tagField = ref<HTMLInputElement>();
let previousFocus: HTMLElement | null = null;
const selected = ref(new Set<string>());
const items = computed(() =>
  props.data.reading.flatMap((entry) => {
    const doc = props.catalogue.get(entry.source);
    const href = props.webLink(entry.source);
    const associated = props.data.projects.filter(
      (p) => p.notes.includes(entry.source) || (!!doc && p.files.includes(doc.path)),
    );
    return entry.quotes.map((quote, index) => {
      const projects =
        quote.projectId && !associated.some((p) => p.id === quote.projectId)
          ? [...associated, ...props.data.projects.filter((p) => p.id === quote.projectId)]
          : associated;
      const revision = quote.sourceVersion || entry.sourceVersion;
      const changed = !!(doc && revision && doc.updatedAt && revision !== doc.updatedAt);
      return { key: entry.id + ':' + index, entry, index, quote, doc, href, changed, projects };
    });
  }),
);
type Item = (typeof items.value)[number];
const tags = computed(() => [...new Set(items.value.flatMap((x) => x.quote.tags || []))].sort());
const matches = computed(() => {
  const term = query.value.trim().toLocaleLowerCase();
  return items.value.filter(
    (r) =>
      (!origin.value || r.entry.id === origin.value) &&
      (!tag.value || r.quote.tags?.includes(tag.value)) &&
      (!project.value || r.projects.some((p) => p.id === project.value)) &&
      (!term ||
        [
          r.entry.name,
          r.doc?.path,
          r.href,
          r.quote.text,
          r.quote.comment,
          ...(r.quote.tags || []),
        ].some((x) => x?.toLocaleLowerCase().includes(term))),
  );
});
const visible = computed(() => matches.value.slice(0, limit.value));
const chosen = computed(() => items.value.filter((row) => selected.value.has(row.key)));
const hidden = computed(
  () => chosen.value.length - visible.value.filter((x) => selected.value.has(x.key)).length,
);
const hasDraft = () =>
  !!edit.value && JSON.stringify([edit.value.tags, edit.value.project]) !== edit.value.original;
defineExpose({ hasDraft });
function closeEdit() {
  if (hasDraft() && !confirm('放弃未保存的摘录分类？')) return false;
  edit.value = undefined;
  previousFocus?.focus();
  return true;
}
function begin(item: Item, event: Event) {
  if (!closeEdit()) return;
  const tags = (item.quote.tags || []).join('，'),
    project = item.quote.projectId || '';
  edit.value = {
    entry: item.entry,
    index: item.index,
    tags,
    project,
    original: JSON.stringify([tags, project]),
  };
  error.value = '';
  previousFocus = event.currentTarget as HTMLElement;
  void nextTick(() => tagField.value?.focus());
}
function classify() {
  const value = edit.value;
  if (!value) return;
  if (!props.data.reading.includes(value.entry)) {
    error.value = '资料已变化，请重新选择摘录。';
    return;
  }
  try {
    if (props.classify(value.entry, value.index, parseQuoteTags(value.tags), value.project)) {
      edit.value = undefined;
      void nextTick(() => previousFocus?.focus());
    }
    error.value = '';
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function clear() {
  query.value = origin.value = tag.value = project.value = '';
}
function generate() {
  if (!chosen.value.length || props.saving || hasDraft()) return;
  if (hidden.value && !confirm('包含 ' + hidden.value + ' 条当前未显示的摘录，继续预览？')) return;
  const markdown = quoteMarkdown(chosen.value);
  if (new TextEncoder().encode(markdown).length > 256 * 1024) {
    error.value = '摘录合计超过 256 KiB，请减少选择后再试。';
    return;
  }
  error.value = '';
  const title = props.data.projects.find((x) => x.id === project.value)?.name || '阅读';
  emit('clip', {
    title: title + '摘录 · ' + new Date().toLocaleDateString('sv-SE'),
    sourceUrl: '',
    markdown,
    fromQuotes: true,
  });
}
watch([query, tag, project, origin], () => (limit.value = 30));
</script>
<template>
  <section class="quote-library" aria-label="跨资料摘录库">
    <div class="quote-filters">
      <input
        v-model="query"
        type="search"
        aria-label="检索全部摘录"
        placeholder="搜摘录、批注、原文或标签"
      />
      <select v-model="origin" aria-label="摘录原文">
        <option value="">全部原文</option>
        <option
          v-for="entry in data.reading.filter((x) => x.quotes.length)"
          :key="entry.id"
          :value="entry.id"
        >
          {{ catalogue.get(entry.source)?.path || entry.name }}
        </option>
      </select>
      <select v-model="tag" aria-label="摘录标签">
        <option value="">全部标签</option>
        <option v-for="t in tags" :key="t">{{ t }}</option>
      </select>
      <select v-model="project" aria-label="摘录项目">
        <option value="">全部项目</option>
        <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <button v-if="query || tag || project || origin" class="quiet" @click="clear">
        清除筛选
      </button>
    </div>
    <form v-if="edit" class="ui-panel" @submit.prevent="classify">
      <h3>整理摘录 · {{ edit.entry.name }}</h3>
      <div class="line">
        <label
          >标签<input
            ref="tagField"
            v-model="edit.tags"
            aria-label="整理标签"
            placeholder="用逗号分隔标签"
            maxlength="820"
        /></label>
        <label
          >关联项目<select v-model="edit.project" aria-label="关联摘录项目">
            <option value="">仅沿用原文关联</option>
            <option v-for="p in data.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
          </select></label
        >
        <button class="accent" :disabled="saving">保存分类</button
        ><button type="button" @click="closeEdit">取消</button>
      </div>
    </form>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="items.length" class="ui-toolbar quote-batch">
      <span role="status"
        >共 {{ matches.length }} 条，已选 {{ chosen.length }} 条<span v-if="hidden"
          >（{{ hidden }} 条未显示）</span
        ></span
      >
      <button v-if="chosen.length" class="quiet" @click="selected.clear()">清空已选</button>
      <button v-if="visible.length" @click="selected = new Set(visible.map((x) => x.key))">
        仅选当前显示
      </button>
      <button class="accent" :disabled="!chosen.length || saving || hasDraft()" @click="generate">
        生成摘录笔记
      </button>
    </div>
    <PageState
      v-if="!items.length"
      icon="book"
      title="还没有摘录"
      description="阅读笔记或 PDF 时选中文字添加批注，也可以在阅读列表手动记录。"
    />
    <p v-else-if="!matches.length">没有匹配的摘录。</p>
    <article v-for="r in visible" :key="r.key" class="ui-panel quote-entry">
      <label class="quote-title">
        <input
          type="checkbox"
          :aria-label="'选择摘录 ' + r.entry.name + ' 第' + (r.index + 1) + '条'"
          v-model="selected"
          :value="r.key"
        />
        {{ r.doc?.path || r.entry.name }}
        <small v-if="r.quote.line"
          >第 {{ r.quote.line }} {{ r.doc?.type === 'office' ? '页' : '行' }}</small
        >
      </label>
      <blockquote>{{ r.quote.text }}</blockquote>
      <p v-if="r.quote.comment">{{ r.quote.comment }}</p>
      <div class="ui-toolbar">
        <button v-for="t in r.quote.tags" :key="t" class="quote-tag" @click="tag = t">
          #{{ t }}
        </button>
        <small v-for="p in r.projects" :key="p.id">{{ p.name }}</small>
        <button class="quiet" @click="begin(r, $event)">整理标签和项目</button>
        <a
          v-if="r.href"
          :href="fragment(r.entry.source, r.quote.text) || r.href"
          target="_blank"
          rel="noopener noreferrer"
          >打开网页原文</a
        >
        <button v-else-if="r.doc" @click="emit('visit', r.entry, r.quote.line)">打开原文</button>
        <span v-else class="hint">原文暂不可用</span>
      </div>
      <p v-if="r.changed" role="status">
        原文已变化，请核对位置。
        <button v-if="!hasDraft()" @click="emit('relocate', r.entry, r.index)">重新定位</button>
      </p>
    </article>
    <button v-if="matches.length > limit" @click="limit += 30">显示更多摘录</button>
  </section>
</template>
<style scoped>
.quote-library {
  container-type: inline-size;
  min-width: 0;
}
.quote-filters {
  display: grid;
  grid-template-columns: minmax(180px, 2fr) repeat(3, minmax(95px, 1fr)) auto;
  gap: 8px;
  margin: 14px 0;
}
.quote-library .line {
  align-items: end;
}
.quote-library .line label {
  flex: 1 1 210px;
}
.quote-library .line :is(input, select) {
  display: block;
  width: 100%;
}
.quote-library .quote-batch {
  padding: 9px;
  background: var(--surface);
  border-radius: var(--ui-radius);
  margin: 12px 0;
}
.quote-batch span {
  margin-right: auto;
}
.quote-entry {
  margin: 10px 0;
  overflow-wrap: anywhere;
}
.quote-library .quote-title {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  min-height: var(--ui-control);
  font-weight: 600;
}
.quote-title input,
.quote-title small {
  flex: none;
}
.quote-library small,
.quote-library .hint {
  color: var(--muted);
  font-weight: 400;
}
.quote-library blockquote {
  white-space: pre-wrap;
  margin: 8px 0;
  padding: 4px 12px;
  border-inline-start: 3px solid var(--blue);
  max-height: 14em;
  overflow: auto;
}
.quote-entry .ui-toolbar {
  margin-top: 10px;
}
.quote-library .quote-tag {
  background: var(--blue-soft);
  color: var(--blue);
  padding: 4px 8px;
}
@container (max-width:680px) {
  .quote-filters {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .quote-filters input,
  .quote-filters > :nth-child(2) {
    grid-column: 1/-1;
    width: 100%;
  }
  .quote-batch span {
    width: 100%;
    font-size: 14px;
  }
  .quote-batch button {
    flex: 1 1 auto;
  }
}
</style>
