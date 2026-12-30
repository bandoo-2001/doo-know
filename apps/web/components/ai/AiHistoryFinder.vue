<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  aiJobs,
  type AiHistoryHit,
  type AiHistoryPage,
  type AiState,
} from '../../../../shared/ai-contracts';
import type { TreeEntry } from '../../../../shared/contracts';
import { api } from '../../api';
import { useShortcuts } from '../../object-shortcuts';
import SearchMatchText from '../SearchMatchText.vue';
import { searchHighlightPattern } from '../../search-results';

const props = defineProps<{
  entries: TreeEntry[];
  config?: AiState;
  initialPlan?: string;
  busy: boolean;
}>();
const emit = defineEmits<{ locate: [hit: AiHistoryHit]; filtering: [value: boolean] }>();
const shortcuts = useShortcuts();
const projects = computed(
  () => shortcuts?.catalog.value.filter((entry) => entry.kind === '项目') ?? [],
);
const notes = computed(() => props.entries.filter((n) => n.type === 'note' && n.id));
const topic = ref(''),
  reviewOnly = ref(false);
const schedules = computed(() => props.config?.preferences.schedules ?? []);
const q = ref(''),
  from = ref(''),
  until = ref(''),
  plan = ref(props.initialPlan || ''),
  project = ref(''),
  note = ref('');
const rows = ref<AiHistoryHit[]>([]),
  more = ref(false),
  pending = ref(false),
  error = ref(''),
  selected = ref('');
const filtering = computed(
  () =>
    !!(
      q.value.trim() ||
      from.value ||
      until.value ||
      project.value ||
      note.value ||
      plan.value ||
      topic.value ||
      reviewOnly.value
    ),
);
const pattern = computed(() => searchHighlightPattern(q.value.trim()));
let controller: AbortController | undefined;
function reset() {
  topic.value = '';
  reviewOnly.value = false;
  q.value = from.value = until.value = plan.value = project.value = note.value = '';
}
function dateBound(day: string, next = false) {
  if (!day) return;
  const value = new Date(day + 'T00:00:00');
  if (next) value.setDate(value.getDate() + 1);
  return value.toISOString();
}
function excerpt(item: AiHistoryHit) {
  const keyword = q.value.trim().toLocaleLowerCase();
  const candidate = item.answer.toLocaleLowerCase().includes(keyword) ? item.answer : item.question;
  const index = keyword ? candidate.toLocaleLowerCase().indexOf(keyword) : -1;
  return (
    (index > 36 ? '…' : '') + candidate.slice(Math.max(0, index - 36), Math.max(index, 0) + 100)
  );
}
async function search(append = false) {
  controller?.abort();
  if (!filtering.value) return;
  if (from.value && until.value && from.value > until.value) {
    pending.value = false;
    error.value = '结束日期不能早于开始日期';
    return;
  }
  error.value = '';
  pending.value = true;
  const current = (controller = new AbortController());
  try {
    const data = await api<AiHistoryPage>(
      '/api/ai/history/search',
      'POST',
      {
        q: q.value.trim(),
        from: dateBound(from.value),
        until: dateBound(until.value, true),
        project: project.value || undefined,
        note: note.value || undefined,
        plan: plan.value || undefined,
        topic: topic.value || undefined,
        pending: reviewOnly.value || undefined,
        offset: append ? rows.value.length : 0,
      },
      { signal: current.signal },
    );
    if (current.signal.aborted) return;
    rows.value = append ? [...rows.value, ...data.items] : data.items;
    more.value = data.more;
  } catch (e) {
    if (!current.signal.aborted) error.value = e instanceof Error ? e.message : '暂时无法检索会话';
  } finally {
    if (!current.signal.aborted) pending.value = false;
  }
}
watch(
  [q, from, until, project, note, plan, topic, reviewOnly],
  (_, __, cleanup) => {
    controller?.abort();
    rows.value = [];
    selected.value = '';
    more.value = false;
    error.value = '';
    emit('filtering', filtering.value);
    pending.value = filtering.value;
    if (!filtering.value) return;
    const timer = setTimeout(() => void search(), 220);
    cleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);
onMounted(() => {
  if (shortcuts && !shortcuts.catalog.value.length && !shortcuts.loading.value)
    void shortcuts.refresh();
});
onBeforeUnmount(() => controller?.abort());
defineExpose({ refresh: () => search() });
</script>
<template>
  <section class="history-finder" aria-label="查找本机会话">
    <div class="finder-head">
      <input
        type="search"
        aria-label="检索会话标题和正文"
        v-model="q"
        maxlength="256"
        placeholder="搜索标题、问题和回答"
      />
      <button v-if="filtering" class="ai-link" @click="reset">清除筛选</button>
    </div>
    <details :open="!!initialPlan">
      <summary>项目、日期、引用笔记、定时计划与待核对</summary>
      <div class="finder-fields">
        <label
          >学习专题<select aria-label="筛选学习专题" v-model="topic">
            <option value="">全部专题</option>
            <option v-for="n in notes" :key="n.id" :value="n.id">{{ n.path }}</option>
          </select></label
        >
        <label class="ai-check"><input type="checkbox" v-model="reviewOnly" />只看待核对</label>
        <label
          >项目<select aria-label="会话项目" v-model="project">
            <option value="">全部项目</option>
            <option v-for="entry in projects" :key="entry.id" :value="entry.destination.project">
              {{ entry.title }}
            </option>
          </select></label
        >
        <label
          >引用笔记<select aria-label="会话引用笔记" v-model="note">
            <option value="">全部笔记</option>
            <option v-for="n in notes" :key="n.id" :value="n.id">{{ n.path }}</option>
          </select></label
        >
        <label>开始日期<input type="date" aria-label="会话开始日期" v-model="from" /></label>
        <label>结束日期<input type="date" aria-label="会话结束日期" v-model="until" /></label>
        <label class="finder-plan"
          >定时计划<select v-model="plan" aria-label="会话定时计划">
            <option value="">全部来源</option>
            <option v-for="s in schedules" :key="s.id" :value="s.id">
              {{ aiJobs[s.job] }} · {{ s.folder || '整个知识库' }} · {{ s.time }} ·
              {{ s.id.slice(0, 6) }}
            </option>
          </select></label
        >
      </div>
    </details>
    <template v-if="filtering">
      <p v-if="error" role="alert">
        {{ error }} <button class="ai-link" @click="search()">重试</button>
      </p>
      <small role="status" v-else
        >{{
          pending
            ? '正在查找…'
            : rows.length
              ? '已显示 ' + rows.length + ' 条回答'
              : '没有匹配的回答'
        }}
        · 仅检索本机保存的会话</small
      >
      <article class="finder-hit" v-for="item in rows" :key="item.threadId + ':' + item.seq">
        <strong><SearchMatchText :text="item.title" :pattern="pattern" /></strong>
        <small>{{ new Date(item.created).toLocaleString('zh-CN') }} · 第 {{ item.seq }} 轮</small>
        <p><SearchMatchText :text="excerpt(item)" :pattern="pattern" /></p>
        <div class="ai-line">
          <button
            class="ai-link"
            :aria-expanded="selected === item.turnId"
            @click="selected = selected === item.turnId ? '' : item.turnId"
          >
            {{ selected === item.turnId ? '收起预览' : '预览回答' }}
          </button>
          <button class="ai-link" :disabled="busy || pending" @click="emit('locate', item)">
            定位回答
          </button>
        </div>
        <div v-if="selected === item.turnId" class="finder-answer">
          <strong>{{ item.question }}</strong>
          <p>{{ item.answer }}</p>
        </div>
      </article>
      <button v-if="more && !error" :disabled="pending" class="ai-link" @click="search(true)">
        更多回答
      </button>
    </template>
  </section>
</template>
<style scoped>
.history-finder {
  margin: 10px 0;
  overflow-wrap: anywhere;
  min-width: 0;
  container-type: inline-size;
}
.finder-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.finder-head input {
  flex: auto;
}
.finder-head button {
  flex: none;
}
.history-finder :is(input, select) {
  min-width: 0;
  width: 100%;
  min-height: 38px;
  border-radius: 8px;
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  padding: 6px 9px;
  font: inherit;
}
.history-finder summary {
  cursor: pointer;
  color: var(--muted);
  padding-block: 10px;
  font-size: 13px;
}
.finder-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}
.finder-fields label {
  min-width: 0;
  display: grid;
  gap: 4px;
  font-size: 13px;
}
.finder-plan {
  grid-column: 1/-1;
}
.finder-hit {
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}
.finder-hit p {
  margin: 5px 0;
}
.finder-answer {
  white-space: pre-wrap;
  background: var(--surface);
  padding: 10px;
  border-radius: 10px;
}
@container (max-width:340px) {
  .finder-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 700px), (pointer: coarse) {
  .history-finder :is(input, select) {
    font-size: 16px;
    min-height: 44px;
  }
  .history-finder .ai-link {
    min-height: 42px;
  }
}
</style>
