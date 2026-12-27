<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { Button as AButton, Popconfirm as APopconfirm } from 'ant-design-vue';
import {
  aiJobs,
  aiRole,
  modelOptions,
  type AiJob,
  type AiThread,
  type AiHistoryHit,
  type AiInput,
  type AiPreview,
  type AiScope,
  type AiTurn,
  type AiState,
  type AiScheduleRun,
  type AiCitation,
  type AiOrganization,
  type AiLaunch,
} from '../../../../shared/ai-contracts';
import type { TreeEntry } from '../../../../shared/contracts';
import AiSources from './AiSources.vue';
import AiHistoryFinder from './AiHistoryFinder.vue';
import { api } from '../../api';
import { aiPrompts, answerStream, type CapturedText } from '../../ai';
import {
  createAssistantSession,
  shareAssistantSession,
  readAssistantSession,
} from './assistant-session';
import Icon from '../Icon.vue';
import AiBatch from './AiBatch.vue';
import AiAnswer from './AiAnswer.vue';
import DirectoryTreeSelect from '../DirectoryTreeSelect.vue';
import './ai.css';

const props = defineProps<{
  draftScope?: import('../../drafts').DraftScope;
  visible: boolean;
  workspace?: boolean;
  entries: TreeEntry[];
  launch?: AiLaunch;
  noteId?: string;
  folder: string;
  folders: { label: string; value: string }[];
  dirty: boolean;
  capture: () => Promise<CapturedText | undefined>;
}>();
const emit = defineEmits<{
  close: [];
  expand: [launch: AiLaunch];
  settings: [];
  cite: [source: AiCitation];
  refresh: [];
  organize: [source: AiCitation, proposal: AiOrganization];
  move: [source: AiCitation, folder: string];
}>();
type LibraryView = 'history' | 'archives' | 'scheduled';
const config = ref<AiState>(),
  view = ref<'messages' | LibraryView>('messages'),
  pending = ref(false),
  error = ref(''),
  notice = ref('');
const handoff = props.workspace ? readAssistantSession(props.launch) : undefined;
const session = handoff?.session ?? createAssistantSession(baseScope(), props.folder);
const {
  scope,
  dir,
  model,
  job,
  question,
  project,
  meeting,
  includeTasks,
  includeMemory,
  includeHistory,
  temporary,
  conversation,
  turns,
  before,
  gap,
  preview,
  chosen,
  captures,
  captured,
  picked,
  last,
  compare,
} = session;
const threads = ref<AiThread[]>([]),
  more = ref(false);
const waiting = ref(false),
  streaming = ref(''),
  sentQuestion = ref('');
const wide = ref(false);
const picker = ref<InstanceType<typeof AiSources>>();
const answers = ref<InstanceType<typeof AiAnswer>[]>([]);
let handled = handoff ? props.launch : undefined;
const body = ref<HTMLElement>(),
  inputBox = ref<HTMLTextAreaElement>();
const available = computed(() =>
  modelOptions(config.value?.connections ?? []).filter((m) => m.enabled),
);
const busy = computed(() => pending.value || waiting.value);
const scheduledRuns = ref<AiScheduleRun[]>([]);
const retried = computed(()=>new Set(scheduledRuns.value.map(item=>item.retryOf).filter(Boolean)));
function planFor(id:string){
  return config.value?.preferences.schedules.find(s=>s.id===id);
}
function runLabel(item:AiScheduleRun) {
  const job=item.job??planFor(item.id)?.job;
  return job?aiJobs[job]:'已移除的计划';
}
async function loadScheduled(append=false) {
  if(!append)config.value=await api<AiState>('/api/ai/settings');
  const results = append ? await api<AiScheduleRun[]>('/api/ai/schedule-results?offset='+scheduledRuns.value.length) : config.value!.runs;
  const prior = append ? scheduledRuns.value : [];
  const seen = new Set(prior.map(item => item.runId || item.id + ':' + item.day));
  scheduledRuns.value = [...prior, ...results.slice(0,30).filter(item=>!seen.has(item.runId||item.id+':'+item.day))];
  more.value=results.length>30;
}
function retryScheduled(item:AiScheduleRun) {
  const plan = planFor(item.id);
  if (!plan || !item.runId || busy.value) return;
  if (!confirm('将按当前计划重新生成一次「'+aiJobs[plan.job]+'」 · '+(plan.folder||'整个知识库')+(plan.includeTasks?' · 含 To Doo':'')+'，不会改变定时安排。确认继续？')) return;
  void run(async()=>{
    try {
      await api('/api/ai/schedules/'+item.id+'/run','POST',{version:config.value!.version,retryOf:item.runId},{timeoutMs:150000});
    } finally {
      await loadScheduled();
      if(body.value)body.value.scrollTop=0;
    }
  });
}
const canPick = computed(
  () => !!available.value.length && !project.value && !preview.value && !compare.value,
);
const reviewTurns = computed(() =>
  turns.value.filter((turn) => turn.proposals?.length || turn.tasks.length),
);
const composing = computed(() => ['expand', 'polish', 'translate', 'explain'].includes(job.value));
const ready = computed(
  () =>
    preview.value?.job === 'chat' ||
    preview.value?.sources.some(
      (s) =>
        chosen.value.includes(s.index) &&
        (preview.value?.sources.some((v) => v.kind === 'selection')
          ? s.kind === 'selection'
          : ['note', 'office', 'project', 'tasks'].includes(s.kind)),
    ),
);
const nextModel = computed(() => available.value.find((v) => v.value === model.value));
const selectedTokens = computed(
  () =>
    preview.value?.sources
      .filter((v) => chosen.value.includes(v.index))
      .reduce((n, v) => n + v.text.length, 0) ?? 0,
);
let abort: AbortController | undefined;
let generation = 0;
function baseScope(): AiScope {
  return props.noteId ? 'note' : props.folder ? 'folder' : 'library';
}
function showError(e: unknown) {
  error.value = e instanceof Error ? e.message : '请求未完成';
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  pending.value = true;
  error.value = '';
  notice.value = '';
  try {
    await fn();
  } catch (e) {
    showError(e);
  } finally {
    pending.value = false;
  }
}
async function scroll(force = true) {
  const box = body.value;
  if (!box || (!force && box.scrollHeight - box.scrollTop - box.clientHeight > 90)) return;
  await nextTick();
  box.scrollTop = box.scrollHeight;
}
function defaultModel() {
  const roles = config.value?.preferences.roles;
  const preferred = roles?.[aiRole(job.value)] || roles?.chat || available.value[0]?.value;
  model.value = available.value.find((m) => m.value === preferred)?.value || '';
}
async function initialize() {
  await run(async () => {
    config.value = await api('/api/ai/settings');
    if (
      (!handoff && !conversation.value && !preview.value && !question.value.trim()) ||
      !available.value.some((v) => v.value === model.value)
    )
      defaultModel();
    if (
      !handoff &&
      !project.value &&
      !preview.value &&
      !conversation.value &&
      !question.value &&
      (scope.value === 'note' || scope.value === 'selection') &&
      props.noteId
    ) {
      captured.value = await props.capture();
      if (captured.value) scope.value = 'selection';
    }
    await nextTick();
    if (!props.workspace) inputBox.value?.focus({ preventScroll: true });
    else if (handoff && !preview.value) await scroll();
  });
  if (!error.value && props.visible && props.launch && props.launch !== handled)
    await acceptLaunch(props.launch);
}
async function acceptLaunch(request: AiLaunch) {
  if (busy.value || request === handled) return;
  handled = request;
  if (request.threadId) {
    await run(() => openThread(request.threadId!));
    return;
  }
  if (request.history) {
    list('history');
    return;
  }
  newChat();
  choose(request.job);
  if (request.question) question.value = request.question;
  if (request.noteIds.length) {
    picked.value = request.noteIds.slice();
    scope.value = 'picked';
  }
  if (request.project) {
    project.value = { ...request.project };
    includeMemory.value = false;
    includeTasks.value = !!request.includeTasks;
    includeHistory.value = true;
    scope.value = picked.value.length ? 'picked' : 'none';
  }
  meeting.value = !!request.meeting;
  if (question.value && model.value) await check();
}
watch(
  [() => props.launch, () => props.visible, busy],
  ([value, visible, working]) => {
    if (value && visible && !working && config.value && value !== handled) void acceptLaunch(value);
  },
  { flush: 'post' },
);
async function mention(e: KeyboardEvent) {
  const pos = inputBox.value?.selectionStart || 0;
  if (
    !!project.value ||
    e.key !== '@' ||
    e.isComposing ||
    composing.value ||
    job.value === 'chat' ||
    (pos && !/\s/.test(question.value[pos - 1]))
  )
    return;
  e.preventDefault();
  scope.value = 'picked';
  await nextTick();
  picker.value?.show();
}
onMounted(initialize);
onBeforeUnmount(() => {
  generation++;
  abort?.abort();
});
watch(
  () => props.visible,
  (v) => {
    if (v) {
      if (!busy.value) initialize();
    } else if (waiting.value) abort?.abort();
  },
);
let contextNote = props.noteId,
  contextFolder = props.folder;
watch([() => props.noteId, () => props.folder, () => props.visible], ([note, folder, visible]) => {
  if (!visible || waiting.value || (contextNote === note && contextFolder === folder)) return;
  contextNote = note;
  contextFolder = folder;
  generation++;
  if (!project.value && !compare.value && scope.value !== 'picked') {
    preview.value = undefined;
    captured.value = undefined;
    if (composing.value && !props.noteId) choose('ask');
    scope.value = job.value === 'chat' ? 'none' : composing.value ? 'selection' : baseScope();
    dir.value = props.folder;
  }
});
function choose(k: AiJob) {
  if (project.value && !['ask', 'tasks', 'organize', 'review'].includes(k)) return;
  meeting.value = false;
  compare.value = '';
  job.value = k;
  question.value = aiPrompts[k];
  defaultModel();
  scope.value =
    k === 'chat'
      ? 'none'
      : composing.value
        ? 'selection'
        : ['weekly', 'plan', 'review'].includes(k)
          ? props.folder
            ? 'folder'
            : 'library'
          : baseScope();
  includeTasks.value = k === 'plan' || k === 'weekly';
  if (k === 'plan' || k === 'weekly') scope.value = 'library';
  if (picked.value.length && !composing.value && k !== 'chat') scope.value = 'picked';
  if (project.value) scope.value = picked.value.length ? 'picked' : 'none';
  dir.value = props.folder;
  void nextTick(() => inputBox.value?.focus({ preventScroll: true }));
}
function beginCompare() {
  if (!turns.value.length) return;
  compare.value = last.value;
  const other = available.value.find((v) => v.value !== model.value);
  if (other) model.value = other.value;
  void scroll();
}
async function check() {
  await run(async () => {
    const current = generation;
    const comparing = !!compare.value;
    const target = turns.value.at(-1);
    captured.value =
      comparing && target
        ? captures.value[target.id]
        : scope.value === 'selection'
          ? await props.capture()
          : undefined;
    if (!comparing && scope.value === 'selection' && !captured.value)
      throw Error('请在编辑器选中文字后再预览。');
    if ((captured.value?.text.length ?? 0) > 20000) throw Error('选段过长，请缩小到 2 万字以内。');
    if (current !== generation) return;
    if (!comparing && scope.value === 'picked' && !picked.value.length)
      throw Error('请指定一至八份笔记或办公文档');
    const data: AiInput = {
      project: project.value,
      meeting: (meeting.value && job.value === 'tasks') || undefined,
      job: comparing && target ? target.job : job.value,
      question: comparing && target ? target.question : question.value.trim(),
      scope: scope.value,
      model: model.value,
      folder: scope.value === 'folder' ? dir.value : undefined,
      noteId: ['note', 'selection'].includes(scope.value) ? props.noteId : undefined,
      noteIds: scope.value === 'picked' && picked.value.length ? picked.value : undefined,
      selection: captured.value?.text,
      line: captured.value?.line,
      includeTasks: includeTasks.value,
      includeHistory: includeHistory.value,
      includeMemory: includeMemory.value,
      temporary: temporary.value,
      conversation: conversation.value,
      compare: compare.value || undefined,
    };
    const result = await api<AiPreview>('/api/ai/preview', 'POST', data, { timeoutMs: 35000 });
    if (current !== generation) return;
    preview.value = result;
    chosen.value = result.sources.map((s) => s.index);
    if (body.value) body.value.scrollTop = 0;
  });
}
async function send() {
  if (!preview.value || busy.value || !ready.value) return;
  const target = preview.value;
  preview.value = undefined;
  waiting.value = true;
  streaming.value = '';
  error.value = '';
  sentQuestion.value = target.question;
  abort = new AbortController();
  const signal = abort.signal;
  await scroll();
  try {
    const result = await answerStream(target.id, chosen.value, signal, (delta) => {
      streaming.value += delta;
      void scroll(false);
    });
    if (captured.value) captures.value = { [result.turn.id]: captured.value };
    else captures.value = {};
    last.value = target.id;
    conversation.value = result.conversation;
    turns.value.push(result.turn);
    if (!compare.value) question.value = '';
  } catch (e) {
    if (signal.aborted) notice.value = '已停止生成。';
    else showError(e);
  } finally {
    waiting.value = false;
    streaming.value = '';
    sentQuestion.value = '';
    compare.value = '';
    abort = undefined;
    await scroll();
  }
}
const searchReturn = ref<{ scroll: number; seq: number; turnId: string }>();
function newChat() {
  searchReturn.value = undefined;
  gap.value = undefined;
  if (temporary.value && conversation.value)
    void api('/api/ai/conversations/' + conversation.value + '?temporary=1', 'DELETE').catch(
      () => {},
    );
  generation++;
  project.value = undefined;
  includeMemory.value = false;
  includeHistory.value = true;
  meeting.value = false;
  preview.value = undefined;
  conversation.value = undefined;
  turns.value = [];
  last.value = '';
  before.value = undefined;
  captures.value = {};
  picked.value = [];
  captured.value = undefined;
  notice.value = '';
  error.value = '';
  view.value = 'messages';
  choose('ask');
}
const finder = ref<InstanceType<typeof AiHistoryFinder>>();
const historyActive = ref(false),
  initialPlan = ref('');
async function returnToSearch() {
  const prior = searchReturn.value;
  if (!prior || busy.value) return;
  view.value = 'history';
  await nextTick();
  if (body.value) body.value.scrollTop = prior.scroll;
}
function list(target: LibraryView, append = false, schedule = '') {
  if (
    view.value === 'messages' &&
    target === 'history' &&
    !append &&
    !schedule &&
    searchReturn.value
  ) {
    void returnToSearch();
    return;
  }
  if (view.value === 'history' && target === 'history' && historyActive.value && !append) {
    void finder.value?.refresh();
    return;
  }
  void run(async () => {
    if (target === 'scheduled') await loadScheduled(append);
    else {
      const offset = append ? threads.value.length : 0;
      const result = await api<AiThread[]>(
        '/api/ai/' + (target === 'archives' ? 'archives' : 'conversations') + '?offset=' + offset,
      );
      threads.value = [...(append ? threads.value : []), ...result.slice(0, 30)];
      more.value = result.length > 30;
    }
    searchReturn.value = undefined;
    if (target === 'history' && !append) {
      historyActive.value = false;
      initialPlan.value = schedule;
    }
    view.value = target;
    if (!append && body.value) body.value.scrollTop = 0;
  });
}
type TurnPage = { turns: AiTurn[]; before?: number };
const getPage = (id: string, until?: number) =>
  api<TurnPage>(
    '/api/ai/conversations/' + encodeURIComponent(id) + (until ? '?before=' + until : ''),
  );
async function revealHit() {
  await nextTick();
  const host = body.value,
    el = host?.querySelector<HTMLElement>('[data-history-hit]');
  if (host && el)
    host.scrollTop += el.getBoundingClientRect().top - host.getBoundingClientRect().top - 12;
}
function locateHit(hit: AiHistoryHit) {
  if (busy.value || (hasUnsavedChanges() && !confirm('放弃当前未提交的内容并定位历史回答？')))
    return;
  void run(() => openThread(hit.threadId, false, hit));
}
async function loadGap() {
  const missing = gap.value,
    thread = conversation.value;
  if (!missing || !thread) return;
  const page = await getPage(thread, missing.before);
  const start = page.before ?? 1;
  const at = turns.value.findIndex((turn) => turn.id === missing.boundaryId);
  if (
    at < 0 ||
    gap.value !== missing ||
    conversation.value !== thread ||
    start + page.turns.length !== missing.before
  )
    throw Error('会话内容已变化，请重新打开。');
  const incoming = page.turns.slice(Math.max(0, missing.start - start));
  if (!incoming.length) throw Error('没有更多可用内容，请重新打开会话。');
  turns.value.splice(at, 0, ...incoming);
  gap.value =
    start > missing.start ? { ...missing, before: start, boundaryId: incoming[0].id } : undefined;
}
async function openThread(id: string, older = false, hit?: AiHistoryHit) {
  const ticket = generation;
  const result = await getPage(id, older ? before.value : undefined);
  if (ticket !== generation) return;
  if (older) {
    const height = body.value?.scrollHeight ?? 0;
    before.value = result.before;
    turns.value = [...result.turns, ...turns.value];
    await nextTick();
    if (body.value) body.value.scrollTop += body.value.scrollHeight - height;
    return;
  }
  const latestStart = result.before ?? 1;
  let previous = result.before;
  let context: AiTurn[] = [];
  let missing: typeof gap.value;
  if (hit) {
    // IDs and sequence must both agree. A missing turn never falls back to another answer.
    const page = hit.seq < latestStart ? await getPage(id, hit.seq + 11) : result;
    if (ticket !== generation) return;
    const start = page.before ?? 1;
    if (page.turns[hit.seq - start]?.id !== hit.turnId)
      throw Error('这条回答已变化，请刷新检索结果。');
    if (hit.seq < latestStart) {
      previous = page.before;
      context = page.turns.slice(0, latestStart - start);
      if (start + context.length < latestStart && result.turns.length)
        missing = {
          start: start + context.length,
          before: latestStart,
          boundaryId: result.turns[0].id,
        };
    }
  }
  const returnTop = body.value?.scrollTop ?? 0;
  newChat();
  if (hit) searchReturn.value = { scroll: returnTop, seq: hit.seq, turnId: hit.turnId };
  before.value = previous;
  gap.value = missing;
  temporary.value = false;
  conversation.value = id;
  turns.value = [...context, ...result.turns];
  const tail = result.turns.at(-1);
  if (tail?.project) {
    project.value = { ...tail.project };
    picked.value = [
      ...new Set(
        tail.sources.map((s) => s.noteId || s.officeId).filter((id): id is string => !!id),
      ),
    ];
    scope.value = picked.value.length ? 'picked' : 'none';
    includeTasks.value = tail.sources.some(
      (s) => s.kind === 'project' && !s.title.startsWith('项目日志'),
    );
    includeMemory.value = false;
    includeHistory.value = false;
  }
  if (hit) await revealHit();
  else await scroll();
}
function remove(id: string) {
  void run(async () => {
    await api('/api/ai/conversations/' + id, 'DELETE');
    threads.value = threads.value.filter((t) => t.id !== id);
    if (conversation.value === id) newChat();
  });
}
function archive(id: string) {
  void run(async () => {
    await api('/api/ai/conversations/' + id + '/archive', 'POST', {});
    notice.value = '已保存会话快照。后续回答需再次归档，Git 提交和推送仍由你控制。';
  });
}
function restore(id: string) {
  if (!confirmSwitch()) return;
  void run(async () => {
    const result = await api('/api/ai/archives/' + id + '/restore', 'POST', {});
    await openThread(result.id);
    notice.value = '已导入为独立会话，归档中的旧回答不会自动外发。';
  });
}
function answerHasDraft() {
  return answers.value.some((answer) => answer.hasUnsavedChanges());
}
function hasUnsavedChanges() {
  return !!(
    waiting.value ||
    preview.value ||
    compare.value ||
    (temporary.value && turns.value.length) ||
    (question.value.trim() && question.value !== aiPrompts[job.value]) ||
    answerHasDraft()
  );
}
function confirmSwitch() {
  return (
    !props.workspace ||
    !hasUnsavedChanges() ||
    confirm('放弃当前未发送的内容和临时会话，切换对话？')
  );
}
async function requestLeave() {
  // A sidebar handoff keeps the composer in memory. Individual answer forms are local to each view.
  if (handoff && !waiting.value && !answerHasDraft()) return true;
  return (
    !hasUnsavedChanges() ||
    confirm(
      waiting.value
        ? '正在生成回答，停止生成并离开知识助手？'
        : '离开后将丢弃未发送的内容和临时会话，确认离开？',
    )
  );
}
function startConversation() {
  if (!busy.value && confirmSwitch()) newChat();
}
function selectThread(id: string) {
  if (conversation.value === id) {
    showMessages();
    return;
  }
  if (confirmSwitch()) void run(() => openThread(id));
}
function showMessages() {
  view.value = 'messages';
  if (preview.value && body.value) body.value.scrollTop = 0;
  else void scroll();
}
async function pickResearch() {
  if (!canPick.value || busy.value) return;
  view.value = 'messages';
  if (composing.value || job.value === 'chat') {
    const text = question.value !== aiPrompts[job.value] ? question.value : '';
    choose('ask');
    question.value = text;
  }
  scope.value = 'picked';
  await nextTick();
  picker.value?.show();
}
async function review() {
  view.value = 'messages';
  await nextTick();
  if (preview.value && body.value) body.value.scrollTop = 0;
  else {
    const items = body.value?.querySelectorAll<HTMLElement>('[data-review]');
    items?.[items.length - 1]?.scrollIntoView({ block: 'start' });
  }
}
async function expand() {
  if (busy.value) return;
  await run(async () => {
    const selection =
      !project.value && props.noteId ? (captured.value ?? (await props.capture())) : undefined;
    wide.value = false;
    view.value = 'messages';
    emit(
      'expand',
      shareAssistantSession({
        session,
        selection,
        noteId: props.noteId,
        dirty: props.dirty,
        folder: props.folder,
      }),
    );
  });
}
defineExpose({
  hasUnsavedChanges,
  requestLeave,
  view,
  busy,
  list,
  showMessages,
  startConversation,
  canPick,
  pickResearch,
  picked,
  project,
  preview,
  reviewTurns,
  review,
});
</script>
<template>
  <aside
    class="knowledge-ai"
    :class="{ 'ai-expanded': wide, 'ai-workspace-panel': workspace }"
    aria-label="AI 知识助手"
    @keydown.esc.stop="!busy && emit('close')"
  >
    <header v-if="!workspace" class="ai-bar">
      <h2><Icon name="sparkles" :size="20" />知识助手</h2>
      <button
        class="icon-button ai-widen"
        type="button"
        :title="wide ? '恢复侧栏' : '宽屏阅读'"
        :aria-label="wide ? '恢复侧栏' : '宽屏阅读'"
        @click="wide = !wide"
      >
        <Icon :name="wide ? 'sidebar' : 'expand'" />
      </button>
      <button
        class="icon-button"
        aria-label="全屏知识助手"
        title="全屏知识助手"
        :disabled="busy"
        @click="expand"
      >
        <Icon name="monitor" />
      </button>
      <button
        class="icon-button"
        aria-label="新对话"
        title="新对话"
        :disabled="busy"
        @click="startConversation"
      >
        <Icon name="plus" />
      </button>
      <button
        class="icon-button"
        aria-label="会话历史"
        title="会话历史"
        :disabled="busy"
        @click="list('history')"
      >
        <Icon name="clock" />
      </button>
      <button
        class="icon-button"
        title="AI 设置"
        aria-label="打开 AI 设置"
        :disabled="busy"
        @click="emit('settings')"
      >
        <Icon name="settings" />
      </button>
      <button class="icon-button" aria-label="收起知识助手" @click="emit('close')">
        <Icon name="close" />
      </button>
    </header>
    <div class="ai-search-return ai-line" v-if="view==='messages' && searchReturn && !preview">
      <button class="ai-link" :disabled="busy" @click="returnToSearch">返回检索结果</button>
      <button class="ai-link" @click="revealHit">第 {{searchReturn.seq}} 轮 · 回到命中</button>
    </div>
    <div ref="body" class="ai-scroll">
      <div v-if="view!=='messages' || searchReturn" v-show="view!=='messages'">
        <div v-if="view !== 'messages'" class="ai-line">
          <strong>{{
            { history: '会话历史', archives: '库内归档', scheduled: '定时任务结果' }[view]
          }}</strong>
          <button
            v-if="!workspace"
            class="ai-link"
            :disabled="busy"
            @click="list(view !== 'archives' ? 'archives' : 'history')"
          >
            {{ view === 'history' ? '库内归档' : '本机会话' }}
          </button>
          <button v-else class="ai-link" :disabled="busy" @click="list(view)">刷新</button>
          <button class="ai-link" @click="showMessages">返回对话</button>
        </div>
        <p class="ai-tip" v-if="view === 'archives'">
          库内快照可随知识库迁移。只导入你信任的会话，导入不会改变已有记录。
        </p>
        <template v-if="view === 'scheduled' && config">
          <div class="ai-box">
            <div class="ai-line">
              <strong>运行计划</strong>
              <button class="ai-link" @click="emit('settings')">打开 AI 设置</button>
            </div>
            <small
              >按服务器时区 {{ config.timeZone }} 运行。请在 AI
              设置的「定时任务」中管理计划。</small
            >
            <p v-if="!config.preferences.schedules.length" class="ai-meta">暂未添加定时任务</p>
            <div v-for="s in config.preferences.schedules" :key="s.id" class="ai-schedule">
              <div class="ai-line">
                <strong>{{ aiJobs[s.job] }}</strong>
                <span
                  >{{ s.weekday === -1 ? '每天' : '每周' + '日一二三四五六'[s.weekday] }}
                  {{ s.time }} · {{ s.enabled ? '已启用' : '已停用' }}</span
                >
              </div>
              <small
                >{{ s.folder || '整个知识库' }}{{ s.includeTasks ? ' · 含 To Doo' : '' }}</small
              >
              <button type="button" class="ai-link" :disabled="busy" @click="list('history', false, s.id)">检索此计划的回答</button>
              <small
                v-for="run in config.runs.filter((r) => r.id === s.id).slice(0, 1)"
                :key="run.day"
              >
                {{ run.day }} · {{ run.status }}
              </small>
            </div>
          </div>
          <h3 class="ai-schedule-hint">执行记录</h3>
          <p v-if="!scheduledRuns.length" class="ai-meta">暂无执行记录</p>
          <article v-for="item in scheduledRuns" :key="item.runId||item.id+item.day" class="ai-result">
            <div class="ai-line">
              <strong>{{runLabel(item)}}</strong>
              <small>{{item.day}} · {{item.mode==='retry'?'重试':item.mode==='manual'?'手动运行':item.mode==='scheduled'?'定时运行':'历史记录'}}</small>
            </div>
            <small v-if="item.startedAt">{{new Date(item.startedAt).toLocaleString('zh-CN')}}（本机时间） · {{item.folder||'整个知识库'}} · 计划 {{item.time}} · {{item.id.slice(0,8)}}</small>
            <div class="ai-line">
              <span :class="{'ai-result-failed':item.state==='failed'}">{{item.status}}</span>
              <button type="button" v-if="item.threadId" class="ai-link" :disabled="busy" @click="selectThread(item.threadId)">打开结果</button>
              <small v-else-if="item.state==='success'">原会话已删除</small>
              <small v-else-if="!item.runId">旧记录未关联会话，可在会话历史中核对</small>
              <template v-else-if="item.state==='failed'">
                <small v-if="retried.has(item.runId)">已重试</small>
                <button type="button" v-else-if="planFor(item.id)" class="ai-link" :disabled="busy" @click="retryScheduled(item)">重新执行</button>
                <small v-else>计划已移除</small>
              </template>
            </div>
          </article>
        </template>
        <template v-else>
        <AiHistoryFinder
          v-if="view === 'history' || (view==='messages' && !!searchReturn)"
          ref="finder"
          :entries="entries"
          :config="config"
          :initial-plan="initialPlan"
          :busy="busy"
          @filtering="historyActive = $event"
          @locate="locateHit"
        />
        <template v-if="view==='archives' || (view === 'history' && !historyActive)">
        <p v-if="!threads.length" class="ai-meta">
          {{ more ? '已加载的会话中暂无匹配结果' : '暂无记录' }}
        </p>
        <div v-for="t in threads" :key="t.id" class="ai-thread">
          <strong>{{ t.title }}</strong>
          <div class="ai-line">
            <small>{{ t.updated.slice(0, 10) }} · {{ t.count }} 轮</small>
            <template v-if="view !== 'archives'">
              <button class="ai-link" :disabled="busy" @click="selectThread(t.id)">打开</button>
              <APopconfirm
                title="会话正文和引用将写入知识库，Git 仓库读者也可查看。确认归档？"
                ok-text="确认归档"
                cancel-text="取消"
                @confirm="archive(t.id)"
                ><button class="ai-link" :disabled="busy">归档</button></APopconfirm
              >
              <APopconfirm
                title="删除本机会话？已归档文件会保留。"
                ok-text="删除"
                cancel-text="取消"
                @confirm="remove(t.id)"
                ><button class="ai-link" :disabled="busy">删除</button></APopconfirm
              >
            </template>
            <AButton v-else size="small" :disabled="busy || !t.count" @click="restore(t.id)"
              >导入副本</AButton
            >
          </div>
        </div>
        </template>
        </template>
        <button v-if="view!=='messages' && more && (view !== 'history' || !historyActive)" class="ai-link" :disabled="busy" @click="list(view, true)">
          加载更多
        </button>
      </div>
      <template v-if="view === 'messages' && preview">
        <div class="ai-line">
          <strong>核对发送内容</strong
          ><button class="ai-link" @click="preview = undefined">返回修改</button>
        </div>
        <div class="ai-box">
          <strong>{{ preview.model }}</strong
          ><small>{{ preview.local ? '本机处理' : '将发送至' }} · {{ preview.destination }}</small>
          <p>{{ preview.question }}</p>
        </div>
        <p v-if="preview.warning" class="ai-tip">{{ preview.warning }}</p>
        <div
          v-for="item in preview.sources"
          :key="item.index"
          class="ai-source"
          :class="{ omitted: !chosen.includes(item.index) }"
        >
          <label class="ai-check"
            ><input type="checkbox" v-model="chosen" :value="item.index" /><strong
              >[{{ item.index }}] {{ item.title }}</strong
            ></label
          >
          <small v-if="item.path"
            >{{ item.path }} · {{ item.location ? item.location + ' · ' : ''
            }}{{ item.cell || '第 ' + item.line + ' 行' }}</small
          >
          <details :open="item.text.length < 450">
            <summary>
              查看 {{ item.text.length }} 字{{ item.kind === 'selection' ? ' · 当前选区' : '' }}
            </summary>
            <div class="ai-answer">{{ item.text }}</div>
          </details>
        </div>
      </template>
      <div v-show="view === 'messages' && !preview" class="ai-message-pane">
        <div v-if="!turns.length && !waiting && (!project || !available.length)" class="ai-welcome">
          <span class="ai-symbol"><Icon name="sparkles" :size="28" /></span>
          <h3>
            {{
              available.length
                ? props.noteId
                  ? '问问这篇笔记'
                  : '问问你的知识库'
                : '连接你的第一个模型'
            }}
          </h3>
          <p v-if="!config && pending">正在读取连接…</p>
          <template v-else-if="!available.length"
            ><p>用自己的 API Key，或选择本机 Ollama。你可以在发送前核对每一段原文。</p>
            <AButton type="primary" @click="emit('settings')">配置 AI 模型</AButton></template
          >
          <template v-else>
            <p>
              {{
                props.noteId
                  ? '围绕当前内容提问，或选中文字修改草稿。'
                  : '输入 @ 选择多篇笔记，提问前可核对原文。'
              }}
            </p>
            <button
              v-for="k in props.noteId
                ? (['tasks', 'organize', 'blog'] as const)
                : (['plan', 'weekly', 'review'] as const)"
              :key="k"
              class="ai-preset"
              @click="choose(k)"
            >
              <span class="ai-preset-icon" :data-job="k"
                ><Icon
                  :name="
                    {
                      tasks: 'task',
                      organize: 'folder',
                      blog: 'write',
                      plan: 'calendar',
                      weekly: 'stats',
                      review: 'graph',
                    }[k]
                  "
                  :size="17"
              /></span>
              <span class="ai-preset-text"
                >{{ aiJobs[k] }}<small>{{ aiPrompts[k] }}</small></span
              >
              <Icon name="forward" :size="15" />
            </button>
          </template>
        </div>
        <button
          v-if="before"
          class="ai-link"
          :disabled="busy"
          @click="run(() => openThread(conversation!, true))"
        >
          加载更早的消息
        </button>
        <template v-for="(turn, i) in turns" :key="turn.id">
          <button class="ai-link ai-history-gap" v-if="gap && turn.id===gap.boundaryId" :disabled="busy" @click="run(loadGap)">
            加载中间的消息 · 还差 {{gap.before-gap.start}} 轮
          </button>
          <AiAnswer
            ref="answers"
            :data-history-hit="searchReturn?.turnId===turn.id ? 'true' : undefined"
            :data-review="turn.proposals?.length || turn.tasks.length ? '' : undefined"
            :turn="turn"
            :capture="captures[turn.id]"
            :folders="folders"
            :target-folder="folder"
            :compare="!busy && !!last && available.length > 1 && i === turns.length - 1"
            @compare="beginCompare"
            @cite="
              wide = false;
              emit('cite', $event);
            "
            @saved="emit('refresh')"
            @tasks="emit('refresh')"
            @applied="captures = {}"
            @organize="(s, p) => emit('organize', s, p)"
            @move="(s, f) => emit('move', s, f)"
          />
          <AiBatch
            v-if="draftScope && turn.proposals?.length"
            :turn="turn"
            :scope="draftScope"
            :active="noteId"
            @refresh="emit('refresh')"
          />
        </template>
        <div v-if="waiting" class="ai-turn" aria-live="polite">
          <div class="ai-question">{{ sentQuestion }}</div>
          <div class="ai-answer">{{ streaming || '正在生成…' }}</div>
        </div>
      </div>
    </div>
    <div v-if="error" class="ai-error ai-alert" role="alert">{{ error }}</div>
    <div v-if="notice" class="ai-meta ai-alert" role="status">{{ notice }}</div>
    <footer v-if="view === 'messages' && available.length" class="ai-compose">
      <div v-if="waiting" class="ai-line">
        <span>生成中…</span><AButton @click="abort?.abort()">停止生成</AButton>
      </div>
      <template v-else-if="preview">
        <div class="ai-line">
          <small
            >{{ chosen.length }} 个片段 · {{ selectedTokens }} 字 ·
            {{ preview.temporary ? '临时' : '保存到本机' }}</small
          >
          <AButton type="primary" :disabled="!ready" @click="send">确认发送</AButton>
        </div>
      </template>
      <form v-else @submit.prevent="check">
        <template v-if="!compare">
          <div v-if="project" class="ai-tip">
            项目范围已锁定 · {{ picked.length }} 份资料{{
              project.journal ? ' · 含工作日志' : ''
            }}。切换项目请从工作台进入，或新建会话。
          </div>
          <div class="ai-grid">
            <select
              aria-label="AI 用途"
              :value="job"
              @change="choose(($event.target as HTMLSelectElement).value as AiJob)"
            >
              <option
                v-for="(label, k) in aiJobs"
                :key="k"
                :value="k"
                :disabled="
                  project
                    ? !['ask', 'tasks', 'organize', 'review'].includes(k)
                    : !props.noteId && ['polish', 'expand', 'translate', 'explain'].includes(k)
                "
              >
                {{ label }}
              </option>
            </select>
            <select
              v-model="scope"
              aria-label="提问范围"
              :disabled="!!project || composing || job === 'chat'"
            >
              <option v-if="props.noteId" value="selection">选中文字</option>
              <option v-if="props.noteId" value="note">当前笔记</option>
              <option value="picked">指定笔记</option>
              <option value="folder">指定目录</option>
              <option value="library">整个知识库</option>
              <option v-if="project || job === 'chat' || includeTasks" value="none">
                不带笔记
              </option>
            </select>
          </div>
          <AiSources
            v-if="!project && scope === 'picked'"
            v-model="picked"
            ref="picker"
            :entries="entries"
            @done="!picked.length && (scope = 'library')"
          />
          <DirectoryTreeSelect
            v-if="scope === 'folder'"
            v-model:value="dir"
            :folders="folders"
            label="AI 检索目录"
            root-label="选择一个目录"
          />
          <p v-if="dirty && scope !== 'selection' && scope !== 'none'" class="ai-tip">
            检索使用已保存原文。要处理草稿，请选择文字。
          </p>
          <textarea
            ref="inputBox"
            v-model="question"
            required
            maxlength="4000"
            rows="3"
            aria-label="向 AI 提问"
            placeholder="输入问题，@ 指定笔记"
            @keydown="mention"
            @keydown.ctrl.enter.prevent="!$event.isComposing && question.trim() && check()"
            @keydown.meta.enter.prevent="!$event.isComposing && question.trim() && check()"
          />
          <div class="ai-line ai-flags">
            <label class="ai-check"><input type="checkbox" v-model="includeTasks" />To Doo</label>
            <label class="ai-check" v-if="job === 'tasks'"
              ><input type="checkbox" v-model="meeting" />会议纪要与决策</label
            >
            <label class="ai-check" v-if="!project && config?.preferences.memory"
              ><input type="checkbox" v-model="includeMemory" />记忆</label
            >
            <label class="ai-check" v-if="conversation && scope !== 'selection'"
              ><input type="checkbox" v-model="includeHistory" />带上文</label
            >
            <label class="ai-check"
              ><input type="checkbox" v-model="temporary" :disabled="!!conversation" />临时</label
            >
          </div>
        </template>
        <template v-else>
          <div class="ai-line">
            <strong>使用同一份资料对照</strong
            ><button class="ai-link" type="button" @click="compare = ''">取消</button>
          </div>
          <small>不携带旧回答与记忆。超过 15 分钟请重新提问。</small>
        </template>
        <div class="ai-line ai-send">
          <select aria-label="回答模型" v-model="model">
            <option v-for="m in available" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
          <AButton
            type="primary"
            html-type="submit"
            :loading="pending"
            :disabled="
              !nextModel || (!compare && (!question.trim() || (scope === 'folder' && !dir)))
            "
            >预览发送内容</AButton
          >
        </div>
      </form>
    </footer>
  </aside>
</template>
