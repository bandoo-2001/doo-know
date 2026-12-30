<script setup lang="ts">
import {
  computed,
  ref,
  onMounted,
  onBeforeUnmount,
  watch,
  nextTick,
  defineAsyncComponent,
} from 'vue';
import { reportDates } from '../../../../shared/assistant-study';
import { accepted } from './attachment-reader';
import { takeAssistantTransfer } from '../../incoming-clip';
import { previewPrice, selectionCosts } from './attachment-session';
import { canSeePictures, type AiMaterial } from '../../../../shared/ai-materials';
const AttachmentReader = defineAsyncComponent(() => import('./AttachmentReader.vue'));
const AssistantPlan = defineAsyncComponent(() => import('./AssistantPlan.vue'));
const planning = ref(false);
const TaskPicker = defineAsyncComponent(() => import('./TaskPicker.vue'));
const pickingTasks = ref(false),
  planPicks = ref<string[]>([]);
function selectTasks(items: { id: string; title: string }[]) {
  taskPicks.value = items;
  includeTasks.value = !!items.length;
  includeFocus.value = false;
  pickingTasks.value = false;
  toolsOpen.value = true;
  if (items.length && scope.value === 'library' && !picked.value.length) scope.value = 'none';
  if (!items.length && scope.value === 'none' && !materials.value.length)
    notice.value = '已移除所有任务，请重新选择资料范围。';
}
const offerTaskSelection = computed(
  () => !project.value && ['ask', 'plan', 'weekly', 'tasks'].includes(job.value),
);
const planOrigin = ref('');
function recordAction(
  turnId: string,
  kind: string,
  label: string,
  requestId: string,
  state: string,
) {
  if (!turnId || !conversation.value || temporary.value) return;
  void api('/api/ai/activity', 'POST', {
    thread: conversation.value,
    turnId,
    kind,
    label: label.slice(0, 300),
    requestId,
    state,
  }).catch(() => (notice.value = '操作记录尚未确认，请到原业务模块核对。'));
}
const planningDialog = ref<{ busy: boolean; uncertain: boolean }>();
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
import type { ResearchPlan, AssistantMemory } from '../../../../shared/assistant-study';
const RecordBook = defineAsyncComponent(() => import('./RecordBook.vue'));
const records = ref<{ start: 'activity' | 'cards' | 'files'; turn?: AiTurn }>();
const StudyDialog = defineAsyncComponent(() => import('./StudyDialog.vue'));
const study = ref<'research' | 'topics' | 'memory'>();
const progress = ref('');
import AiSources from './AiSources.vue';
import AiHistoryFinder from './AiHistoryFinder.vue';
import { api } from '../../api';
import { aiPrompts, answerStream, reconnectAnswer, type CapturedText } from '../../ai';
import {
  createAssistantSession,
  shareAssistantSession,
  readAssistantSession,
} from './assistant-session';
import Icon from '../Icon.vue';
import AiBatch from './AiBatch.vue';
import AiAnswer from './AiAnswer.vue';
import AiProse from './AiProse.vue';
import ThreadOptions from './ThreadOptions.vue';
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
  insert?: import('./assistant-writing').PrepareInsertion;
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
const { research, memories, reportChoice, reportWindow, includeFocus } = session;
function setDates() {
  if (reportChoice.value !== 'custom') reportWindow.value = reportDates(reportChoice.value);
}
const {
  files,
  materials,
  fileId,
  alert: materialAlert,
  payload: materialPayload,
} = session.attachments;
const recentFile = ref('');
watch(fileId, (id) => {
  if (id) recentFile.value = id;
});
function reopenFile() {
  const item = files.value.find((f) => f.id === recentFile.value) ?? files.value[0];
  if (item) fileId.value = item.id;
}
const upload = ref<HTMLInputElement>(),
  camera = ref<HTMLInputElement>();
const filesReady = computed(() => materials.value.length > 0 || files.value.length > 0);
const excerpt = ref(''),
  excerptTitle = ref(''),
  showExcerpt = ref(false);
const acceptsMaterial = computed(
  () =>
    !project.value &&
    !compare.value &&
    ['ask', 'chat', 'tasks', 'blog', 'review'].includes(job.value),
);
function openRetained(file: File, page: number, remote: string) {
  const existing = files.value.find((f) => f.remote === remote);
  if (existing) {
    fileId.value = existing.id;
    records.value = undefined;
    return;
  }
  session.attachments.addFiles([file]);
  const added = files.value.find((v) => v.file === file);
  if (added) {
    added.remote = remote;
    added.page = page;
  }
  records.value = undefined;
}
function locateRecord(threadId: string, seq: number, turnId: string) {
  records.value = undefined;
  locateHit({ threadId, seq, turnId, title: '', created: '', answer: '', question: '' });
}
function practice(questionText: string) {
  if (!confirmSwitch()) return;
  newChat();
  records.value = undefined;
  temporary.value = false;
  choose('chat');
  question.value = (
    '请用下面的问题考我，先不要透露答案，等我作答后再讲解。\n' + questionText
  ).slice(0, 4000);
}
function filesIn(input: File[]) {
  if (busy.value || project.value || preview.value || compare.value || view.value !== 'messages')
    return;
  if (!acceptsMaterial.value) choose('ask');
  session.attachments.addFiles(input);
  if (files.value.length) toolsOpen.value = false;
}
function inputFiles(e: Event) {
  const field = e.target as HTMLInputElement;
  filesIn(Array.from(field.files ?? []));
  field.value = '';
}
function onDrop(e: DragEvent) {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  e.stopPropagation();
  filesIn(Array.from(e.dataTransfer.files));
}
function onPaste(e: ClipboardEvent) {
  if (!e.clipboardData?.files.length || project.value) return;
  e.preventDefault();
  e.stopPropagation();
  filesIn(Array.from(e.clipboardData.files));
}
function addMaterial(item: AiMaterial) {
  const first = !materials.value.length;
  const keep = docked.value ? fileId.value : '';
  if (!session.attachments.add(item)) return;
  last.value = '';
  if (keep) fileId.value = keep;
  if (first && scope.value === 'library') scope.value = 'none';
  showExcerpt.value = false;
  excerpt.value = excerptTitle.value = '';
  notice.value = '';
  void nextTick(() => inputBox.value?.focus());
}
const {
  scope,
  dir,
  model,
  job,
  question,
  project,
  meeting,
  includeTasks,
  taskPicks,
  includeMemory,
  includeHistory,
  temporary,
  conversation,
  currentThread,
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
const host = ref<HTMLElement>(),
  panelWidth = ref(0),
  readerFull = ref(false);
const toolsOpen = ref(false),
  split = ref(53),
  focusReading = ref(false);
const simpleComposer = computed(
  () =>
    !!available.value.length &&
    !compare.value &&
    !project.value &&
    ['ask', 'chat'].includes(job.value),
);
const emptyChat = computed(
  () =>
    !turns.value.length &&
    !waiting.value &&
    !preview.value &&
    !conversation.value &&
    view.value === 'messages' &&
    !project.value &&
    !resuming.value,
);
const scopeName = computed(
  () =>
    ({
      picked: '指定笔记',
      note: '当前笔记',
      selection: '选中文字',
      folder: '指定目录',
      library: '整个知识库',
      none:
        materials.value.length && acceptsMaterial.value
          ? '本轮材料'
          : taskPicks.value.length
            ? '指定任务'
            : '不带笔记',
    })[scope.value],
);
function toggleOptions() {
  toolsOpen.value = !toolsOpen.value;
  if (!toolsOpen.value) showExcerpt.value = false;
  nextTick(() => inputBox.value?.focus({ preventScroll: true }));
}
const canDock = computed(() => !!props.workspace && panelWidth.value >= 850);
const docked = computed(() =>
  canDock.value &&
  fileId.value &&
  files.value.length &&
  !readerFull.value &&
  view.value === 'messages'
    ? true
    : false,
);
const compact = computed(() => simpleComposer.value && !toolsOpen.value && !showExcerpt.value);
const resize = (amount: number) => (split.value = Math.round(Math.max(37, Math.min(60, amount))));
function drag(e: PointerEvent) {
  if (!(e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId)) return;
  const r = host.value!.getBoundingClientRect();
  resize(((e.clientX - r.left) * 100) / r.width);
}
let observer: ResizeObserver | undefined;
let viewportObserver: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => (panelWidth.value = entry.contentRect.width));
  if (host.value) observer.observe(host.value.closest('.assistant-workspace') ?? host.value);
  viewportObserver = new ResizeObserver(trackScroll);
  if (body.value) viewportObserver.observe(body.value);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  viewportObserver?.disconnect();
});
watch(docked, (active) => {
  if (!active) focusReading.value = false;
});
const picker = ref<InstanceType<typeof AiSources>>();
const answers = ref<InstanceType<typeof AiAnswer>[]>([]);
let handled = handoff ? props.launch : undefined;
const body = ref<HTMLElement>(),
  inputBox = ref<HTMLTextAreaElement>();
const needsVision = computed(() => acceptsMaterial.value && materials.value.some((s) => s.image));
const available = computed(() => {
  const connections = config.value?.connections ?? [];
  const vision = new Set(
    connections.flatMap((c) =>
      c.models.filter((m) => canSeePictures(c.provider, m)).map((m) => c.id + '/' + m.name),
    ),
  );
  return modelOptions(connections)
    .filter((m) => m.enabled)
    .map((m) => ({ ...m, vision: vision.has(m.value) }));
});
const busy = computed(() => pending.value || waiting.value);
const selectedNotes = computed(() =>
  scope.value === 'picked'
    ? picked.value
    : (scope.value === 'note' || scope.value === 'selection') && props.noteId
      ? [props.noteId]
      : [],
);
const studyNotes = computed(() =>
  selectedNotes.value.filter((id) => props.entries.some((n) => n.type === 'note' && n.id === id)),
);
function setResearch(value: { question: string; plan: ResearchPlan }) {
  if (job.value !== 'ask') {
    const previous = { model: model.value, scope: scope.value, folder: dir.value };
    choose('ask');
    model.value = previous.model;
    scope.value = previous.scope;
    dir.value = previous.folder;
  }
  question.value = value.question;
  research.value = value.plan;
  study.value = undefined;
  toolsOpen.value = true;
  nextTick(() => inputBox.value?.focus());
}
function addTopics(ids: string[], summarize: boolean) {
  if (project.value || !ids.length) return;
  const topicPrompt =
    '请按专题分别提炼要点，再做一份跨专题总结。对照共同原理、差异和适用条件，逐条引用原文，最后列出未解决问题。';
  const original = question.value === aiPrompts[job.value] ? '' : question.value.trim();
  if (summarize && original.length + topicPrompt.length + 2 > 4000) {
    error.value = '请先缩短原问题';
    return;
  }
  const priorModel = model.value;
  if (job.value !== 'ask') choose('ask');
  model.value = priorModel;
  scope.value = 'picked';
  picked.value = [...ids];
  if (summarize) question.value = [original, topicPrompt].filter(Boolean).join('\n\n');
  memories.value = [];
  study.value = undefined;
  toolsOpen.value = true;
  nextTick(() => inputBox.value?.focus());
}
function useMemories(items: AssistantMemory[]) {
  memories.value = items.map(({ id, revision, title }) => ({ id, revision, title }));
  if (items.length) toolsOpen.value = true;
}
async function summarize() {
  if (!conversation.value || !last.value || !nextModel.value || busy.value) return;
  await run(async () => {
    const result = await api<AiPreview>('/api/ai/preview', 'POST', {
      compare: last.value,
      summarize: true,
      conversation: conversation.value,
      temporary: temporary.value,
      question: '汇总本轮研究',
      model: model.value,
      project: project.value,
      scope: 'none',
      job: 'ask',
      includeTasks: false,
      includeMemory: false,
      includeHistory: false,
    });
    preview.value = result;
    chosen.value = result.sources.map((s) => s.index);
    if (body.value) body.value.scrollTop = 0;
  });
}
const scheduledRuns = ref<AiScheduleRun[]>([]);
const retried = computed(
  () => new Set(scheduledRuns.value.map((item) => item.retryOf).filter(Boolean)),
);
function planFor(id: string) {
  return config.value?.preferences.schedules.find((s) => s.id === id);
}
function runLabel(item: AiScheduleRun) {
  const job = item.job ?? planFor(item.id)?.job;
  return job ? aiJobs[job] : '已移除的计划';
}
async function loadScheduled(append = false) {
  if (!append) config.value = await api<AiState>('/api/ai/settings');
  const results = append
    ? await api<AiScheduleRun[]>('/api/ai/schedule-results?offset=' + scheduledRuns.value.length)
    : config.value!.runs;
  const prior = append ? scheduledRuns.value : [];
  const seen = new Set(prior.map((item) => item.runId || item.id + ':' + item.day));
  scheduledRuns.value = [
    ...prior,
    ...results.slice(0, 30).filter((item) => !seen.has(item.runId || item.id + ':' + item.day)),
  ];
  more.value = results.length > 30;
}
function retryScheduled(item: AiScheduleRun) {
  const plan = planFor(item.id);
  if (!plan || !item.runId || busy.value) return;
  if (
    !confirm(
      '将按当前计划重新生成一次「' +
        aiJobs[plan.job] +
        '」 · ' +
        (plan.folder || '整个知识库') +
        (plan.includeTasks ? ' · 含 To Doo' : '') +
        '，不会改变定时安排。确认继续？',
    )
  )
    return;
  void run(async () => {
    try {
      await api(
        '/api/ai/schedules/' + item.id + '/run',
        'POST',
        { version: config.value!.version, retryOf: item.runId },
        { timeoutMs: 150000 },
      );
    } finally {
      await loadScheduled();
      if (body.value) body.value.scrollTop = 0;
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
    !(
      (preview.value?.research || preview.value?.pricing?.remaining !== undefined) &&
      preview.value &&
      selectionCosts(preview.value, chosen.value)?.blocked
    ) &&
    (preview.value?.job === 'chat' ||
      preview.value?.sources.some(
        (s) =>
          chosen.value.includes(s.index) &&
          (preview.value?.sources.some((v) => v.kind === 'selection')
            ? s.kind === 'selection'
            : ['note', 'office', 'project', 'tasks', 'material'].includes(s.kind)),
      )),
);
const nextModel = computed(() => available.value.find((v) => v.value === model.value));
const modelName = computed(
  () =>
    nextModel.value?.label.split(' · ').slice(1).join(' · ') ||
    nextModel.value?.label ||
    '选择模型',
);
const connectionName = computed(() => nextModel.value?.label.split(' · ')[0]);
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
const awayFromLatest = ref(false);
watch([view, preview], () => nextTick(trackScroll));
function trackScroll() {
  const box = body.value;
  awayFromLatest.value =
    !!box &&
    view.value === 'messages' &&
    !preview.value &&
    box.scrollHeight - box.scrollTop - box.clientHeight > 100;
}
async function scroll(force = true) {
  const box = body.value;
  if (!box || (!force && box.scrollHeight - box.scrollTop - box.clientHeight > 90)) return;
  await nextTick();
  box.scrollTop = box.scrollHeight;
  awayFromLatest.value = false;
}
function defaultModel() {
  const roles = config.value?.preferences.roles;
  const preferred = roles?.[aiRole(job.value)] || roles?.chat || available.value[0]?.value;
  model.value = available.value.find((m) => m.value === preferred)?.value || '';
}
async function initialize() {
  await run(async () => {
    config.value = await api('/api/ai/settings');
    try {
      const previous = sessionStorage.getItem(answerKey);
      if (previous && /^[a-f0-9-]{36}$/i.test(previous) && !waiting.value)
        resuming.value = previous;
    } catch {}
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
  else if (props.workspace && !handoff && !conversation.value && !props.launch) {
    const transfer = await takeAssistantTransfer();
    if (transfer?.threadId) await run(() => openThread(transfer.threadId!));
    if (transfer?.files?.length) {
      filesIn(transfer.files);
      if (transfer.text) {
        excerpt.value = transfer.text;
        showExcerpt.value = true;
      }
    }
    if (transfer?.error) error.value = transfer.error;
  }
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
  if (request.excerpt) {
    addMaterial(request.excerpt);
    if (request.question) question.value = request.question;
    scope.value = 'none';
    return;
  }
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
    }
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
    scope.value =
      job.value === 'chat' || (materials.value.length && acceptsMaterial.value)
        ? 'none'
        : composing.value
          ? 'selection'
          : baseScope();
    dir.value = props.folder;
  }
});
function choose(k: AiJob) {
  if (project.value && !['ask', 'tasks', 'organize', 'review'].includes(k)) return;
  if (k !== 'ask') research.value = undefined;
  if (k !== job.value) includeFocus.value = false;
  if (k === 'weekly') setDates();
  meeting.value = false;
  compare.value = '';
  if (!question.value.trim() || question.value === aiPrompts[job.value])
    question.value = aiPrompts[k];
  job.value = k;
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
  if (!offerTaskSelection.value) taskPicks.value = [];
  includeTasks.value = k === 'plan' || k === 'weekly' || !!taskPicks.value.length;
  if (k === 'plan' || k === 'weekly') scope.value = taskPicks.value.length ? 'none' : 'library';
  if (picked.value.length && !composing.value && k !== 'chat') scope.value = 'picked';
  if (materials.value.length && acceptsMaterial.value && scope.value === 'library')
    scope.value = 'none';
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
const focusPart = ref<AiInput['passage']>();
const partChoices = ref<Record<string, number>>({});
function readPart(doc: NonNullable<AiPreview['coverage']>[number]) {
  const part = Number(partChoices.value[doc.id]);
  if (!Number.isInteger(part) || part < 1 || part > doc.total || busy.value) return;
  if (!['picked', 'note'].includes(scope.value)) {
    picked.value = [doc.id];
    scope.value = 'picked';
  }
  focusPart.value = { id: doc.id, hash: doc.hash, part };
  preview.value = undefined;
  void check();
}
function toggleDocument(id: string) {
  const group =
    preview.value?.sources.filter((s) => (s.noteId || s.officeId) === id).map((s) => s.index) ?? [];
  if (group.every((n) => chosen.value.includes(n)))
    chosen.value = chosen.value.filter((i) => !group.includes(i));
  else chosen.value = [...new Set([...chosen.value, ...group])];
}
async function check() {
  if (!nextModel.value || busy.value) return;
  if (needsVision.value && !nextModel.value.vision) {
    error.value = '请选用带「视觉」标记的模型，或移除图片，改用本机识别后的文字。';
    return;
  }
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
      research: comparing ? undefined : research.value,
      passage: comparing ? undefined : focusPart.value,
      memories:
        comparing || !memories.value.length
          ? undefined
          : memories.value.map(({ id, revision }) => ({ id, revision })),
      materials:
        acceptsMaterial.value && materials.value.length ? materialPayload.value : undefined,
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
      taskPicks:
        includeTasks.value && offerTaskSelection.value && taskPicks.value.length
          ? taskPicks.value.map((v) => v.id)
          : undefined,
      includeFocus:
        includeTasks.value &&
        includeFocus.value &&
        (project.value || job.value === 'weekly' || job.value === 'plan')
          ? true
          : undefined,
      report:
        job.value === 'weekly' && !project.value && !comparing ? reportWindow.value : undefined,
      includeHistory: includeHistory.value,
      includeMemory: includeMemory.value,
      temporary: temporary.value,
      conversation: conversation.value,
      compare: compare.value || undefined,
    };
    focusPart.value = undefined;
    const result = await api<AiPreview>('/api/ai/preview', 'POST', data, { timeoutMs: 35000 });
    if (current !== generation) return;
    preview.value = result;
    if (!comparing && acceptsMaterial.value) {
      const prepared = result.sources.filter((s) => s.kind === 'material');
      materials.value.forEach((item, i) => (item.hash = prepared[i]?.hash));
    }
    chosen.value = result.sources.map((s) => s.index);
    if (body.value) body.value.scrollTop = 0;
  });
}
const answerKey = 'dooknow.pending.answer';
const resuming = ref('');
let activeId = '';
function rememberRequest(id: string) {
  resuming.value = id;
  try {
    if (id) sessionStorage.setItem(answerKey, id);
    else sessionStorage.removeItem(answerKey);
  } catch {}
}
function stopGeneration() {
  if (activeId) void api('/api/ai/answer/' + activeId + '/cancel', 'POST', {}).catch(() => {});
  abort?.abort();
  rememberRequest('');
}
async function resumeRequest() {
  if (!resuming.value || busy.value || !confirmSwitch()) return;
  const key = resuming.value;
  activeId = key;
  waiting.value = true;
  abort = new AbortController();
  sentQuestion.value = '接回上次回答';
  try {
    const result = await reconnectAnswer(key, abort.signal, (t) => (streaming.value = t));
    await openThread(result.conversation);
    rememberRequest('');
  } catch (e) {
    if (!abort.signal.aborted) showError(e);
  } finally {
    activeId = '';
    waiting.value = false;
    streaming.value = '';
    sentQuestion.value = '';
    abort = undefined;
  }
}
async function send() {
  if (!preview.value || busy.value || !ready.value) return;
  const target = preview.value;
  if (!target.temporary) {
    activeId = target.id;
    rememberRequest(target.id);
  }
  preview.value = undefined;
  waiting.value = true;
  streaming.value = '';
  error.value = '';
  sentQuestion.value = target.question;
  abort = new AbortController();
  const signal = abort.signal;
  await scroll();
  try {
    const result = await answerStream(
      target.id,
      chosen.value,
      signal,
      (delta) => {
        if (!['tasks', 'organize'].includes(target.job)) streaming.value += delta;
        void scroll(false);
      },
      target.research
        ? {
            calls: target.research.steps.length,
            progress: (step, total, q) => {
              progress.value = '研究 ' + step + ' / ' + total + ' · ' + q;
            },
          }
        : undefined,
      !target.temporary,
    );
    if (!target.temporary) rememberRequest('');
    if (captured.value) captures.value = { [result.turn.id]: captured.value };
    else captures.value = {};
    last.value = target.id;
    if (!target.temporary) {
      currentThread.value = {
        id: result.conversation,
        title: currentThread.value?.title ?? result.turn.question.slice(0, 80),
        updated: result.turn.created,
        count: (currentThread.value?.count ?? 0) + 1,
        revision: currentThread.value?.revision ?? 0,
        pinned: currentThread.value?.pinned,
        topicNote: currentThread.value?.topicNote,
      };
    }
    conversation.value = result.conversation;
    turns.value.push(result.turn);
    toolsOpen.value = false;
    if (!compare.value && !target.summarize && acceptsMaterial.value) {
      const kept = new Set(
        result.turn.sources.filter((s) => s.kind === 'material').map((s) => s.hash),
      );
      materials.value = materials.value.filter((item) => kept.has(item.hash));
    }
    if (!compare.value && !target.summarize) {
      question.value = '';
      research.value = undefined;
      memories.value = [];
      includeMemory.value = false;
    }
  } catch (e) {
    if (signal.aborted) notice.value = '已停止生成。';
    else showError(e);
  } finally {
    waiting.value = false;
    progress.value = '';
    activeId = '';
    streaming.value = '';
    sentQuestion.value = '';
    compare.value = '';
    abort = undefined;
    if (!awayFromLatest.value) await scroll();
    else await nextTick(trackScroll);
  }
}
const searchReturn = ref<{ scroll: number; seq: number; turnId: string }>();
function newChat() {
  study.value = undefined;
  research.value = undefined;
  memories.value = [];
  includeFocus.value = false;
  reportChoice.value = 'seven';
  setDates();
  toolsOpen.value = false;
  taskPicks.value = [];
  session.attachments.reset();
  recentFile.value = '';
  question.value = excerpt.value = excerptTitle.value = '';
  showExcerpt.value = false;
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
  currentThread.value = undefined;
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
type TurnPage = { thread?: AiThread; turns: AiTurn[]; before?: number };
const managing = ref<AiThread>();
const topic = computed(() =>
  props.entries.find((e) => e.id && e.id === currentThread.value?.topicNote && e.type === 'note'),
);
function useTopic() {
  const id = topic.value?.id;
  if (!id || project.value || busy.value || preview.value || compare.value) return;
  if (scope.value === 'picked' && picked.value.includes(id)) {
    toolsOpen.value = true;
    nextTick(() => inputBox.value?.focus());
    return;
  }
  if (picked.value.length >= 8 && !picked.value.includes(id)) {
    error.value = '已达到 8 份资料上限，请先移除一份。';
    return;
  }
  choose('ask');
  if (!picked.value.includes(id)) picked.value.push(id);
  scope.value = 'picked';
  toolsOpen.value = true;
  notice.value = '已选专题笔记，预览后才会发送。';
}
function edited(thread: AiThread) {
  managing.value = undefined;
  if (conversation.value === thread.id) currentThread.value = thread;
  if (view.value === 'history') {
    searchReturn.value = undefined;
    list('history');
  }
}
function branch(turnId: string) {
  if (!conversation.value || temporary.value || busy.value || !confirmSwitch()) return;
  const from = conversation.value;
  void run(async () => {
    const { id } = await api<{ id: string }>('/api/ai/conversations/' + from + '/branch', 'POST', {
      turnId,
    });
    await openThread(id);
    notice.value = '已从这里新建分支。保留原会话，旧的写入建议不会重复执行。';
  });
}
const teaching = [
  [
    '讲解所选内容',
    '请把所选内容讲透。先解释关键概念，再用一个具体例子逐步推导，最后列出容易混淆的地方。必要时使用对比表和 LaTeX 公式。',
  ],
  ['给我提示', '先给我一个解题提示，引导我自己推理，暂时不要透露最终答案。'],
  ['对照资料', '请用表格对照这些材料，说明相同点、分歧和各自的前提，逐项标明出处。'],
  ['听懂图表', '请把图表写成适合直接朗读的讲稿，按顺序描述图中关系、关键数值和结论。'],
  ['换个例子', '请换一个更贴近日常的例子说明原理，再指出例子和原文有哪些差别。'],
  [
    '整理疑问',
    '逐项提取尚无定论的问题，附原文和出处。区分已有答案、需要复查和尚缺证据，最后给出一份复习清单。',
  ],
  [
    '续写一段',
    '根据前文语气和 Markdown 层级续写一段，保持术语和论点一致，不重复原文，不虚构事实。只给出建议新增的正文。',
  ],
  ['随堂自测', '围绕本轮资料出一道能检验理解的题。先不公布答案，等我作答后再讲解原因。'],
];
function preset(prompt: string) {
  const custom =
    question.value.trim() && question.value !== aiPrompts[job.value] ? question.value.trim() : '';
  const current = scope.value;
  if (custom.length + prompt.length + 2 > 4000) {
    error.value = '问题太长，请先缩短文字。';
    return;
  }
  if (job.value !== 'ask') choose('ask');
  if (current !== 'none' || materials.value.length) scope.value = current;
  question.value = custom ? custom + '\n\n' + prompt : prompt;
  void nextTick(() => inputBox.value?.focus());
}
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
  currentThread.value = result.thread;
  turns.value = [...context, ...result.turns];
  const tail = result.turns.at(-1);
  if (tail && !tail.project) {
    const prior = [
      ...new Set(
        tail.sources.flatMap((s) =>
          s.kind === 'note' && s.noteId
            ? [s.noteId]
            : s.kind === 'office' && s.officeId
              ? [s.officeId]
              : [],
        ),
      ),
    ];
    const selected = prior
      .filter((id) =>
        props.entries.some((n) => n.id === id && (n.type === 'note' || n.type === 'office')),
      )
      .slice(0, 8);
    if (selected.length) {
      picked.value = selected;
      scope.value = 'picked';
      includeHistory.value = false;
      toolsOpen.value = true;
    }
    const tips = [];
    if (prior.length !== selected.length) tips.push('部分原文无法恢复，请重新选择');
    if (tail.sources.some((s) => s.kind === 'material' || s.kind === 'selection'))
      tips.push('原选段和临时材料需重新选择，已暂存原件可在会话附件打开');
    if (prior.length && !selected.length) scope.value = 'none';
    if (selected.length) tips.push('已定位上轮引用的笔记，发送前需重新预览权限和原文');
    notice.value = tips.join('。');
  }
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
    research.value ||
    memories.value.length ||
    planningDialog.value?.busy ||
    planningDialog.value?.uncertain ||
    files.value.length ||
    materials.value.length ||
    excerpt.value.trim() ||
    waiting.value ||
    preview.value ||
    compare.value ||
    (temporary.value && turns.value.length) ||
    (question.value.trim() && question.value !== aiPrompts[job.value]) ||
    answerHasDraft()
  );
}
function confirmSwitch() {
  return !hasUnsavedChanges() || confirm('放弃当前未发送的内容和临时会话，切换对话？');
}
async function requestLeave() {
  if (planningDialog.value?.busy) return false;
  // A sidebar handoff keeps the composer in memory. Individual answer forms are local to each view.
  if (handoff && !waiting.value && !answerHasDraft()) return true;
  return (
    !hasUnsavedChanges() ||
    confirm(
      waiting.value
        ? temporary.value
          ? '临时回答正在生成，停止生成并离开？'
          : '离开后本次普通回答仍会生成，可在此标签页重新打开助手接回。确认离开？'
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
    ref="host"
    class="knowledge-ai"
    :class="{
      'ai-expanded': wide,
      'ai-workspace-panel': workspace,
      'ai-docked': docked,
      'ai-focus-reading': docked && focusReading,
      'ai-empty': emptyChat,
      'ai-confirming': !!preview,
      'ai-editing': !compact,
    }"
    :style="{ '--reader-width': split + '%' }"
    aria-label="AI 知识助手"
    @dragover="$event.dataTransfer?.types.includes('Files') && $event.preventDefault()"
    @drop="onDrop"
    @paste="onPaste"
    @keydown.esc.stop="focusReading ? (focusReading = false) : !busy && emit('close')"
  >
    <div
      v-if="docked"
      class="ai-splitter"
      role="separator"
      aria-label="调整资料与讲解宽度"
      aria-orientation="vertical"
      :aria-valuenow="split"
      aria-valuemin="37"
      aria-valuemax="60"
      tabindex="0"
      @pointerdown="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)"
      @pointermove="drag"
      @keydown.left.prevent="resize(split - 2)"
      @keydown.right.prevent="resize(split + 2)"
      @dblclick="resize(53)"
    ></div>
    <TaskPicker
      v-if="pickingTasks && visible"
      :initial="taskPicks"
      @close="pickingTasks = false"
      @select="selectTasks"
    />
    <AssistantPlan
      :initial="planPicks"
      v-if="planning && visible"
      ref="planningDialog"
      @action="(kind, label, id, state) => recordAction(planOrigin, kind, label, id, state)"
      @close="
        planning = false;
        planOrigin = '';
        planPicks = [];
      "
    />
    <StudyDialog
      v-if="study && visible"
      :start="study"
      :entries="entries"
      :picked="studyNotes"
      :question="question"
      :project="project?.id"
      :plan="research"
      :model="model"
      :state="config"
      :vision="needsVision"
      :selected="memories"
      :temporary="temporary"
      @close="study = undefined"
      @topics="addTopics"
      @memory="useMemories"
      @research="setResearch"
      @open="
        (id) => {
          study = undefined;
          selectThread(id);
        }
      "
      @model="(value) => (model = value)"
    />
    <RecordBook
      v-if="records && visible"
      :thread="temporary ? undefined : conversation"
      :files="files"
      :entries="entries"
      :start="records.start"
      :turn="records.turn"
      :project="!!project"
      @file="openRetained"
      @close="records = undefined"
      @practice="practice"
      @locate="locateRecord"
      @remove="
        (id) =>
          files.filter((f) => f.remote === id).forEach((f) => session.attachments.remove(f.id))
      "
    />
    <ThreadOptions
      v-if="managing"
      :thread="managing"
      :project="!!project && managing.id === conversation"
      :entries="entries"
      @close="managing = undefined"
      @saved="edited"
    />
    <header v-if="!workspace" class="ai-bar">
      <h2><Icon name="reading-assistant" :size="20" />知识助手</h2>
      <button
        type="button"
        class="icon-button"
        aria-label="研究与专题"
        title="研究与专题"
        v-if="view === 'messages' && !preview && !compare"
        :disabled="busy"
        @click="study = 'research'"
      >
        <Icon name="book" :size="17" />
      </button>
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
    <header v-if="workspace && view === 'messages'" class="ai-reading-line">
      <div class="ai-heading">
        <Icon name="reading-assistant" :size="21" />
        <strong>{{
          files.length &&
          (!currentThread || currentThread.title === turns[0]?.question.slice(0, 80))
            ? '资料问答'
            : currentThread?.title || turns.at(-1)?.question || '知识问答'
        }}</strong>
      </div>
      <div class="ai-header-tools">
        <button
          v-if="files.length && !docked && !project"
          class="ai-icon ai-restore-file"
          type="button"
          @click="reopenFile"
          title="查看原文"
          aria-label="查看原文"
        >
          <Icon name="book" :size="16" /><span>原文</span>
        </button>
        <button
          v-if="!preview && !compare"
          class="ai-icon ai-research-tool"
          type="button"
          aria-label="研究与专题"
          title="研究与专题"
          :disabled="busy"
          @click="study = 'research'"
        >
          <Icon name="graph" :size="17" /><span>研究与专题</span>
        </button>
        <button
          type="button"
          class="ai-icon ai-nav-trigger"
          :disabled="busy"
          :aria-label="docked ? '查看会话历史' : '会话历史'"
          title="会话历史"
          @click="list('history')"
        >
          <Icon name="clock" :size="18" />
        </button>
        <button
          type="button"
          class="ai-icon ai-nav-trigger"
          title="新对话"
          aria-label="新对话"
          :disabled="busy"
          @click="startConversation"
        >
          <Icon name="chat-new" :size="18" />
        </button>
        <button
          v-if="currentThread"
          class="ai-icon"
          type="button"
          aria-label="会话设置"
          title="会话设置"
          :disabled="busy"
          @click="managing = currentThread"
        >
          <Icon name="sliders" :size="17" />
        </button>
        <button
          v-else
          type="button"
          class="ai-icon ai-nav-trigger"
          title="AI 设置"
          aria-label="打开 AI 设置"
          @click="emit('settings')"
        >
          <Icon name="sliders" :size="17" />
        </button>
        <button
          v-if="docked"
          type="button"
          class="ai-icon ai-focus-mode"
          :aria-pressed="focusReading"
          :aria-label="focusReading ? '退出专注阅读' : '专注阅读'"
          :title="focusReading ? '退出专注阅读' : '专注阅读'"
          @click="focusReading = !focusReading"
        >
          <Icon :name="focusReading ? 'split-view' : 'expand'" :size="17" />
        </button>
      </div>
    </header>
    <div
      v-if="view === 'messages' && currentThread?.topicNote && !project && !preview && !compare"
      class="ai-search-return ai-line"
    >
      <span
        >专题 · {{ topic?.name || '笔记不可用'
        }}{{
          topic?.id && scope === 'picked' && picked.includes(topic.id) ? ' · 已选中' : ''
        }}</span
      >
      <button type="button" v-if="topic?.id" class="ai-link" :disabled="busy" @click="useTopic">
        带入专题笔记
      </button>
    </div>
    <div class="ai-search-return ai-line" v-if="view === 'messages' && searchReturn && !preview">
      <button class="ai-link" :disabled="busy" @click="returnToSearch">返回检索结果</button>
      <button class="ai-link" @click="revealHit">第 {{ searchReturn.seq }} 轮 · 回到命中</button>
    </div>
    <div
      ref="body"
      @scroll.passive="trackScroll"
      class="ai-scroll"
      :class="{ 'ai-messages': view === 'messages' && !preview }"
    >
      <div v-if="view !== 'messages' || searchReturn" v-show="view !== 'messages'">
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
              <button
                type="button"
                class="ai-link"
                :disabled="busy"
                @click="list('history', false, s.id)"
              >
                检索此计划的回答
              </button>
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
          <article
            v-for="item in scheduledRuns"
            :key="item.runId || item.id + item.day"
            class="ai-result"
          >
            <div class="ai-line">
              <strong>{{ runLabel(item) }}</strong>
              <small
                >{{ item.day }} ·
                {{
                  item.mode === 'retry'
                    ? '重试'
                    : item.mode === 'manual'
                      ? '手动运行'
                      : item.mode === 'scheduled'
                        ? '定时运行'
                        : '历史记录'
                }}</small
              >
            </div>
            <small v-if="item.startedAt"
              >{{ new Date(item.startedAt).toLocaleString('zh-CN') }}（本机时间） ·
              {{ item.folder || '整个知识库' }} · 计划 {{ item.time }} ·
              {{ item.id.slice(0, 8) }}</small
            >
            <div class="ai-line">
              <span :class="{ 'ai-result-failed': item.state === 'failed' }">{{
                item.status
              }}</span>
              <button
                type="button"
                v-if="item.threadId"
                class="ai-link"
                :disabled="busy"
                @click="selectThread(item.threadId)"
              >
                打开结果
              </button>
              <small v-else-if="item.state === 'success'">原会话已删除</small>
              <small v-else-if="!item.runId">旧记录未关联会话，可在会话历史中核对</small>
              <template v-else-if="item.state === 'failed'">
                <small v-if="retried.has(item.runId)">已重试</small>
                <button
                  type="button"
                  v-else-if="planFor(item.id)"
                  class="ai-link"
                  :disabled="busy"
                  @click="retryScheduled(item)"
                >
                  重新执行
                </button>
                <small v-else>计划已移除</small>
              </template>
            </div>
          </article>
        </template>
        <template v-else>
          <div class="ai-actions" v-if="view === 'history'">
            <button type="button" :disabled="busy" @click="records = { start: 'cards' }">
              错题与复习
            </button>
            <button type="button" :disabled="busy" @click="records = { start: 'activity' }">
              操作记录
            </button>
          </div>
          <AiHistoryFinder
            v-if="view === 'history' || (view === 'messages' && !!searchReturn)"
            ref="finder"
            :entries="entries"
            :config="config"
            :initial-plan="initialPlan"
            :busy="busy"
            @filtering="historyActive = $event"
            @locate="locateHit"
          />
          <template v-if="view === 'archives' || (view === 'history' && !historyActive)">
            <p v-if="!threads.length" class="ai-meta">
              {{ more ? '已加载的会话中暂无匹配结果' : '暂无记录' }}
            </p>
            <div v-for="t in threads" :key="t.id" class="ai-thread">
              <strong>{{ t.pinned ? '置顶 · ' : '' }}{{ t.title }}</strong>
              <small v-if="t.topicNote"
                >专题 · {{ entries.find((n) => n.id === t.topicNote)?.name || '笔记不可用' }}</small
              >
              <div class="ai-line">
                <small>{{ t.updated.slice(0, 10) }} · {{ t.count }} 轮</small>
                <template v-if="view !== 'archives'">
                  <button class="ai-link" :disabled="busy" @click="selectThread(t.id)">打开</button>
                  <button class="ai-link" :disabled="busy" @click="managing = t">会话设置</button>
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
        <button
          v-if="view !== 'messages' && more && (view !== 'history' || !historyActive)"
          class="ai-link"
          :disabled="busy"
          @click="list(view, true)"
        >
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
          <div class="ai-research-plan" v-if="preview.research">
            <b>分项核对 · {{ preview.research.steps.length }} 次调用</b>
            <ol>
              <li v-for="step in preview.research.steps" :key="step">{{ step }}</li>
            </ol>
            <small
              >全选预留约 ¥{{ preview.research.reserve.toFixed(5)
              }}{{
                preview.research.ceiling ? ' · 本轮上限 ¥' + preview.research.ceiling : ''
              }}。每次调用都会使用勾选的材料。</small
            >
          </div>
        </div>
        <p v-if="preview.warning" class="ai-tip">{{ preview.warning }}</p>
        <details v-if="preview.coverage?.length" class="ai-box ai-coverage">
          <summary>原文覆盖与补读 · {{ preview.coverage.length }} 份资料</summary>
          <article v-for="doc in preview.coverage" :key="doc.id">
            <b>{{ doc.title }}</b>
            <small>按原文顺序共 {{ doc.total }} 段，已取第 {{ doc.parts.join('、') }} 段</small>
            <div class="ai-line">
              <button type="button" class="ai-link" @click="toggleDocument(doc.id)">
                选中或移除本篇
              </button>
              <template v-if="doc.total > 1">
                <input
                  type="number"
                  :aria-label="'补读片段 ' + doc.title"
                  min="1"
                  :max="doc.total"
                  v-model="partChoices[doc.id]"
                  placeholder="段号"
                />
                <button
                  type="button"
                  class="ai-link"
                  :disabled="
                    busy || !(partChoices[doc.id] >= 1 && partChoices[doc.id] <= doc.total)
                  "
                  @click="readPart(doc)"
                >
                  优先补读
                </button>
              </template>
            </div>
          </article>
          <small
            >段号按文档切分顺序排列。补读会重做预览并重置勾选，全库或目录检索会改为仅查所选原文。</small
          >
        </details>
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
          <small v-if="item.kind === 'material'"
            >临时材料 · {{ item.location || '本次选取' }}{{ item.image ? ' · 含图片' : '' }}</small
          >
          <details :open="item.text.length < 450 || !!item.image">
            <summary>
              查看 {{ item.text.length }} 字{{ item.kind === 'selection' ? ' · 当前选区' : '' }}
            </summary>
            <div class="ai-answer">{{ item.text }}</div>
            <img
              class="ai-preview-photo"
              v-if="item.image"
              :src="'data:image/png;base64,' + item.image"
              alt="本轮提交的图片"
            />
          </details>
        </div>
      </template>
      <div v-show="view === 'messages' && !preview" class="ai-message-pane">
        <div class="ai-box" v-if="resuming && !waiting && !temporary && !project">
          <span>上次请求可核对状态。只接收结果，不重复调用模型。</span>
          <div class="ai-actions">
            <button :disabled="busy" @click="resumeRequest">接回上次回答</button
            ><button @click="rememberRequest('')">忽略</button>
          </div>
        </div>
        <div v-if="!turns.length && !waiting && (!project || !available.length)" class="ai-welcome">
          <span class="ai-symbol"><Icon name="reading-assistant" :size="30" /></span>
          <h3>
            {{
              available.length
                ? docked
                  ? '想了解这份资料的哪一部分？'
                  : props.noteId
                    ? '想问这篇笔记什么？'
                    : '从知识库里找答案'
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
                docked
                  ? materials.length
                    ? '已加入 ' + materials.length + ' 份材料。选一种学习方式，或直接写下你的问题。'
                    : '在左侧选中文字，或把材料加入问题。'
                  : props.noteId
                    ? '可以直接提问，也可以选中文字让我帮你改写。'
                    : '用 @ 引用笔记，也可以从文件或网页摘录开始。'
              }}
            </p>
            <div class="ai-presets-row" :class="{ 'ai-presets-study': docked }">
              <template v-if="docked">
                <button type="button" class="ai-preset" @click="preset(teaching[0][1])">
                  <Icon name="book" :size="18" /><span
                    >分步讲解<small>从概念到具体例子</small></span
                  >
                </button>
                <button type="button" class="ai-preset" @click="preset(teaching[1][1])">
                  <Icon name="help" :size="18" /><span
                    >给我提示<small>保留答案，先理清思路</small></span
                  >
                </button>
                <button type="button" class="ai-preset" @click="preset(teaching.at(-1)![1])">
                  <Icon name="task" :size="18" /><span
                    >随堂自测<small>用一道题检查理解</small></span
                  >
                </button>
              </template>
              <template v-else>
                <button
                  v-if="compact && acceptsMaterial && !props.noteId"
                  type="button"
                  class="ai-preset"
                  @click="pickResearch()"
                >
                  <Icon name="book" :size="16" />引用笔记
                </button>
                <button
                  v-if="compact && acceptsMaterial"
                  type="button"
                  class="ai-preset"
                  @click="upload?.click()"
                >
                  <Icon name="clip" :size="16" />图片和文件
                </button>
                <button
                  v-if="offerTaskSelection && compact"
                  class="ai-preset"
                  type="button"
                  @click="pickingTasks = true"
                >
                  <Icon name="task" :size="16" />选择任务
                </button>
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
          <button
            class="ai-link ai-history-gap"
            v-if="gap && turn.id === gap.boundaryId"
            :disabled="busy"
            @click="run(loadGap)"
          >
            加载中间的消息 · 还差 {{ gap.before - gap.start }} 轮
          </button>
          <AiAnswer
            ref="answers"
            :data-history-hit="searchReturn?.turnId === turn.id ? 'true' : undefined"
            :data-review="turn.proposals?.length || turn.tasks.length ? '' : undefined"
            :turn="turn"
            :conversation="temporary ? undefined : conversation"
            :summarizable="i === turns.length - 1 && !!last && !!turn.research && !busy"
            @summarize="summarize"
            @card="records = { start: 'cards', turn }"
            @records="records = { start: 'activity' }"
            @files="records = { start: 'files' }"
            :dirty="dirty"
            :topic-entries="entries"
            @material="
              (id) => {
                if (files.some((f) => f.id === id)) fileId = id;
              }
            "
            :materials="materials"
            :thread="!project && !temporary ? currentThread : undefined"
            @topic="edited"
            :insert="insert"
            :active-note="noteId"
            :branchable="!busy && !temporary && !!conversation"
            @branch="branch(turn.id)"
            @plan="
              planOrigin = turn.id;
              planPicks = turn.sources.flatMap((s) => (s.occurrenceId ? [s.occurrenceId] : []));
              planning = true;
            "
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
            @activity="(kind, label, id, state) => recordAction(turn.id, kind, label, id, state)"
            :active="noteId"
            @refresh="emit('refresh')"
          />
        </template>
        <div v-if="waiting" class="ai-turn" aria-live="polite">
          <div class="ai-question">{{ sentQuestion }}</div>
          <AiProse v-if="streaming" :text="streaming" streaming />
          <div v-else class="ai-answer">
            {{ ['tasks', 'organize'].includes(job) ? '正在整理建议…' : '正在生成…' }}
          </div>
        </div>
      </div>
    </div>
    <div v-if="error" class="ai-error ai-alert" role="alert">{{ error }}</div>
    <div v-if="notice" class="ai-meta ai-alert" role="status">{{ notice }}</div>
    <AttachmentReader
      v-if="fileId && files.length && visible && view === 'messages'"
      v-model:current="fileId"
      :files="files"
      :folders="folders"
      :can-add="acceptsMaterial && !busy && !preview"
      :problem="materialAlert"
      @saved="emit('refresh')"
      :locked="!!preview || busy"
      :docked="docked"
      :can-dock="canDock"
      @dock="readerFull = !readerFull"
      @close="
        fileId = '';
        readerFull = false;
      "
      @files="filesIn"
      @remove="
        (id) => {
          session.attachments.remove(id);
          last = '';
          materialAlert = '';
        }
      "
      @add="addMaterial"
      @teach="
        (item) => {
          addMaterial(item);
          if (!materialAlert) preset(teaching[0][1]);
        }
      "
    />
    <footer v-if="view === 'messages'" class="ai-compose">
      <div v-if="waiting" class="ai-stream-control">
        <span class="ai-progress"
          >{{ progress || '正在回答…'
          }}<button
            v-if="awayFromLatest"
            type="button"
            class="ai-tail"
            title="回到最新回答"
            aria-label="回到最新回答"
            @click="scroll()"
          >
            <Icon name="arrow-up" :size="16" /></button
        ></span>
        <span class="ai-model-name"><Icon name="bolt" :size="15" />{{ nextModel?.label }}</span>
        <button
          type="button"
          class="ai-submit"
          title="停止生成"
          aria-label="停止生成"
          @click="stopGeneration"
        >
          <span class="ai-stop" />
        </button>
      </div>
      <template v-else-if="preview">
        <div class="ai-meta" role="status">{{ previewPrice(preview, chosen) }}</div>
        <div class="ai-line">
          <small
            >{{ chosen.length }} 个片段 · {{ selectedTokens }} 字 ·
            {{ preview.temporary ? '临时' : '保存到本机' }}</small
          >
          <AButton type="primary" :disabled="!ready" @click="send">{{
            preview.research ? '确认研究 · ' + preview.research.steps.length + ' 次' : '确认发送'
          }}</AButton>
        </div>
      </template>
      <form v-else :class="{ 'ai-compact': compact }" @submit.prevent="check">
        <div v-if="!compare && (research || memories.length)" class="ai-study-chips">
          <button type="button" v-if="research" @click="study = 'research'">
            深度研究 · {{ research.steps.length }} 项
          </button>
          <button type="button" v-if="research" class="ai-link" @click="research = undefined">
            取消研究
          </button>
          <button type="button" v-if="memories.length" @click="study = 'memory'">
            记忆 · {{ memories.length }} 条
          </button>
        </div>
        <template v-if="acceptsMaterial">
          <input
            ref="upload"
            hidden
            multiple
            type="file"
            :accept="accepted"
            aria-label="选择临时文件"
            @change="inputFiles"
          />
          <input
            ref="camera"
            hidden
            type="file"
            capture="environment"
            accept="image/jpeg,image/png,image/webp"
            aria-label="使用相机"
            @change="inputFiles"
          />
          <button
            v-if="compact && files.length && !turns.length && (!docked || files.length > 1)"
            type="button"
            class="ai-quick-file"
            @click="reopenFile"
          >
            <Icon name="file" :size="15" />浏览附件 · {{ files.length }}
          </button>
          <div class="ai-material-actions">
            <button class="ai-camera" type="button" :disabled="busy" @click="camera?.click()">
              拍照
            </button>
            <button type="button" :disabled="busy" @click="upload?.click()">
              <Icon name="plus" :size="15" />图片和文件
            </button>
            <button type="button" :disabled="busy" @click="showExcerpt = !showExcerpt">
              <Icon name="quote" :size="15" />添加摘录
            </button>
            <button
              type="button"
              v-if="currentThread && !temporary && !project"
              @click="records = { start: 'files' }"
            >
              会话附件
            </button>
            <button type="button" v-if="files.length" @click="reopenFile">
              浏览附件 · {{ files.length }}
            </button>
            <select
              aria-label="学习方式"
              :disabled="busy"
              value=""
              @change="
                preset(($event.target as HTMLSelectElement).value);
                ($event.target as HTMLSelectElement).value = '';
              "
            >
              <option value="" disabled>学习</option>
              <option v-for="[title, prompt] in teaching" :key="title" :value="prompt">
                {{ title }}
              </option>
            </select>
          </div>
          <div class="ai-excerpt" v-if="showExcerpt">
            <input
              type="text"
              v-model="excerptTitle"
              aria-label="摘录标题"
              placeholder="资料名称（选填）"
              maxlength="180"
            />
            <textarea
              v-model="excerpt"
              aria-label="摘录内容"
              placeholder="粘贴要讨论的文字"
              maxlength="24000"
            ></textarea>
            <button
              type="button"
              class="ai-link"
              :disabled="!excerpt.trim()"
              @click="
                addMaterial({ title: excerptTitle.trim() || '手动摘录', text: excerpt.trim() })
              "
            >
              加入本轮
            </button>
          </div>
          <p v-if="materialAlert" role="alert" class="ai-error">{{ materialAlert }}</p>
          <div v-if="materials.length" class="ai-material-tags">
            <button
              type="button"
              v-for="(m, i) of materials"
              :key="i"
              :title="'移除 ' + m.title"
              @click="
                materials.splice(i, 1);
                materialAlert = '';
                last = '';
              "
            >
              <span
                >{{ m.title }} ·
                {{ m.location?.replace(/选区 [0-9,]+$/, '选区') || m.text.length + ' 字' }}</span
              ><Icon name="close" :size="14" />
            </button>
          </div>
          <small v-if="!available.length">可以直接浏览文件，连接模型后再提问。</small>
        </template>
        <div v-else-if="materials.length && !compare" class="ai-tip">
          此用途不发送临时材料，切回知识问答可继续使用。
        </div>
        <button
          type="button"
          class="ai-link"
          v-if="(job === 'plan' || !available.length) && !project && !compare"
          @click="
            planPicks = taskPicks.map((t) => t.id);
            planning = true;
          "
        >
          选择已有任务排期 · 无需发送给模型
        </button>
        <template v-if="available.length">
          <template v-if="!compare">
            <div v-if="project" class="ai-tip">
              项目范围已锁定 · {{ picked.length }} 份资料{{
                project.journal ? ' · 含工作日志' : ''
              }}。切换项目请从项目空间进入，或新建会话。
            </div>
            <div class="ai-grid ai-intent">
              <label class="ai-choice ai-purpose" :title="'用途 · ' + aiJobs[job]">
                <Icon name="reading-assistant" :size="17" /><span>{{ aiJobs[job] }}</span
                ><Icon name="down" :size="13" />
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
                </select></label
              >
              <label
                class="ai-choice ai-range"
                :class="{ 'is-local': scope === 'none' && materials.length }"
                :title="'提问范围 · ' + scopeName"
              >
                <Icon
                  :name="
                    materials.length && scope === 'none'
                      ? 'file'
                      : scope === 'folder'
                        ? 'folder'
                        : 'book'
                  "
                  :size="16"
                />
                <span
                  >{{ scopeName
                  }}{{ scope === 'none' && materials.length ? ' · ' + materials.length : '' }}</span
                ><Icon name="down" :size="13" />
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
                  <option
                    v-if="
                      project ||
                      job === 'chat' ||
                      includeTasks ||
                      materials.length ||
                      scope === 'none'
                    "
                    value="none"
                  >
                    {{ materials.length && acceptsMaterial ? '仅本轮材料' : '不带笔记' }}
                  </option>
                </select></label
              >
            </div>
            <div v-if="job === 'weekly' && !project" class="ai-report-period">
              <select v-model="reportChoice" aria-label="复盘周期" @change="setDates">
                <option value="today">今天</option>
                <option value="week">本周至今</option>
                <option value="seven">近七天</option>
                <option value="month">本月至今</option>
                <option value="custom">指定日期</option>
              </select>
              <template v-if="reportChoice === 'custom'">
                <input
                  type="date"
                  aria-label="复盘开始日期"
                  required
                  v-model="reportWindow.first"
                  :max="reportWindow.last"
                />
                <input
                  type="date"
                  aria-label="复盘截止日期"
                  required
                  v-model="reportWindow.last"
                  :min="reportWindow.first"
                />
              </template>
              <small v-else>{{ reportWindow.first }} 至 {{ reportWindow.last }}</small>
            </div>
            <div class="ai-material-tags ai-picked-tasks" v-if="includeTasks && taskPicks.length">
              <button
                type="button"
                v-for="v in taskPicks"
                :key="v.id"
                :aria-label="'移除任务 ' + v.title"
                @click="selectTasks(taskPicks.filter((p) => p.id !== v.id))"
              >
                {{ v.title }} ×
              </button>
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
            <div class="ai-input-line">
              <textarea
                ref="inputBox"
                v-model="question"
                required
                maxlength="4000"
                rows="1"
                aria-label="向 AI 提问"
                :placeholder="
                  docked
                    ? turns.length
                      ? '继续提问…'
                      : '结合左侧资料提问…'
                    : turns.length
                      ? '继续追问，@ 添加笔记…'
                      : '输入问题，@ 指定笔记'
                "
                @keydown="mention"
                @keydown.ctrl.enter.prevent="!$event.isComposing && question.trim() && check()"
                @keydown.meta.enter.prevent="!$event.isComposing && question.trim() && check()"
              />
              <button
                v-if="awayFromLatest"
                type="button"
                class="ai-tail"
                title="回到最新回答"
                aria-label="回到最新回答"
                @click="scroll()"
              >
                <Icon name="arrow-up" :size="16" />
              </button>
            </div>
            <div class="ai-line ai-flags" v-show="!compact">
              <label class="ai-check"
                ><input
                  type="checkbox"
                  v-model="includeTasks"
                  @change="!includeTasks && (includeFocus = false)"
                />{{ taskPicks.length ? '指定任务 · ' + taskPicks.length : 'To Doo' }}</label
              >
              <button
                type="button"
                class="ai-link"
                v-if="offerTaskSelection"
                @click="pickingTasks = true"
              >
                选择任务
              </button>
              <label
                class="ai-check"
                v-if="
                  includeTasks &&
                  !taskPicks.length &&
                  (project || job === 'weekly' || job === 'plan')
                "
                ><input type="checkbox" v-model="includeFocus" />已结束专注时长</label
              >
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
            <button
              type="button"
              v-if="simpleComposer"
              class="ai-more"
              :aria-expanded="toolsOpen"
              :aria-label="toolsOpen ? '收起资料与选项' : '展开资料与选项'"
              :title="toolsOpen ? '收起资料与选项' : '添加文件、摘录或选择其他选项'"
              @click="toggleOptions"
            >
              <Icon :name="toolsOpen ? 'close' : 'clip'" :size="18" /><i
                v-if="compact && filesReady && !materials.length"
              />
            </button>
            <label
              class="ai-choice ai-model"
              :title="'回答模型 · ' + (nextModel?.label || '请选择模型')"
            >
              <span
                ><span
                  v-if="connectionName && connectionName !== modelName"
                  class="ai-connection-name"
                  >{{ connectionName }} · </span
                >{{ modelName }}</span
              ><Icon name="down" :size="13" />
              <select aria-label="回答模型" v-model="model">
                <option v-for="m in available" :key="m.value" :value="m.value">
                  {{ m.label }}{{ m.vision ? ' · 视觉' : '' }}
                </option>
              </select></label
            >
            <button
              class="ai-submit"
              type="submit"
              aria-label="预览发送内容"
              title="预览发送内容 · Ctrl / ⌘ + Enter"
              :aria-busy="pending"
              :disabled="
                busy ||
                !nextModel ||
                (!compare && (!question.trim() || (scope === 'folder' && !dir)))
              "
            >
              <Icon v-if="pending" name="refresh" :size="16" /><span>{{
                pending ? '准备中' : '预览'
              }}</span
              ><Icon v-if="!pending" name="forward" :size="14" />
            </button>
          </div>
        </template>
      </form>
    </footer>
  </aside>
</template>
