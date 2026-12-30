<script setup lang="ts">
import PageState from '../components/PageState.vue';
import ProjectPrompt from './ProjectPrompt.vue';
import ProjectOverview from './ProjectOverview.vue';
import { projectPortfolio } from './project-portfolio';
import { api, ApiError } from '../api';
import { projectPeriod, type ProjectFocus, type AiLaunch } from '../../../shared/ai-contracts';
import { ref, computed, watch, onMounted, nextTick, onBeforeUnmount } from 'vue';
import { pageMemory } from './page-memory';
import type { Studio } from '../../../shared/studio';
import type { TreeEntry } from '../../../shared/contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { uuid, download } from './browser';
import { calendarLinks, projectAgenda, projectTaskIds } from './project-agenda';
const props = defineProps<{
  data: Studio;
  scope?: string;
  entries: TreeEntry[];
  todo?: ToDooSnapshot;
  selected?: string;
  dayPending?: boolean;
  today?: string;
  version?: number;
  dirty?: boolean;
  saving?: boolean;
}>();
const emit = defineEmits<{
  ask: [input: AiLaunch];
  save: [];
  updated: [id: string];
  open: [id: string];
  task: [id: string, occurrence?: string];
  list: [id: string];
  calendar: [date: string];
  date: [date: string];
  select: [id: string, replace?: boolean];
  file: [id: string];
}>();
const templates = [
  {
    label: '项目问答',
    job: 'ask',
    period: 'all',
    text: '请汇总当前进展、风险和下一步行动，逐条注明来源。',
  },
  {
    label: '工作日报',
    job: 'ask',
    period: 'day',
    text: '按指定自然日生成日报，区分完成事项、阻塞、下一步。每项列出资料编号。',
  },
  {
    label: '工作周报',
    job: 'ask',
    period: 'week',
    text: '按指定自然周生成周报，整理本周完成事项、进度和下周安排。每项列出资料编号。',
  },
  {
    label: '工作月报',
    job: 'ask',
    period: 'month',
    text: '按指定自然月生成月报，列出本月成果、未完成事项和下月计划。每项列出资料编号。',
  },
  {
    label: '知识审查',
    job: 'review',
    period: 'all',
    text: '找出重复、矛盾和过期的内容，给出带出处的合并与更新建议。',
  },
  {
    label: '整理标题与标签',
    job: 'organize',
    period: 'all',
    text: '逐篇提供可核对的标题、标签、归档目录及相关资料建议。',
  },
  {
    label: '会议纪要与决策',
    job: 'tasks',
    period: 'all',
    text: '依据所选会议记录整理要点、决策、明确待办及截止日期。',
  },
] as const;
const templateIndex = ref(0),
  template = computed(() => templates[templateIndex.value]);
const question = ref<string>(templates[0].text),
  chosen = ref<string[]>([]),
  includeTasks = ref(true),
  includeJournal = ref(false),
  sourceFilter = ref('');
const zone = computed(
  () => props.todo?.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
);
const formatter = computed(() => new Intl.DateTimeFormat('sv-SE', { timeZone: zone.value }));
const day = (at: string) => {
  const value = new Date(at);
  return Number.isFinite(value.valueOf()) ? formatter.value.format(value) : '';
};
const date = ref(formatter.value.format(new Date()));
const focus = computed<ProjectFocus>(() => ({
  id: project.value.id,
  date: date.value,
  period: template.value.period,
  journal: includeJournal.value,
  timeZone: zone.value,
}));
const range = computed(() => projectPeriod(focus.value));
const inRange = (at: string) => !range.value || (at >= range.value.first && at <= range.value.last);
const current = ref(props.selected || ''),
  text = ref(''),
  search = ref('');
type Project = Studio['projects'][number];
const visibleStatus = ref<'日常' | '进行中' | '已完成' | '已归档'>('日常');
const projectQuery = ref('');
const status = (p: Project) => (p.archivedAt ? '已归档' : p.completedAt ? '已完成' : '进行中');
const project = computed(
  () =>
    props.data.projects.find((p) => p.id === current.value) ||
    props.data.projects.find((p) => !p.archivedAt) ||
    props.data.projects[0],
);
const unavailable = computed(() => !!current.value && current.value !== project.value?.id);
const choices = computed(() =>
  props.data.projects.filter(
    (p) =>
      (visibleStatus.value === '日常' ? !p.archivedAt : status(p) === visibleStatus.value) &&
      p.name.toLocaleLowerCase().includes(projectQuery.value.trim().toLocaleLowerCase()),
  ),
);
const appointmentDay = ref('');
const panes = ['概览', '资料', '行动', '日志', '助手'] as const;
type Pane = (typeof panes)[number];
const pane = ref<Pane>('概览');
const journalDay = ref('');
const logInput = ref<HTMLTextAreaElement>();
const projectLinks = ref<HTMLDetailsElement>();
const sectionNav = ref<HTMLElement>();
const editedLog = ref<{ at: string; previous: string }>();
const prompts = ref<Record<string, string>>({});
const cached = ref(false);
const lastLaunched = ref('');
let switching = false;
const currentId = computed(() => (unavailable.value ? undefined : project.value?.id));
const modal = ref<'create' | 'rename' | 'task'>();
const writing = ref(false);
const actionError = ref('');
const extraSummary = ref(false);
const projectFilters = ref(false);
const portfolioOpen = ref(false);
const portfolioVisited = ref(false);
function togglePortfolio() {
  portfolioVisited.value = true;
  portfolioOpen.value = !portfolioOpen.value;
}
function inspectProject(id: string, target: '概览' | '日志' | '行动', day?: string) {
  if (currentId.value !== id && !requestLeave()) return;
  const chosenProject = props.data.projects.find((p) => p.id === id);
  if (!chosenProject) return;
  projectQuery.value = '';
  visibleStatus.value = chosenProject.archivedAt ? '已归档' : '日常';
  current.value = id;
  portfolioOpen.value = false;
  if (target === '日志') journalDay.value = day || '';
  changePane(target);
  void nextTick(() => {
    const button = sectionNav.value?.querySelector<HTMLButtonElement>('button[aria-pressed=true]');
    button?.focus({ preventScroll: true });
    if (target === '日志') sectionNav.value?.scrollIntoView({ block: 'start' });
  });
}
const taskNotice = ref('');
const opener = ref<HTMLElement>();
const modalHasInput = ref(false);
function memory(id: string) {
  return pageMemory(props.scope, 'project', id);
}
function changePane(value: Pane, focusInput = false) {
  pane.value = value;
  if (currentId.value) pageMemory(props.scope, 'project-view', currentId.value).write(value);
  void nextTick(() => {
    if (focusInput) logInput.value?.focus();
    else if (sectionNav.value && sectionNav.value.getBoundingClientRect().top < 0)
      sectionNav.value.scrollIntoView({ block: 'start' });
  });
}
function revealLinks() {
  if (!projectLinks.value) return;
  projectLinks.value.open = true;
  projectLinks.value.scrollIntoView({ block: 'center' });
  projectLinks.value.querySelector('input')?.focus({ preventScroll: true });
}
const customQuestion = computed(() => question.value !== template.value.text);
const journalDirty = computed(() => !!editedLog.value || !!text.value.trim());
const changed = computed(() => journalDirty.value || Object.keys(prompts.value).length > 0);
function stash() {
  if (!currentId.value || switching) return;
  cached.value = memory(currentId.value).write(
    changed.value
      ? JSON.stringify({
          questions: prompts.value,
          template: templateIndex.value,
          text: text.value,
          editedLog: editedLog.value,
        })
      : undefined,
  );
}
function requestLeave() {
  if (writing.value) return false;
  if (modal.value) {
    if (modalHasInput.value && !confirm('放弃本次表单输入？')) return false;
    closePrompt();
  }
  if (
    !changed.value ||
    (!journalDirty.value && lastLaunched.value === question.value && cached.value)
  )
    return true;
  return confirm(
    cached.value
      ? '项目问题或日志尚未提交，已在本标签页暂存。确认离开，稍后继续吗？'
      : '项目问题或日志尚未提交，无法暂存。仍要放弃并离开吗？',
  );
}
defineExpose({
  hasUnsavedChanges: () => changed.value || modalHasInput.value || writing.value,
  requestLeave,
});
function switchTemplate(e: Event) {
  const input = e.target as HTMLSelectElement;
  if (
    customQuestion.value &&
    !confirm(
      cached.value
        ? '自定义问题已暂存，切回此模板可以继续编辑。确认切换？'
        : '浏览器未能暂存，仍要切换模板吗？',
    )
  ) {
    input.value = String(templateIndex.value);
    return;
  }
  templateIndex.value = Number(input.value);
}
function resetQuestion() {
  if (!confirm('清除此模板的自定义问题并恢复默认提示？')) return;
  question.value = template.value.text;
}
watch(
  question,
  (next) => {
    if (switching) return;
    if (next === template.value.text) delete prompts.value[templateIndex.value];
    else prompts.value[templateIndex.value] = next;
    lastLaunched.value = '';
    stash();
  },
  { flush: 'sync' },
);
watch([text, editedLog], stash, { flush: 'sync' });
function selectProject(e: Event) {
  const input = e.target as HTMLSelectElement;
  if (requestLeave()) current.value = input.value;
  else input.value = project.value.id;
}
const schedule = computed(() => calendarLinks(props.todo));
const agenda = computed(() => projectAgenda(project.value, props.todo, schedule.value));
const selectedCalendar = computed({
  get: () => project.value?.calendar || [],
  set: (value: string[]) => {
    if (project.value) project.value.calendar = value;
  },
});
const calendarByKey = computed(() => new Map(schedule.value.map((e) => [e.key, e])));
function calendarLabel(key: string) {
  const item = calendarByKey.value.get(key);
  return item ? item.date + ' ' + item.time + ' · ' + item.title : '日程暂不可用';
}
function unassign(key: string) {
  selectedCalendar.value = selectedCalendar.value.filter((v) => v !== key);
  emit('save');
}
onMounted(() => {
  if (!props.selected && project.value) emit('select', project.value.id, true);
});
watch(
  () => props.selected,
  (id) => {
    current.value = id || '';
  },
);
watch(current, (id) => {
  if (id && id !== props.selected) emit('select', id);
});
const notes = computed(() => props.entries.filter((e) => e.type === 'note' && e.id));
const files = computed(() => props.entries.filter((e) => e.type === 'office' || e.type === 'file'));
const projectNotes = computed(() =>
  notes.value.filter((n) => project.value?.notes.includes(n.id!)),
);
const projectFiles = computed(() =>
  files.value.filter((f) => project.value?.files.includes(f.path)),
);
const candidates = computed(() =>
  [
    ...projectNotes.value.filter((n) => !n.documentType || n.documentType === 'markdown'),
    ...projectFiles.value.filter(
      (f) => template.value.job !== 'organize' && f.type === 'office' && f.id?.startsWith('file-'),
    ),
  ].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')),
);
const canAsk = computed(
  () =>
    !!question.value.trim() &&
    !!date.value &&
    chosen.value.length <= 8 &&
    (chosen.value.length ||
      (((includeTasks.value && project.value.tasks.length) ||
        (includeJournal.value && project.value.journal.length)) &&
        template.value.job === 'ask')),
);
watch(
  currentId,
  (id) => {
    switching = true;
    prompts.value = {};
    editedLog.value = undefined;
    text.value = '';
    templateIndex.value = 0;
    cached.value = false;
    pane.value = '概览';
    lastLaunched.value = '';
    if (id) {
      const prior = pageMemory(props.scope, 'project-view', id).read() as Pane;
      pane.value = panes.includes(prior) ? prior : '概览';
      const stored = memory(id).read();
      if (stored)
        try {
          const record = JSON.parse(stored);
          templates.forEach((_, i) => {
            if (typeof record?.questions?.[i] === 'string')
              prompts.value[i] = record.questions[i].slice(0, 4000);
          });
          if (Number.isInteger(record?.template) && templates[record.template])
            templateIndex.value = record.template;
          if (typeof record?.text === 'string') text.value = record.text.slice(0, 16384);
          if (
            typeof record.editedLog?.at === 'string' &&
            typeof record.editedLog?.previous === 'string'
          )
            editedLog.value = { at: record.editedLog.at, previous: record.editedLog.previous };
          cached.value = true;
        } catch {
          /* ignore a malformed tab draft */
        }
    }
    journalDay.value = '';
    extraSummary.value = false;
    taskNotice.value = '';
    search.value = '';
    sourceFilter.value = '';
    includeJournal.value = false;
    includeTasks.value = template.value.job === 'ask';
    question.value = prompts.value[templateIndex.value] ?? template.value.text;
    chosen.value = candidates.value.slice(0, 8).map((e) => e.id!);
    switching = false;
  },
  { immediate: true, flush: 'sync' },
);
watch(
  templateIndex,
  () => {
    if (switching) return;
    question.value = prompts.value[templateIndex.value] ?? template.value.text;
    includeTasks.value = template.value.job === 'ask';
    includeJournal.value = false;
    stash();
  },
  { flush: 'sync' },
);
watch(candidates, (next, old) => {
  const ids = new Set(next.map((n) => n.id!));
  chosen.value = chosen.value.filter((id) => ids.has(id));
  const previous = new Set(old.map((n) => n.id));
  for (const e of next)
    if (!previous.has(e.id) && chosen.value.length < 8 && !chosen.value.includes(e.id!))
      chosen.value.push(e.id!);
});
function launch() {
  if (!canAsk.value) return;
  lastLaunched.value = question.value;
  emit('ask', {
    job: template.value.job,
    question: question.value.trim(),
    project: { ...focus.value },
    noteIds: chosen.value.slice(),
    includeTasks: includeTasks.value,
    meeting: template.value.job === 'tasks',
  });
}
function openFile(file: TreeEntry) {
  if (file.type === 'office' && file.id) {
    emit('file', file.id);
    return;
  }
  const a = document.createElement('a');
  a.download = file.name;
  a.href = '/api/library-files/download?' + new URLSearchParams({ path: file.path });
  a.click();
}
const linkedLists = computed({
  get: () => project.value?.listIds ?? [],
  set: (ids: string[]) => {
    if (project.value) project.value.listIds = ids;
  },
});
const taskIds = computed(() => projectTaskIds(project.value, props.todo?.tasks));
const tasks = computed(
  () =>
    props.todo?.tasks.filter((t) => taskIds.value.has(t.id) && !t.archivedAt && !t.deletedAt) || [],
);
const taskLists = computed(() => {
  const ids = new Set(
    tasks.value.filter((t) => !t.deletedAt && !t.archivedAt).map((t) => t.listId),
  );
  for (const id of linkedLists.value) ids.add(id);
  return (
    props.todo?.lists.filter((list) => ids.has(list.id) && !list.deletedAt && !list.archivedAt) ||
    []
  );
});
const periods = computed(
  () =>
    props.todo?.occurrences.filter(
      (o) =>
        !o.deletedAt && !['cancelled', 'skipped'].includes(o.status) && taskIds.value.has(o.taskId),
    ) || [],
);
const done = computed(() => periods.value.filter((o) => o.status === 'done'));
const showSelected = ref(false);
const progress = computed(() =>
  periods.value.length ? Math.round((100 * done.value.length) / periods.value.length) : 0,
);
const upcoming = computed(() =>
  agenda.value.appointments.filter((e) => e.date >= (props.today ?? day(new Date().toISOString()))),
);
const nextAction = computed(() => {
  if (!project.value) return;
  return projectPortfolio([project.value], [], props.todo, new Date())[0]?.next;
});
function matches(title: string, selected: boolean) {
  return (
    (!showSelected.value || selected) &&
    title.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase())
  );
}
const logNotes = computed(
  () => new Set(project.value?.journal.flatMap((row) => (row.noteId ? [row.noteId] : []))),
);
function detachLog(noteId: string) {
  const target = project.value;
  if (!target || !confirm('解除这条日志和项目的关联？Markdown 原文仍保存在知识库。')) return;
  target.journal = target.journal.filter((row) => row.noteId !== noteId);
  target.notes = target.notes.filter((id) => id !== noteId);
  emit('save');
}
const logs = computed(() => {
  const lines: { at: string; text: string; noteId?: string; manual?: boolean }[] =
    project.value.journal.map((item) => ({ ...item, manual: !item.noteId }));
  for (const note of notes.value)
    if (project.value.notes.includes(note.id!) && note.updatedAt && !logNotes.value.has(note.id!))
      lines.push({ at: note.updatedAt, text: '更新 · ' + note.name });
  for (const o of done.value)
    if (o.completedAt)
      lines.push({
        at: o.completedAt,
        text: '完成 · ' + tasks.value.find((t) => t.id === o.taskId)?.title + ' ' + o.resultSummary,
      });
  for (const f of props.todo?.focusSessions || [])
    if (f.status === 'finished' && periods.value.some((o) => o.id === f.occurrenceId))
      lines.push({ at: f.updatedAt, text: '专注 · ' + (f.taskTitle || f.topicName || '') });
  return lines.sort((a, b) => b.at.localeCompare(a.at));
});
function openPrompt(mode: NonNullable<typeof modal.value>) {
  if (mode === 'create' && !requestLeave()) return;
  opener.value = document.activeElement as HTMLElement;
  actionError.value = '';
  modalHasInput.value = false;
  modal.value = mode;
}
function closePrompt() {
  modal.value = undefined;
  modalHasInput.value = false;
  nextTick(() => {
    if (opener.value?.isConnected) opener.value.focus({ preventScroll: true });
    else sectionNav.value?.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus();
  });
}
function saveEntry(name: string) {
  if (modal.value === 'task') return void createTask(name);
  if (modal.value === 'rename') {
    project.value.name = name;
    closePrompt();
    emit('save');
    return;
  }
  const p = { id: uuid(), name, notes: [], tasks: [], files: [], journal: [] };
  visibleStatus.value = '日常';
  projectQuery.value = '';
  props.data.projects.unshift(p);
  current.value = p.id;
  closePrompt();
  emit('save');
}
type TaskReceipt = {
  requestId: string;
  datasetId: string;
  listId?: string;
  title: string;
  taskId?: string;
};
const receipt = ref<TaskReceipt>();
const taskMemory = computed(() => pageMemory(props.scope, 'project-task', currentId.value));
watch(
  currentId,
  () => {
    receipt.value = undefined;
    try {
      const stored = JSON.parse(taskMemory.value.read() || 'null');
      if (
        stored &&
        typeof stored.title === 'string' &&
        typeof stored.requestId === 'string' &&
        typeof stored.datasetId === 'string' &&
        (!stored.taskId || typeof stored.taskId === 'string')
      )
        receipt.value = stored;
    } catch {
      /* Invalid session data is not a request. */
    }
  },
  { immediate: true },
);
function clearReceipt() {
  receipt.value = undefined;
  taskMemory.value.write();
}
const linked = computed(
  () => !!receipt.value?.taskId && !!project.value?.tasks.includes(receipt.value.taskId),
);
watch(
  [linked, () => props.version, () => props.saving, () => props.dirty],
  () => {
    if (!linked.value || props.dirty || props.saving) return;
    taskNotice.value = '已创建并关联任务「' + receipt.value!.title + '」';
    clearReceipt();
  },
  { immediate: true, flush: 'post' },
);
let disposed = false;
onBeforeUnmount(() => {
  disposed = true;
});
async function createTask(title: string) {
  const target = currentId.value;
  if (writing.value) return;
  if (!target || !props.todo || props.dirty || props.saving) {
    actionError.value = '请等待项目保存完成，并确认任务已载入。';
    return;
  }
  const request: TaskReceipt = receipt.value || {
    requestId: uuid(),
    title,
    listId: linkedLists.value.length === 1 ? linkedLists.value[0] : undefined,
    datasetId: props.todo.datasetId,
  };
  const storage = taskMemory.value;
  if (request.datasetId !== props.todo.datasetId) {
    actionError.value = 'To Doo 数据集已切换，请先核对原任务。';
    return;
  }
  if (project.value.tasks.length >= 1000) {
    actionError.value = '项目已关联 1000 项任务，请先解除部分关联。';
    return;
  }
  const replay = !!receipt.value;
  writing.value = true;
  actionError.value = '';
  try {
    // Save the original request before sending. On an uncertain write only replay this request.
    if (!request.taskId) {
      storage.write(JSON.stringify(request));
      const response = await api<{ ids: string[] }>('/api/to-doo/commands', 'POST', {
        action: 'create_task',
        payload: { title: request.title, ...(request.listId ? { listId: request.listId } : {}) },
        requestId: request.requestId,
      });
      if (!response.ids[0]) throw Error('创建结果尚待核对。');
      request.taskId = response.ids[0];
      storage.write(JSON.stringify(request));
      window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    }
    if (disposed || currentId.value !== target) return;
    receipt.value = request;
    if (props.todo.datasetId !== request.datasetId) throw Error('数据集已切换，请核对原任务。');
    if (!project.value.tasks.includes(request.taskId)) project.value.tasks.push(request.taskId);
    emit('save');
    closePrompt();
    changePane('行动');
  } catch (e) {
    if (
      !replay &&
      e instanceof ApiError &&
      e.status >= 400 &&
      e.status < 500 &&
      ![408, 409].includes(e.status)
    ) {
      storage.write();
    } else if (!disposed && currentId.value === target) {
      receipt.value = request;
    }
    actionError.value = (e as Error).message;
  } finally {
    writing.value = false;
  }
}
function complete() {
  const p = project.value;
  if (p.completedAt) delete p.completedAt;
  else {
    if (!confirm('将项目标为完成？关联的任务和日程保持原状态。')) return;
    p.completedAt = new Date().toISOString();
  }
  visibleStatus.value = '日常';
  emit('save');
}
function archive() {
  const p = project.value;
  if (p.archivedAt) delete p.archivedAt;
  else {
    if (!confirm('归档后从日常选择中隐藏，原有链接及关联全部保留。确认归档？')) return;
    p.archivedAt = new Date().toISOString();
  }
  visibleStatus.value = p.archivedAt ? '已归档' : '日常';
  emit('save');
}
const visibleLogs = computed(() =>
  journalDay.value ? logs.value.filter((l) => day(l.at) === journalDay.value) : logs.value,
);
function cancelLog() {
  if (!confirm('放弃本次日志输入？')) return;
  editedLog.value = undefined;
  text.value = '';
}
function editLog(l: { at: string; text: string }) {
  if (journalDirty.value && !confirm('放弃上次尚未提交的日志输入，编辑这条记录？')) return;
  editedLog.value = { at: l.at, previous: l.text };
  text.value = l.text;
  changePane('日志', true);
}
type RecordRequest = {
  requestId: string;
  title: string;
  markdown: string;
  sourceUrl: '';
  at: string;
  kind: '工作日志' | '项目复盘';
  noteId?: string;
};
const pendingRecord = ref<RecordRequest>();
const recordError = ref('');
const recordMemory = computed(() => pageMemory(props.scope, 'project-markdown', currentId.value));
watch(
  currentId,
  () => {
    pendingRecord.value = undefined;
    recordError.value = '';
    try {
      const saved = JSON.parse(recordMemory.value.read() || 'null');
      if (
        saved &&
        typeof saved.requestId === 'string' &&
        typeof saved.at === 'string' &&
        typeof saved.markdown === 'string' &&
        typeof saved.title === 'string' &&
        ['工作日志', '项目复盘'].includes(saved.kind)
      )
        pendingRecord.value = saved;
    } catch {
      /* A malformed draft must never trigger a write. */
    }
  },
  { immediate: true },
);
function clearRecord() {
  recordMemory.value.write();
  pendingRecord.value = undefined;
  recordError.value = '';
}
watch(
  [pendingRecord, writing, () => props.version, () => props.saving, () => props.dirty],
  () => {
    const id = pendingRecord.value?.noteId;
    if (
      id &&
      !writing.value &&
      !props.saving &&
      !props.dirty &&
      project.value?.journal.some((row) => row.noteId === id)
    )
      clearRecord();
  },
  { immediate: true },
);
async function saveRecord(kind: RecordRequest['kind'], markdown: string) {
  if (writing.value || props.dirty || props.saving || !currentId.value) return;
  const id = currentId.value;
  const p = project.value;
  if (p.notes.length >= 1000 || p.journal.length >= 500) {
    recordError.value = '项目关联或日志已满，请先整理。';
    return;
  }
  const memory = recordMemory.value;
  const at = new Date().toISOString();
  const request: RecordRequest = pendingRecord.value || {
    requestId: uuid(),
    at,
    title: p.name + ' · ' + kind + ' ' + day(at),
    markdown,
    kind,
    sourceUrl: '',
  };
  pendingRecord.value = request;
  memory.write(JSON.stringify(request));
  writing.value = true;
  recordError.value = '';
  try {
    if (!request.noteId) {
      const note = await api<{ id: string }>('/api/web-capture/save', 'POST', {
        requestId: request.requestId,
        title: request.title,
        sourceUrl: '',
        markdown: request.markdown,
      });
      if (!note.id) throw Error('未收到笔记编号');
      request.noteId = note.id;
      memory.write(JSON.stringify(request));
    }
    if (disposed || currentId.value !== id || p !== project.value) return;
    const noteId = request.noteId;
    if (!p.notes.includes(noteId)) p.notes.push(noteId);
    if (!p.journal.some((row) => row.noteId === noteId))
      p.journal.unshift({ at: request.at, text: request.title, noteId });
    if (kind === '工作日志' && text.value.trim() === markdown) text.value = '';
    taskNotice.value = '已保存到 00-Inbox，可从项目日志打开原文。';
    journalDay.value = '';
    pendingRecord.value = { ...request };
    emit('save');
    emit('updated', noteId);
  } catch (e) {
    if (e instanceof ApiError && [400, 413, 422].includes(e.status)) clearRecord();
    recordError.value = String(e);
  } finally {
    writing.value = false;
  }
}
function log() {
  const content = text.value.trim();
  if (!content) return;
  const journal = project.value.journal;
  const editing = editedLog.value;
  if (editing) {
    const matches = journal.filter(
      (item) => item.at === editing.at && item.text === editing.previous,
    );
    if (matches.length !== 1) {
      alert('日志已变化或存在相同记录，请复制当前输入后重新核对。');
      return;
    }
    matches[0].text = content;
  } else {
    void saveRecord('工作日志', content);
    return;
  }
  editedLog.value = undefined;
  text.value = '';
  emit('save');
}
const rangeLogs = computed(() => logs.value.filter((l) => inRange(day(l.at))));
const dateTitle = computed(() =>
  range.value ? range.value.first + ' 至 ' + range.value.last : '全部日期',
);
function exportPeriod() {
  const p = project.value;
  const lines = [
    '# ' + p.name + ' · ' + template.value.label,
    dateTitle.value + ' · ' + zone.value,
    '',
    '## 本期记录',
    ...rangeLogs.value.map((log) => '- ' + day(log.at) + ' · ' + log.text),
    '',
    '## 本期计划与待办',
  ];
  for (const o of periods.value) {
    if (o.completedAt || ![o.due?.date, o.scheduledDate].some((d) => d && inRange(d))) continue;
    lines.push(
      '- [ ] ' +
        (o.titleOverride || tasks.value.find((t) => t.id === o.taskId)?.title || o.taskId) +
        ' · ' +
        [o.scheduledDate, o.due?.date].filter(Boolean).join(' / '),
    );
  }
  lines.push(
    '',
    '## 本期日程',
    ...agenda.value.appointments
      .filter((e) => inRange(e.date))
      .map((e) => '- ' + calendarLabel(e.key)),
    '',
    '## 参考资料',
    ...candidates.value.filter((e) => chosen.value.includes(e.id!)).map((e) => '- ' + e.path),
  );
  if (props.todo?.page.truncated) lines.push('', '任务、专注仅统计当前已载入的记录。');
  download(
    new Blob([lines.join('\n')], { type: 'text/markdown' }),
    p.name + '-' + date.value + '-' + template.value.label + '.md',
  );
}
function review(store: boolean) {
  const p = project.value;
  function sourceLink(path: string) {
    const parts = path.split('/');
    const target = (parts[0] === '00-Inbox' ? parts.slice(1) : ['..', ...parts])
      .map((part) => encodeURIComponent(part).replaceAll('(', '%28').replaceAll(')', '%29'))
      .join('/');
    return '[' + path.replace(/[\\\[\]]/g, '\\$&') + '](' + target + ')';
  }
  const lines = [
    '# ' + p.name + ' · 项目复盘',
    '',
    '## 任务进度',
    done.value.length + ' / ' + periods.value.length + ' 期已完成',
    ...periods.value.map(
      (o) =>
        '- [' +
        (o.status === 'done' ? 'x' : ' ') +
        '] ' +
        (tasks.value.find((t) => t.id === o.taskId)?.title || o.taskId) +
        ' ' +
        o.blockedReason,
    ),
    '',
    '## 项目日程',
    ...agenda.value.appointments.map((e) => '- ' + calendarLabel(e.key)),
    '',
    '## 资料',
    ...notes.value
      .filter((n) => p.notes.includes(n.id!))
      .map((n) => '- ' + (store ? sourceLink(n.path) : n.path)),
    ...p.files.map((s) => '- ' + (store ? sourceLink(s) : s)),
    '',
    '## 工作记录',
    ...logs.value.map((l) => '- ' + l.at.slice(0, 10) + ' ' + l.text),
  ];
  if (store) return saveRecord('项目复盘', lines.slice(1).join('\n').trim());
  download(new Blob([lines.join('\n')], { type: 'text/markdown' }), p.name + '-复盘.md');
}
</script>
<template>
  <div class="project-view">
    <ProjectPrompt
      v-if="modal"
      :mode="modal"
      :project="project"
      :projects="data.projects"
      :pending="modal === 'task' ? receipt : undefined"
      :busy="writing"
      :error="actionError"
      @submit="saveEntry"
      @close="closePrompt"
      @dirty="modalHasInput = $event"
      @discard="
        clearReceipt();
        closePrompt();
      "
    />
    <div
      v-if="(project || unavailable) && !portfolioOpen"
      class="line project-picker"
      :class="{ filtering: projectFilters }"
    >
      <button class="accent" @click="openPrompt('create')">新建项目</button>
      <button v-if="project" class="portfolio-toggle" @click="togglePortfolio">跨项目总览</button>
      <button
        v-if="project"
        class="picker-options"
        :aria-expanded="projectFilters"
        @click="projectFilters = !projectFilters"
      >
        {{ projectFilters ? '收起' : projectQuery || visibleStatus !== '日常' ? '已筛选' : '筛选' }}
      </button>
      <input
        v-if="project"
        v-model="projectQuery"
        type="search"
        placeholder="搜索项目"
        aria-label="搜索项目"
      />
      <select v-if="project" v-model="visibleStatus" aria-label="项目范围">
        <option>日常</option>
        <option>进行中</option>
        <option>已完成</option>
        <option>已归档</option>
      </select>
      <select
        v-if="project"
        aria-label="项目"
        :value="unavailable ? '' : project.id"
        @change="selectProject"
      >
        <option v-if="unavailable" value="" disabled>重新选择项目</option>
        <option v-if="!unavailable && !choices.includes(project)" :value="project.id" disabled>
          {{ project.name }} · 当前
        </option>
        <option v-for="p in choices" :key="p.id" :value="p.id">
          {{ p.name }}{{ status(p) === '进行中' ? '' : ' · ' + status(p) }}
        </option>
      </select>
      <span class="hint" v-if="project && !choices.length">当前范围没有匹配项目</span>
    </div>
    <template v-if="portfolioOpen">
      <div class="ui-section-heading">
        <h3 class="section-title">跨项目总览</h3>
        <button class="quiet" @click="togglePortfolio">返回项目</button>
      </div>
    </template>
    <PageState
      v-else-if="unavailable"
      role="status"
      icon="folder"
      title="项目已不存在或无权访问"
      description="请核对当前资料库，或重新选择项目。"
    />
    <PageState
      v-else-if="!project"
      icon="folder"
      title="创建第一个项目"
      description="把笔记、任务和日程放在一起，跟进项目进度并记录工作日志。"
    >
      <button class="accent" @click="openPrompt('create')">新建项目</button>
    </PageState>
    <template v-else>
      <section
        class="project-summary ui-panel"
        aria-label="项目概览"
        :class="{ expanded: extraSummary }"
      >
        <div class="project-status">
          <h3>{{ project.name }}</h3>
          <span class="project-state">{{ status(project) }}</span>
          <div class="ui-section-heading">
            <span>已完成 {{ done.length }} / {{ periods.length }} 期</span>
            <strong v-if="periods.length">{{ progress }}%</strong>
          </div>
          <progress
            v-if="periods.length"
            :value="done.length"
            :max="periods.length"
            aria-label="项目进度"
          />
        </div>
        <div class="project-next">
          <span class="hint">下一步</span>
          <button
            v-if="nextAction"
            class="project-link"
            @click="emit('task', nextAction.task, nextAction.occurrence)"
          >
            {{ nextAction.title }}
          </button>
          <p v-else>{{ periods.length ? '已载入的执行期均已完成' : '关联任务后查看下一步' }}</p>
        </div>
        <button
          class="quiet project-summary-toggle"
          :aria-expanded="extraSummary"
          @click="extraSummary = !extraSummary"
        >
          {{ extraSummary ? '收起概览' : '查看进度与日程' }}
        </button>
        <div class="project-schedule">
          <span class="hint">今天及后续日程</span>
          <button
            v-if="upcoming.length"
            class="project-link"
            @click="emit('calendar', upcoming[0].date)"
          >
            {{ calendarLabel(upcoming[0].key) }}
          </button>
          <p v-else>暂无后续安排</p>
        </div>
      </section>
      <div class="project-actions ui-toolbar">
        <button
          v-if="!receipt"
          class="accent"
          :disabled="!todo || saving || dirty"
          @click="openPrompt('task')"
        >
          新建关联任务
        </button>
        <button class="accent" @click="changePane('日志', true)">写进展</button>
        <button @click="revealLinks">关联资料</button>
        <details class="project-management">
          <summary>项目管理</summary>
          <div class="ui-toolbar">
            <button @click="openPrompt('rename')">重命名项目</button>
            <button :disabled="writing || saving || dirty || !!pendingRecord" @click="review(true)">
              保存复盘笔记
            </button>
            <button @click="review(false)">导出项目复盘</button>
            <button @click="complete">
              {{ project.completedAt ? '重新开启项目' : '完成项目' }}
            </button>
            <button @click="archive">{{ project.archivedAt ? '恢复项目' : '归档项目' }}</button>
          </div>
        </details>
      </div>
      <p v-if="recordError" role="alert">{{ recordError }}</p>
      <div v-if="pendingRecord" class="project-pending" role="status">
        {{ pendingRecord.noteId ? '原文已保存，待确认关联。' : '笔记创建结果待核对。' }}
        <button
          :disabled="writing || dirty || saving"
          @click="saveRecord(pendingRecord.kind, pendingRecord.markdown)"
        >
          核对原笔记请求
        </button>
        <button :disabled="writing || saving" @click="clearRecord">停止核对</button>
      </div>
      <div v-if="receipt" class="project-pending" role="status">
        <span
          >「{{ receipt.title }}」{{
            receipt.taskId ? '已在 To Doo 创建，项目关联待保存。' : '创建结果待核对。'
          }}</span
        >
        <button v-if="!linked" :disabled="!todo || saving || dirty" @click="openPrompt('task')">
          {{ receipt.taskId ? '继续关联' : '核对原请求' }}
        </button>
        <button v-if="receipt.taskId" @click="emit('task', receipt.taskId)">查看任务</button>
      </div>
      <p v-else-if="taskNotice" role="status">{{ taskNotice }}</p>
      <div v-if="changed" role="status" class="project-pending">
        {{ cached ? '本标签页有未提交的项目草稿。' : '草稿尚未提交，浏览器暂存不可用。' }}
        <button v-if="journalDirty" @click="changePane('日志', true)">继续日志</button>
        <button
          v-for="(_, key) in prompts"
          :key="key"
          @click="
            templateIndex = Number(key);
            changePane('助手');
          "
        >
          继续{{ templates[Number(key)].label }}
        </button>
      </div>
      <div class="project-tools">
        <details>
          <summary>嵌入笔记</summary>
          <p>将以下标记单独放在一行</p>
          <code v-text="'{{项目:' + project.id + '}}'"></code>
        </details>
        <details class="project-links" ref="projectLinks">
          <summary>关联资料和任务</summary>
          <div class="line">
            <input
              type="search"
              v-model="search"
              aria-label="查找项目关联"
              placeholder="按名称查找"
            />
            <label><input v-model="showSelected" type="checkbox" /> 仅看已选</label>
          </div>
          <div class="grid">
            <section>
              <h3>笔记与白板</h3>
              <label
                v-for="e in notes
                  .filter((e) => matches(e.path, project.notes.includes(e.id!)))
                  .slice(0, showSelected ? undefined : 100)"
                :key="e.id"
                ><input
                  type="checkbox"
                  v-model="project.notes"
                  :disabled="logNotes.has(e.id!)"
                  :value="e.id"
                  @change="emit('save')"
                />{{ e.path }}{{ logNotes.has(e.id!) ? ' · 在日志中管理' : '' }}</label
              >
            </section>
            <section>
              <h3>文件</h3>
              <label
                v-for="e in files
                  .filter((e) => matches(e.path, project.files.includes(e.path)))
                  .slice(0, showSelected ? undefined : 100)"
                :key="e.path"
                ><input
                  type="checkbox"
                  v-model="project.files"
                  :value="e.path"
                  @change="emit('save')"
                />{{ e.path }}</label
              >
            </section>
            <section>
              <h3>To Doo 清单</h3>
              <p>关联后自动汇总清单中的任务。解除关联不修改任务。</p>
              <label
                v-for="item in todo?.lists.filter(
                  (l) =>
                    !l.deletedAt && !l.archivedAt && matches(l.name, linkedLists.includes(l.id)),
                )"
                :key="item.id"
              >
                <input
                  type="checkbox"
                  v-model="linkedLists"
                  :value="item.id"
                  :disabled="!linkedLists.includes(item.id) && linkedLists.length >= 100"
                  @change="emit('save')"
                />{{ item.name }}
              </label>
              <button
                v-for="id in linkedLists.filter(
                  (id) => todo && !taskLists.some((item) => item.id === id),
                )"
                :key="id"
                @click="
                  linkedLists = linkedLists.filter((item) => item !== id);
                  emit('save');
                "
              >
                解除失效清单关联
              </button>
              <h3>单独关联的任务</h3>
              <label
                v-for="t in todo?.tasks
                  .filter((t) => matches(t.title, project.tasks.includes(t.id)))
                  .slice(0, showSelected ? undefined : 100)"
                :key="t.id"
                ><input
                  type="checkbox"
                  v-model="project.tasks"
                  :value="t.id"
                  @change="emit('save')"
                />{{ t.title }}</label
              >
            </section>
            <section>
              <h3>日程与时间块</h3>
              <p v-if="todo?.page">
                默认载入 {{ todo.page.from }} 至 {{ todo.page.to }} 的日程。可指定日期补充查找。
              </p>
              <div class="line">
                <input type="date" v-model="appointmentDay" aria-label="查找日程日期" />
                <button
                  :disabled="!appointmentDay || dayPending"
                  @click="emit('date', appointmentDay)"
                >
                  {{ dayPending ? '载入中…' : '查找当日日程' }}
                </button>
              </div>
              <p>已关联任务的时间块会随任务显示，也可单独选择其他日程。</p>
              <label
                v-for="item in schedule
                  .filter(
                    (e) =>
                      (!appointmentDay || e.date === appointmentDay) &&
                      matches(calendarLabel(e.key), selectedCalendar.includes(e.key)),
                  )
                  .slice(0, showSelected ? undefined : 100)"
                :key="item.key"
              >
                <input
                  type="checkbox"
                  v-model="selectedCalendar"
                  :value="item.key"
                  :disabled="
                    !selectedCalendar.includes(item.key) && selectedCalendar.length >= 1000
                  "
                  @change="emit('save')"
                />{{ calendarLabel(item.key) }}
              </label>
            </section>
          </div>
        </details>
      </div>
      <nav class="project-nav" ref="sectionNav" aria-label="项目分区">
        <button
          type="button"
          v-for="tab in panes"
          :key="tab"
          :aria-pressed="pane === tab"
          @click="changePane(tab)"
        >
          {{ tab }}
        </button>
      </nav>
      <div class="grid project-lanes" v-show="pane !== '助手' && pane !== '日志'">
        <section v-show="pane === '概览' || pane === '资料'" class="tile">
          <h3>资料</h3>
          <p v-if="!project.notes.length && !project.files.length">尚未关联笔记或文件</p>
          <button
            class="item"
            v-for="n in notes.filter((n) => project.notes.includes(n.id!))"
            :key="n.id"
            @click="emit('open', n.id!)"
          >
            {{ n.path }}
          </button>
          <button class="item" v-for="f in projectFiles" :key="f.path" @click="openFile(f)">
            {{ f.path }}
          </button>
          <p
            v-if="
              project.notes.length > projectNotes.length ||
              project.files.length > projectFiles.length
            "
            role="status"
          >
            部分项目资料已移动或暂不可访问，请核对关联。
          </p>
        </section>
        <section v-show="pane === '概览' || pane === '行动'" class="tile">
          <h3>任务 · {{ tasks.length }}</h3>
          <p v-if="linkedLists.length === 1">新建关联任务会加入所选清单。</p>
          <p v-if="!tasks.length">暂无关联任务</p>
          <div
            v-if="taskLists.length"
            class="line project-task-lists"
            role="group"
            aria-label="关联任务所属的 To Doo 清单"
          >
            <button v-for="list in taskLists" :key="list.id" @click="emit('list', list.id)">
              打开清单 · {{ list.name }}
            </button>
          </div>
          <button class="item" v-for="t in tasks" :key="t.id" @click="emit('task', t.id)">
            {{ t.title }}
            <small>{{
              agenda.rows
                .filter((r) => r.task === t.id)
                .map((r) => r.date)
                .join('、') || '暂无执行记录'
            }}</small>
          </button>
        </section>
        <section v-show="pane === '概览' || pane === '行动'" class="tile">
          <h3>项目日程</h3>
          <button
            class="item"
            v-for="item in agenda.appointments"
            :key="item.key"
            @click="emit('calendar', item.date)"
          >
            {{ calendarLabel(item.key) }}
          </button>
          <p v-if="!agenda.appointments.length">未载入关联日程</p>
          <p v-for="id in agenda.unavailable" :key="id">
            日程暂不可用 · {{ id }} <button @click="unassign(id)">解除关联</button>
          </p>
        </section>
      </div>
      <div
        class="project-bottom"
        v-show="pane === '概览' || pane === '助手' || pane === '日志'"
        :class="{ single: pane !== '概览' }"
      >
        <section v-show="pane === '概览' || pane === '助手'" class="tile">
          <h3>项目知识助手</h3>
          <p>仅检索本项目勾选的资料，发送前会核对来源。切换项目时不沿用上一个项目的问答。</p>
          <div class="line">
            <select aria-label="分析模板" :value="templateIndex" @change="switchTemplate">
              <option v-for="(item, i) in templates" :key="item.label" :value="i">
                {{ item.label }}
              </option>
            </select>
            <template v-if="template.period !== 'all'">
              <input type="date" v-model="date" aria-label="汇报日期" />
              <span>{{ dateTitle }} · {{ zone }}</span>
              <button :disabled="!range" @click="exportPeriod">下载本期工作记录</button>
            </template>
          </div>
          <details>
            <summary>参考资料 · 已选 {{ chosen.length }} / {{ candidates.length }}</summary>
            <p>最多 8 份普通笔记、PDF、Word、Excel 或演示文稿。整理标题与标签仅支持普通笔记。</p>
            <input v-model="sourceFilter" type="search" placeholder="筛选已关联资料" />
            <button @click="chosen = []">取消全选</button>
            <label
              v-for="e in candidates.filter((n) => n.path.includes(sourceFilter)).slice(0, 100)"
              :key="e.id"
            >
              <input
                type="checkbox"
                v-model="chosen"
                :value="e.id"
                :disabled="chosen.length >= 8 && !chosen.includes(e.id!)"
              />{{ e.path }}
            </label>
          </details>
          <div v-if="template.job === 'ask'" class="line">
            <label><input type="checkbox" v-model="includeTasks" />单独关联的任务与时间块</label>
            <label><input type="checkbox" v-model="includeJournal" />日志条目与旧日志正文</label>
          </div>
          <textarea
            v-model="question"
            aria-label="项目问题"
            rows="3"
            style="width: 100%"
            maxlength="4000"
          />
          <div class="line">
            <button class="accent" :disabled="!canAsk" @click="launch">预览项目问答</button>
            <button v-if="customQuestion" @click="resetQuestion">放弃问题草稿</button>
            <span v-if="!canAsk">请关联并选择可用资料，或勾选有记录的项目任务和日志。</span>
          </div>
        </section>
        <section v-show="pane === '概览' || pane === '日志'" class="tile">
          <div class="ui-section-heading">
            <h3>工作日志</h3>
            <label
              >日期 <input type="date" aria-label="按日志日期筛选" v-model="journalDay"
            /></label>
            <button v-if="journalDay" @click="journalDay = ''">全部日期</button>
          </div>
          <p>新日志与项目复盘保存为收集箱中的 Markdown 原文。原有日志仍可修改。</p>
          <form class="line" @submit.prevent="log">
            <textarea
              rows="3"
              ref="logInput"
              aria-label="工作日志内容"
              v-model="text"
              maxlength="16384"
              placeholder="记录进展、问题或经验"
              required
            ></textarea
            ><button
              class="accent"
              :disabled="!text.trim() || writing || !!pendingRecord || saving || dirty"
            >
              {{ editedLog ? '保存日志修改' : '添加日志' }}
            </button>
            <button v-if="journalDirty" type="button" @click="cancelLog">放弃输入</button>
          </form>
          <div v-for="(l, i) in visibleLogs" :key="l.at + '-' + i" class="project-log">
            <p>
              <time>{{ day(l.at) }}</time> {{ l.text }}
            </p>
            <template v-if="l.noteId">
              <button
                v-if="notes.some((item) => item.id === l.noteId)"
                @click="emit('open', l.noteId)"
              >
                打开原文
              </button>
              <small v-else>原文暂不可用</small>
              <button :disabled="writing || saving || dirty" @click="detachLog(l.noteId)">
                解除关联
              </button>
            </template>
            <button v-else-if="l.manual" @click="editLog(l)">编辑日志</button>
          </div>
          <p v-if="!visibleLogs.length">暂无工作记录</p>
        </section>
      </div>
    </template>
    <ProjectOverview
      v-if="portfolioVisited"
      v-show="portfolioOpen"
      :projects="data.projects"
      :entries="entries"
      :todo="todo"
      @inspect="inspectProject"
      @task="(id, occurrence) => emit('task', id, occurrence)"
    />
  </div>
</template>
<style scoped>
.project-view .project-actions {
  margin: 12px 0;
  flex-wrap: wrap;
  gap: 8px;
}
.project-view .picker-options,
.project-view .project-summary-toggle {
  display: none;
}
.project-view .project-management {
  margin: 0;
  padding: 6px 10px;
  color: var(--muted);
}
.project-management[open] {
  flex-basis: 100%;
}
.project-management .ui-toolbar {
  margin-top: 10px;
  flex-wrap: wrap;
}
.project-picker input[type='search'] {
  width: min(165px, 35%);
  min-width: 120px;
}
.project-picker select[aria-label='项目范围'] {
  flex: 0 1 110px;
}
.project-nav {
  display: flex;
  gap: 4px;
  padding: 8px 0;
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel);
  border-bottom: 1px solid var(--border);
  margin: 10px 0;
}
.project-view .project-nav button {
  flex: 0 1 84px;
  min-width: 0;
  border: 0;
  font-size: 14px;
  padding: 6px 2px;
}
.project-state {
  color: var(--blue);
  font-size: 13px;
}
.project-bottom.single {
  grid-template-columns: 1fr;
}
.project-bottom.single .tile {
  max-height: none;
}
.project-bottom form textarea {
  flex: 1 1 240px;
  min-width: 0;
  resize: vertical;
}
.project-log,
.project-pending {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  border-bottom: 1px solid var(--border);
  padding-block: 6px;
}
.project-log p {
  flex: 1;
  min-width: 120px;
}
.project-log button,
.project-pending button {
  font-size: 13px;
  color: var(--blue);
  background: none;
  border: 0;
}
.project-view .project-pending {
  padding: 10px;
  background: var(--blue-soft);
  font-size: 13px;
  border-radius: 10px;
}
@media (max-width: 640px) {
  .project-view {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .project-view .picker-options,
  .project-view .project-summary-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .project-view .project-picker:not(.filtering) :is(input, select[aria-label='项目范围'], .hint) {
    display: none;
  }
  .project-view .project-picker select[aria-label='项目'] {
    flex: 1 1 76px;
    min-width: 0;
    order: -1;
  }
  .project-view .project-picker.filtering select[aria-label='项目'] {
    flex-basis: 100%;
  }
  .project-view .project-summary:not(.expanded) :is(.project-status, .project-schedule) {
    display: none;
  }
  .project-view .project-summary:not(.expanded) {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 8px 10px;
    align-items: center;
  }
  .project-next > button,
  .project-next p {
    margin: 0;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .project-view .project-summary-toggle {
    font-size: 13px;
    padding: 4px;
  }
  .project-view .project-actions.ui-toolbar {
    gap: 5px;
    margin-block: 8px 0;
  }
  .project-view .project-actions.ui-toolbar > :is(button, details:not([open])) {
    font-size: 14px;
    flex: 1 0 auto;
    padding-inline: 6px;
  }
  .project-view .project-actions .project-management[open] {
    flex: 1 0 100%;
  }
  .project-view .project-management[open] .ui-toolbar {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  .project-view .project-management > summary {
    min-height: 30px;
    line-height: 30px;
  }
  .project-view .project-tools:not(:has(details[open])) {
    order: 5;
  }
  .project-view .project-nav {
    padding-block: 4px;
    margin-block: 5px;
  }
  .project-nav button {
    min-height: 44px;
  }
  .project-view .project-picker {
    gap: 6px;
  }
  .project-view .project-picker button {
    padding-inline: 7px;
    font-size: 14px;
  }
  .project-view .project-picker input[type='search'] {
    flex: 1 1 100px;
  }
  .project-view .project-picker select[aria-label='项目范围'] {
    order: 1;
    flex: 1 1 94px;
  }
  .project-view .project-actions > * {
    flex: 1 1 120px;
    text-align: center;
  }
  .project-bottom .ui-section-heading {
    flex-wrap: wrap;
  }
}

.project-view .project-picker {
  margin-top: 0;
}
.project-picker select {
  flex: 1;
  max-width: 400px;
}
.project-summary,
.project-tools,
.project-bottom {
  display: grid;
  gap: var(--ui-gap);
  align-items: start;
}
.project-view .project-summary {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: clamp(16px, 2vw, 24px);
  background: linear-gradient(110deg, var(--blue-soft), var(--panel));
  border-color: color-mix(in srgb, var(--blue) 18%, var(--border));
}
.project-summary h3 {
  margin-bottom: 5px;
}
.project-summary progress {
  width: 100%;
  height: 10px;
  accent-color: var(--blue);
}
.project-summary .project-link {
  display: block;
  text-align: left;
  border: 0;
  background: none;
  padding: 4px 0;
  color: var(--blue);
  overflow-wrap: anywhere;
}
.project-summary .project-link:hover {
  text-decoration: underline;
}
.project-summary .hint {
  font-size: 13px;
}
.project-tools {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin-top: var(--ui-gap);
}
.project-tools > details {
  margin: 0;
  padding: 10px var(--ui-pad);
}
.project-tools > details[open] {
  grid-column: 1/-1;
}
.project-links .grid {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.project-links .grid section {
  max-height: 260px;
  overflow: auto;
}
.project-links .grid label {
  padding-block: 5px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.project-links label:has(:checked) {
  color: var(--blue);
}
.project-lanes {
  align-items: start;
}
.project-lanes .tile {
  max-height: 320px;
  overflow: auto;
}
.project-task-lists button {
  color: var(--blue);
  text-align: start;
  overflow-wrap: anywhere;
  white-space: normal;
}
.project-lanes .item {
  white-space: normal;
  overflow-wrap: anywhere;
  padding-inline: 0;
}
.project-lanes small {
  display: block;
  color: var(--muted);
  font-size: var(--ui-caption);
}
.project-bottom {
  grid-template-columns: 1.1fr 1fr;
}
.project-bottom .tile {
  margin: 0;
  max-height: 610px;
  overflow: auto;
}
.project-bottom input:not([type='checkbox']) {
  flex: 1;
}
.project-bottom time {
  font-size: var(--ui-caption);
  color: var(--blue);
  margin-right: 6px;
}
@media (max-width: 970px) {
  .project-view .project-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .project-summary > div:first-child {
    grid-column: 1/-1;
  }
  .project-bottom {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 640px) {
  .project-tools,
  .project-links .grid,
  .project-view .project-summary {
    grid-template-columns: minmax(0, 1fr);
  }
  .project-picker select {
    flex-basis: 100%;
    order: -1;
    max-width: 100%;
  }
  .project-summary .project-link {
    min-height: 30px;
  }
  .project-bottom .tile {
    max-height: none;
  }
}
</style>
