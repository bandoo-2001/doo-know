<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { TreeEntry } from '../../../../shared/contracts';
import type { AiState } from '../../../../shared/ai-contracts';
import { canSeePictures } from '../../../../shared/ai-materials';
import {
  studyQuestions,
  type AssistantMemory,
  type MemoryList,
  type ResearchPlan,
  type StudyTopic,
  type MemoryRef,
} from '../../../../shared/assistant-study';
import { api } from '../../api';
import Icon from '../Icon.vue';

const props = defineProps<{
  entries: TreeEntry[];
  picked: string[];
  project?: string;
  question: string;
  plan?: ResearchPlan;
  model: string;
  state?: AiState;
  vision: boolean;
  selected: MemoryRef[];
  start: 'research' | 'topics' | 'memory';
  temporary: boolean;
}>();
const emit = defineEmits<{
  close: [];
  research: [value: { question: string; plan: ResearchPlan }];
  topics: [ids: string[], summarize: boolean];
  memory: [items: AssistantMemory[]];
  open: [id: string];
  model: [id: string];
}>();
const dialog = ref<HTMLDialogElement>(),
  tab = ref(props.start);
const tabs = [
  ['research', '深度研究'],
  ['topics', '学习专题'],
  ['memory', '记忆'],
] as const;
const question = ref(props.question),
  steps = ref((props.plan?.steps ?? studyQuestions).slice());
const ceiling = ref(props.plan?.ceiling?.toString() ?? '');
const validSteps = computed(() => steps.value.map((s) => s.trim()));
const valid = computed(
  () =>
    question.value.trim() &&
    validSteps.value.every(Boolean) &&
    new Set(validSteps.value).size === validSteps.value.length &&
    (String(ceiling.value) === '' || (+ceiling.value > 0 && +ceiling.value <= 100000)),
);
const options = computed(
  () =>
    props.state?.connections
      .filter((c) => c.local || c.remoteAllowed)
      .flatMap((c) =>
        c.models.map((m) => ({
          id: c.id + '/' + m.name,
          local: c.local,
          label: c.name + ' · ' + (m.label || m.name),
          price: m.inputPrice + m.outputPrice,
          vision: canSeePictures(c.provider, m),
          priced: c.local || !!(m.inputPrice && m.outputPrice),
        })),
      ) ?? [],
);
const local = computed(() => options.value.find((m) => m.id === props.model)?.local);
const recommendation = computed(
  () =>
    options.value
      .filter((m) => m.priced && (!props.vision || m.vision))
      .sort(
        (a, b) =>
          Number(b.local) - Number(a.local) ||
          Number(b.id === props.state?.preferences.roles.chat) -
            Number(a.id === props.state?.preferences.roles.chat) ||
          a.price - b.price,
      )[0],
);
const selectedIds = ref(props.picked.slice());
const topics = ref<StudyTopic[]>([]),
  query = ref('');
const notes = computed(() =>
  props.entries.filter(
    (n) => n.id && n.type === 'note' && (!n.documentType || n.documentType === 'markdown'),
  ),
);
const linked = computed(() => new Map(topics.value.map((t) => [t.id, t])));
const choices = computed(() => {
  const term = query.value.trim().toLowerCase();
  const known = new Map(notes.value.map((n) => [n.id!, n.path]));
  const ids = new Set([
    ...selectedIds.value,
    ...topics.value.map((t) => t.id),
    ...notes.value.map((n) => n.id!),
  ]);
  return [...ids]
    .filter(
      (id) =>
        known.has(id) &&
        (selectedIds.value.includes(id) || known.get(id)!.toLowerCase().includes(term)),
    )
    .slice(0, 75)
    .map((id) => ({ id, path: known.get(id)!, info: linked.value.get(id) }));
});
const error = ref(''),
  busy = ref(false),
  memory = ref<MemoryList>(),
  selected = ref(props.selected.map((i) => i.id));
const draft = ref<AssistantMemory>();
const targets = computed(() => notes.value.filter((n) => props.picked.includes(n.id!)));
const mems = computed(() => memory.value?.items ?? []);
function issue(row: AssistantMemory) {
  if (!row.enabled) return '已停用';
  if (row.expires && row.expires < (memory.value?.day || '')) return '已过期';
  if (row.kind === 'project' && row.target !== props.project) return '请从对应项目进入';
  if (row.kind === 'topic' && !props.picked.includes(row.target)) return '请先选对应专题笔记';
  if (row.kind !== 'project' && props.project) return '项目范围已锁定';
  if (row.localOnly && !local.value) return '仅限本机模型';
  return '';
}
const ready = computed(() => mems.value.filter((m) => selected.value.includes(m.id) && !issue(m)));
const visibleRows = computed(() =>
  mems.value.filter((m) =>
    props.project ? m.kind === 'project' && m.target === props.project : true,
  ),
);
async function load() {
  busy.value = true;
  error.value = '';
  try {
    const [records, list] = await Promise.all([
      api<MemoryList>('/api/ai/memories'),
      props.project ? Promise.resolve([]) : api<StudyTopic[]>('/api/ai/topics'),
    ]);
    memory.value = records;
    topics.value = list;
    selected.value = props.selected
      .filter((ref) =>
        records.items.some((item) => item.id === ref.id && item.revision === ref.revision),
      )
      .map((i) => i.id);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取失败';
  } finally {
    busy.value = false;
  }
}
function edit(row?: AssistantMemory) {
  draft.value = row
    ? { ...row }
    : {
        id: '',
        revision: 0,
        kind: props.project ? 'project' : 'personal',
        target: props.project || '',
        title: '',
        text: '',
        source: '手动添加',
        enabled: true,
        localOnly: true,
        expires: '',
      };
}
async function change(row: AssistantMemory, remove = false) {
  if (!memory.value || busy.value) return;
  if (remove && !confirm('删除记忆「' + row.title + '」？已保存回答中的内容会保留。')) return;
  const { id, revision, ...item } = row;
  busy.value = true;
  error.value = '';
  try {
    const action = remove
      ? { action: 'delete', id, revision }
      : id
        ? { action: 'update', id, revision, item }
        : { action: 'create', item };
    memory.value = await api<MemoryList>('/api/ai/memories', 'POST', {
      scope: memory.value.scope,
      ...action,
    });
    selected.value = selected.value.filter((v) => v !== id);
    draft.value = undefined;
    if (id)
      emit(
        'memory',
        ready.value.filter((v) => props.selected.some((s) => s.id === v.id)),
      );
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作未完成';
  } finally {
    busy.value = false;
  }
}
function close() {
  if (!busy.value && (!draft.value || confirm('放弃正在编辑的记忆？'))) emit('close');
}
function applyPlan() {
  if (valid.value)
    emit('research', {
      question: question.value.trim(),
      plan: {
        steps: validSteps.value,
        ...(ceiling.value ? { ceiling: Number(ceiling.value) } : {}),
      },
    });
}
onMounted(() => {
  dialog.value?.showModal();
  void load();
});
</script>
<template>
  <dialog ref="dialog" aria-label="研究与专题" @cancel.prevent="close" @keydown.esc.stop>
    <header>
      <div><Icon name="sparkles" :size="19" /><b>研究与专题</b></div>
      <button type="button" aria-label="关闭研究与专题" @click="close">
        <Icon name="close" />
      </button>
    </header>
    <nav>
      <button
        v-for="[key, label] of tabs"
        :key="key"
        :aria-pressed="tab === key"
        :disabled="!!draft || (key === 'topics' && !!project)"
        type="button"
        @click="tab = key"
      >
        {{ label }}
      </button>
    </nav>
    <main>
      <div v-if="error" class="ai-error" role="alert">
        {{ error }} <button class="ai-link" @click="load">刷新</button>
      </div>
      <div v-if="tab === 'research'" class="stack">
        <label
          >研究问题<textarea
            v-model="question"
            maxlength="4000"
            rows="2"
            placeholder="你想从这些资料中弄清什么？"
          ></textarea>
        </label>
        <div class="row">
          <b>分项核对</b><small>{{ steps.length }} 次调用 · 可随时停止</small>
        </div>
        <div v-for="(_, i) in steps" :key="i" class="step">
          <span>{{ i + 1 }}</span
          ><input
            type="text"
            :aria-label="'子问题 ' + (i + 1)"
            v-model="steps[i]"
            maxlength="300"
          />
          <button
            type="button"
            :aria-label="'移除子问题 ' + (i + 1)"
            :disabled="steps.length <= 2"
            @click="steps.splice(i, 1)"
          >
            <Icon name="close" :size="14" />
          </button>
        </div>
        <button v-if="steps.length < 4" type="button" @click="steps.push('')">＋ 添加子问题</button>
        <label
          >本轮预估费用上限（元，选填）<input
            type="number"
            v-model="ceiling"
            min="0.00001"
            max="100000"
            step="any"
            placeholder="沿用月预算"
        /></label>
        <small
          >每一步都只读本轮勾选的材料。分项完成后可另行预览并汇总，汇总另计一次。估算无法限制实际账单。</small
        >
        <div v-if="recommendation" class="suggestion">
          <div>
            <b>建议模型 · {{ recommendation.label }}</b
            ><small
              >{{ recommendation.local ? '优先本机处理' : '按问答偏好与可用单价推荐'
              }}{{ vision ? ' · 支持图像' : '' }}</small
            >
          </div>
          <button
            :disabled="props.model === recommendation.id"
            type="button"
            @click="emit('model', recommendation.id)"
          >
            {{ props.model === recommendation.id ? '已选择' : '切换模型' }}
          </button>
        </div>
        <small v-else>没有符合条件的模型。远端研究需要完整单价，图片需要视觉模型。</small>
        <footer>
          <small v-if="!valid">请填写研究问题和不同的子问题，费用上限应为正数。</small
          ><small v-else>{{ temporary ? '临时会话' : '普通会话' }} · 下一步核对发送材料</small
          ><button class="primary" type="button" :disabled="!valid" @click="applyPlan">
            使用研究计划
          </button>
        </footer>
      </div>
      <div v-else-if="tab === 'topics'" class="stack">
        <small
          >已关联会话的专题排在前面。也可选其他笔记，最多 8
          篇。只带入选中的原文，历史问题仅供定位。</small
        >
        <input
          type="search"
          v-model="query"
          placeholder="搜索笔记或专题"
          aria-label="搜索笔记或专题"
        />
        <p v-if="!choices.length">
          {{ busy ? '正在读取…' : '没有可选笔记。可以先将回答存为 Markdown 笔记。' }}
        </p>
        <div class="rows">
          <div v-for="row in choices" :key="row.id" class="entry">
            <label
              ><input
                type="checkbox"
                v-model="selectedIds"
                :value="row.id"
                :disabled="selectedIds.length >= 8 && !selectedIds.includes(row.id)"
              /><b>{{ row.path }}</b></label
            >
            <div v-if="row.info" class="past">
              <small>{{ row.info.count }} 个会话 · 最近提问：{{ row.info.latest }}</small>
              <button type="button" class="ai-link" @click="emit('open', row.info.threadId)">
                继续上次会话
              </button>
            </div>
          </div>
        </div>
        <footer>
          <button
            type="button"
            :disabled="!selectedIds.length"
            @click="emit('topics', selectedIds, false)"
          >
            选用 {{ selectedIds.length }} 篇
          </button>
          <button
            class="primary"
            type="button"
            :disabled="selectedIds.length < 2"
            @click="emit('topics', selectedIds, true)"
          >
            跨专题总结
          </button>
        </footer>
      </div>
      <div v-else-if="tab === 'memory'" class="stack">
        <form v-if="draft" @submit.prevent="change(draft)" class="stack">
          <label
            >适用范围<select
              v-model="draft.kind"
              :disabled="!!draft.id || !!project"
              @change="draft.target = draft.kind === 'topic' ? targets[0]?.id || '' : ''"
            >
              <option value="personal">当前知识库的个人偏好</option>
              <option value="topic" :disabled="!targets.length">指定专题</option>
              <option value="project" disabled>当前项目</option>
            </select></label
          >
          <label v-if="draft.kind === 'topic'"
            >专题笔记<select v-model="draft.target" required :disabled="!!draft.id">
              <option v-for="n in targets" :key="n.id" :value="n.id">{{ n.path }}</option>
            </select></label
          >
          <label
            >记忆名称<input type="text" required maxlength="80" v-model.trim="draft.title"
          /></label>
          <label
            >记忆内容<textarea
              rows="4"
              required
              maxlength="1500"
              v-model.trim="draft.text"
            ></textarea>
          </label>
          <label>来源<input type="text" maxlength="160" v-model.trim="draft.source" /></label>
          <label>有效至（选填）<input type="date" v-model="draft.expires" /></label>
          <label class="ai-check"
            ><input type="checkbox" v-model="draft.localOnly" />仅允许本机模型使用</label
          >
          <small>保存在当前实例。每次提问都可单独排除，保存后不自动发送。</small>
          <footer>
            <button type="button" :disabled="busy" @click="draft = undefined">取消编辑</button
            ><button type="submit" :disabled="busy || !draft.text || !draft.title" class="primary">
              保存记忆
            </button>
          </footer>
        </form>
        <template v-else>
          <div class="row">
            <small>本轮可勾选 4 条 · 默认只存本机</small
            ><button type="button" :disabled="busy || !memory" @click="edit()">新增记忆</button>
          </div>
          <div v-if="!visibleRows.length" class="empty">
            {{ busy ? '正在读取…' : '还没有记忆。可以记录解释偏好、专题背景或项目约定。' }}
          </div>
          <div v-else class="rows">
            <div class="entry" v-for="m in visibleRows" :key="m.id">
              <label
                ><input
                  type="checkbox"
                  :disabled="!!issue(m) || (!selected.includes(m.id) && ready.length >= 4)"
                  v-model="selected"
                  :value="m.id"
                /><b>{{ m.title }}</b></label
              >
              <small
                >{{ { personal: '个人', topic: '专题', project: '项目' }[m.kind] }} ·
                {{ m.source || '手动' }}{{ m.expires ? ' · 截至 ' + m.expires : ''
                }}{{ issue(m) ? ' · ' + issue(m) : '' }}</small
              >
              <p>{{ m.text }}</p>
              <div class="row">
                <button type="button" :disabled="busy" @click="edit(m)">编辑</button>
                <button
                  type="button"
                  :disabled="busy"
                  @click="change({ ...m, enabled: !m.enabled })"
                >
                  {{ m.enabled ? '停用' : '启用' }}
                </button>
                <button type="button" :disabled="busy" @click="change(m, true)">删除</button>
              </div>
            </div>
          </div>
          <footer>
            <small>记忆只作背景，不作为出处。</small
            ><button
              class="primary"
              :disabled="busy || !memory"
              type="button"
              @click="
                emit('memory', ready);
                emit('close');
              "
            >
              本轮使用 {{ ready.length }} 条
            </button>
          </footer>
        </template>
      </div>
    </main>
  </dialog>
</template>
<style scoped>
dialog {
  padding: 0;
  border-radius: 16px;
  width: min(610px, 96vw);
  max-height: 90dvh;
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  overflow: auto;
  font: inherit;
}
dialog[open] {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
header,
nav {
  flex: none;
}
dialog::backdrop {
  background: #10182470;
}
header,
footer,
nav,
.row,
.suggestion,
header > div,
.entry > label,
.step,
.past {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
header,
footer,
.row,
.suggestion,
.past {
  justify-content: space-between;
}
header {
  padding: 14px 18px;
  font-size: 16px;
}
nav {
  padding: 0 17px 11px;
  border-bottom: 1px solid var(--border);
}
main {
  padding: 14px 18px 18px;
  overflow-y: auto;
  min-height: 0;
  scroll-padding-bottom: 88px;
}
.stack {
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
button:not(.ai-link) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  padding: 5px 11px;
  border-radius: 8px;
  background: var(--panel);
  color: inherit;
  border: 1px solid var(--border);
  font: inherit;
  font-size: 13px;
}
button:not(.ai-link):hover,
button[aria-pressed='true']:not(.ai-link) {
  background: var(--blue-soft);
  color: var(--blue);
  border-color: var(--blue);
}
button.primary:not(.ai-link) {
  background: var(--blue);
  color: var(--on-accent, #fff);
  border-color: var(--blue);
}
button:disabled {
  opacity: 0.48;
}
.step {
  flex-wrap: nowrap;
}
.step span {
  color: var(--muted);
  font-size: 12px;
}
.step input,
.past small {
  flex: 1;
}
.rows {
  overflow: auto;
  max-height: 44dvh;
}
.entry {
  padding: 11px 5px;
  border-bottom: 1px solid var(--border);
}
.entry p {
  padding: 6px 0;
  white-space: pre-wrap;
}
.entry small,
.suggestion small {
  display: block;
  overflow-wrap: anywhere;
}
.suggestion,
.empty {
  padding: 10px;
  border-radius: 10px;
  background: var(--surface);
}
footer {
  position: sticky;
  bottom: 0;
  background: var(--panel);
  padding: 9px 0;
  border-top: 1px solid var(--border);
}
input[type='search'],
input[type='number'] {
  width: 100%;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  border-radius: 8px;
  padding: 7px;
  font: inherit;
}
@media (max-width: 540px) {
  button:not(.ai-link) {
    min-height: 40px;
  }
  main {
    padding: 12px;
  }
  header {
    padding: 10px 12px;
  }
  nav {
    padding: 0 12px 10px;
  }
}
</style>
