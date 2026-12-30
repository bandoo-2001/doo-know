<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { Modal as AModal, Button as AButton } from 'ant-design-vue';
import type { TreeEntry } from '../../../shared/contracts';
import DirectoryTreeSelect from './DirectoryTreeSelect.vue';
import type { NoteTask, NoteTaskPage } from '../../../shared/note-tasks';
import { api } from '../api';
import { filenameResults, mergeSearchResults, type WorkspaceSearchResult } from '../search-results';
import Icon from './Icon.vue';
import { useShortcuts } from '../object-shortcuts';
import type { WorkspaceRoute } from '../navigation';
import type { DraftScope } from '../drafts';
import type { TaskIdea } from '../../../shared/studio-targets';
import { taskDestinations, appCommands } from '../app-catalog';
const props = defineProps<{
  entries: TreeEntry[];
  initialQuery: string;
  folders: { label: string; value: string }[];
  library: {
    query: string;
    hits: WorkspaceSearchResult[];
    busy: boolean;
    feedback: string;
    more: boolean;
    loadMore: () => Promise<void>;
  };
  allowSidebar: boolean;
  recentVisits?: string[];
  hasNote: boolean;
  draftScope?: DraftScope;
  taskDrafts?: TaskIdea[];
  initialAction?: 'task' | 'schedule';
}>();
const emit = defineEmits<{
  close: [];
  'library-query': [query: string];
  pin: [query: string];
  go: [route: WorkspaceRoute];
  command: [id: string];
  open: [entry: WorkspaceSearchResult, query: string];
  task: [task: Pick<NoteTask, 'task' | 'list'> & { occurrence?: string }];
  schedule: [date: string];
}>();
const shortcuts = useShortcuts();
const queue = ref<TaskIdea[]>(props.taskDrafts?.slice() || []);
const key =
  props.draftScope &&
  'dooknow.quick.v1:' + JSON.stringify([props.draftScope.ownerId, props.draftScope.knowledgeId]);
const recovered = ref(false);
const mode = defineModel<'text' | 'semantic' | 'hybrid'>('mode', { required: true });
const directory = defineModel<string>('directory', { required: true });
const q = ref(props.initialQuery),
  search = ref<HTMLInputElement>(),
  active = ref(0),
  results = ref<HTMLElement>();
const tasks = ref<NoteTask[]>([]),
  status = ref(''),
  taskBusy = ref(false);
const creating = ref(false),
  writing = ref(false),
  title = ref(''),
  error = ref('');
const scheduling = ref(false),
  date = ref(''),
  time = ref('09:00'),
  timeZone = ref(''),
  duration = ref(30),
  loadingZone = ref(false);
const valid = computed(
  () =>
    !!title.value.trim() &&
    (!scheduling.value ||
      (!!timeZone.value &&
        !!date.value &&
        !!time.value &&
        Number.isInteger(duration.value) &&
        duration.value >= 1 &&
        duration.value <= 1440)),
);
let retry: { signature: string; requestId: string } | undefined;
const actions = [
  ['note', '新建笔记', 'write'],
  ['whiteboard', '新建白板', 'write'],
  ['daily', '今日日记', 'calendar'],
  ['weekly', '本周周记', 'calendar'],
  ['monthly', '本月月报', 'calendar'],
  ['template', '从模板新建', 'file'],
  ['task', '新建任务', 'task'],
  ['schedule', '新建日程', 'calendar'],
  ['ai', '打开笔记助手侧栏', 'sparkles'],
  ['calendar', '日程日历', 'calendar'],
  ['linked', '本篇关联任务', 'link'],
  ['home', '知识库首页', 'book'],
  ['favorites', '我的收藏', 'star'],
  ['notifications', '打开通知中心', 'notifications'],
  ['audit', '打开文件检查', 'hard-drive'],
  ['transfer', '打开导入导出', 'download'],
  ['storage', '打开存储与整理', 'hard-drive'],
  ['settings', '打开设置', 'settings'],
  ['trash', '回收站', 'trash'],
  ['more', '更多功能与导航设置', 'more'],
];
type Choice = {
  key: string;
  title: string;
  detail: string;
  kind: string;
  icon: string;
  run: () => void;
  heading?: string;
};
const term = computed(() => q.value.trim());
const scopes = {
  all: '全部',
  notes: '笔记',
  files: '文件与目录',
  tasks: '任务',
  projects: '项目',
  actions: '操作',
};
const scope = ref<keyof typeof scopes>('all');
function selectScope(key: keyof typeof scopes) {
  scope.value = key;
  search.value?.focus();
}
const limits = ref({ hits: 15, targets: 12, actions: 6 });
const searchBody = computed(() => scope.value === 'notes' || scope.value === 'all');
const inLibrary = computed(() => searchBody.value || scope.value === 'files');
const loading = computed(() => taskBusy.value || (searchBody.value && props.library.busy));
const noteHits = computed(() =>
  searchBody.value && props.library.query === term.value
    ? props.library.hits.filter(
        (hit) =>
          !hit.filenameMatch &&
          (!directory.value || hit.relativePath.startsWith(directory.value + '/')),
      )
    : [],
);
const entriesInDirectory = computed(() =>
  !directory.value
    ? props.entries
    : props.entries.filter((e) => e.path.startsWith(directory.value + '/')),
);
watch(
  [term, searchBody, creating],
  ([value, include, editing]) => emit('library-query', include && !editing ? value : ''),
  { immediate: true },
);
const taskTotal = ref(0);
let taskVersion = '';
let request: AbortSignal | undefined;
const paging = ref('');
const extraHits = ref<WorkspaceSearchResult[]>([]);
async function expand(group: 'hits' | 'targets' | 'actions' | 'tasks') {
  if (paging.value || (loading.value && (group === 'hits' || group === 'tasks'))) return;
  const index: number = choices.value.findIndex((item: Choice) => item.key === 'more:' + group);
  const original = term.value,
    range = scope.value;
  if (group === 'actions') limits.value.actions += 20;
  if (group === 'targets') limits.value.targets += 20;
  if (group === 'hits') limits.value.hits += 20;
  if (request && group === 'tasks') await nextPage(request);
  if (group === 'hits' && searchBody.value && props.library.more) await props.library.loadMore();
  await nextTick();
  if (term.value !== original || scope.value !== range || index < 0) return;
  active.value = Math.min(index, choices.value.length - 1);
  manualSelection = true;
  search.value?.focus({ preventScroll: true });
  results.value?.querySelector('#quick-row-' + active.value)?.scrollIntoView({ block: 'nearest' });
}
const recent = computed(() => {
  if (term.value || scope.value !== 'all') return [];
  const paths = new Map(props.entries.filter((e) => e.id).map((e) => [e.id!, e]));
  const items: Choice[] = [];
  for (const tagged of props.recentVisits || []) {
    const id = tagged.slice(tagged.indexOf(':') + 1);
    const entry = paths.get(id);
    if (!entry || (tagged !== 'note:' + id && tagged !== 'file:' + id)) continue;
    const hit: WorkspaceSearchResult = {
      id,
      type: entry.type,
      title: entry.name,
      relativePath: entry.path,
      snippet: '',
      filenameMatch: true,
    };
    items.push({
      key: 'recent:' + id,
      title: entry.name,
      detail: entry.path,
      kind: entry.type === 'note' ? '笔记' : '文件',
      icon: 'clock',
      run: () => emit('open', hit, ''),
    });
    if (items.length === 4) break;
  }
  for (const target of shortcuts?.pinned.value.slice(0, 2) || [])
    items.push({
      key: 'pinned:' + target.id,
      title: target.title,
      detail: target.detail,
      kind: '已固定',
      icon: 'folder',
      run: () => emit('go', target.destination),
    });
  return items;
});
watch(
  [term, scope, entriesInDirectory, () => limits.value.hits],
  ([q, range, , limit], _, cleanup) => {
    extraHits.value = [];
    if (q.length < 2 || !inLibrary.value) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const module = await import('../smart-filename').catch(() => undefined);
      if (!module) return;
      if (cancelled) return;
      const entries =
        range === 'all'
          ? entriesInDirectory.value
          : entriesInDirectory.value.filter((e) =>
              range === 'notes' ? e.type === 'note' : e.type !== 'note',
            );
      const ranked = await module.rankedNames(entries, q, limit + 1, () => cancelled);
      if (!cancelled) extraHits.value = ranked;
    }, 180);
    cleanup(() => {
      cancelled = true;
      clearTimeout(timer);
    });
  },
);
const localHits = computed(() => {
  if (!term.value || !inLibrary.value) return [];
  const entries =
    scope.value === 'all'
      ? entriesInDirectory.value
      : entriesInDirectory.value.filter((entry) =>
          scope.value === 'notes' ? entry.type === 'note' : entry.type !== 'note',
        );
  return [...filenameResults(entries, term.value, '', limits.value.hits + 1), ...extraHits.value];
});
const choices = computed<Choice[]>(() => {
  const query = term.value;
  const list: Choice[] = [];
  function group(
    name: string,
    rows: Choice[],
    key: Parameters<typeof expand>[0],
    total?: number,
    more = false,
  ) {
    if (!rows.length && !more) return;
    if (rows.length) {
      const heading =
        name + ' · 已显示 ' + rows.length + (total === undefined ? '' : ' / ' + total);
      list.push({ ...rows[0], heading }, ...rows.slice(1));
    }
    if (more || (total !== undefined && total > rows.length))
      list.push({
        key: 'more:' + key,
        title: paging.value === key ? '正在加载…' : '查看更多' + name,
        detail: '',
        kind: '更多',
        icon: 'forward',
        run: () => expand(key),
      });
  }
  if (recent.value.length) group('最近与固定', recent.value, 'actions');
  const normalize = (value: string) => value.toLowerCase().replace(/\s/g, '');
  const needle = normalize(query);
  const destinations = appCommands
    .filter((item) =>
      [item.label, '打开' + item.label, item.id.split(':')[1], ...item.aliases.split(' ')].some(
        (name) => normalize(name).includes(needle),
      ),
    )
    .sort((a, b) => Number(normalize(b.label) === needle) - Number(normalize(a.label) === needle))
    .map((item) => ({
      key: item.id,
      title: '打开' + item.label,
      icon: item.icon,
      kind: '操作',
      detail: '',
      run: () => emit('command', item.id),
    }));
  const showActions = scope.value === 'actions' || scope.value === 'all';
  if (needle && showActions) {
    if (needle === '设置')
      list.push({
        key: 'settings',
        title: '打开设置',
        icon: 'settings',
        kind: '操作',
        detail: 'DooKnow',
        run: () => emit('command', 'settings'),
      });
    const destinationsToDoo = taskDestinations.filter((x) =>
      [x.label, '打开' + x.label, ...x.aliases.split(' ')].some((v) =>
        normalize(v).includes(needle),
      ),
    );
    for (const entry of destinationsToDoo) {
      const exact = [entry.label, ...entry.aliases.split(' ')].some((v) => normalize(v) === needle);
      const match = {
        key: 'todo:' + entry.label,
        title: '打开' + entry.label,
        icon: entry.icon,
        kind: '操作',
        detail: 'To Doo',
        run: () =>
          emit('go', {
            app: 'to-doo',
            appSection: entry.section,
            ...('filter' in entry ? { taskFilter: entry.filter } : {}),
          }),
      };
      if (exact) list.unshift(match);
      else list.push(match);
    }
    if (normalize(destinations[0]?.title || '') === '打开' + needle) list.unshift(...destinations);
    else list.push(...destinations);
  }
  if (needle && (scope.value === 'all' || scope.value === 'projects')) {
    const targets = (shortcuts?.catalog.value || [])
      .filter((i) => normalize(i.title + ' ' + i.detail).includes(needle))
      .sort(
        (a, b) => Number(normalize(b.title) === needle) - Number(normalize(a.title) === needle),
      );
    group(
      '项目',
      targets.slice(0, limits.value.targets).map((entry) => ({
        key: entry.id,
        title: '打开' + entry.title,
        detail: entry.detail,
        kind: entry.kind,
        icon: 'folder',
        run: () => emit('go', entry.destination),
      })),
      'targets',
      targets.length,
    );
  }
  const hits = mergeSearchResults(localHits.value, noteHits.value);
  group(
    '笔记与文件',
    hits.slice(0, limits.value.hits).map((hit) => {
      const folder = hit.type === 'folder',
        file = hit.type === 'file' || hit.type === 'office';
      return {
        key: 'hit:' + hit.id,
        title: hit.title,
        detail: hit.relativePath + (!hit.filenameMatch && hit.snippet ? ' · ' + hit.snippet : ''),
        kind: folder ? '目录' : file ? '文件' : '笔记',
        icon: folder ? 'folder' : 'file',
        run: () => emit('open', hit, query),
      };
    }),
    'hits',
    undefined,
    hits.length > limits.value.hits || (searchBody.value && props.library.more),
  );
  group(
    '任务',
    tasks.value.map((t) => ({
      key: 'task:' + t.task,
      title: t.title,
      detail: [t.status === 'done' ? '已完成' : '待处理', t.date].filter(Boolean).join(' · '),
      kind: '任务',
      icon: 'task',
      run: () => emit('task', t),
    })),
    'tasks',
    taskTotal.value,
  );
  const actionRows: Choice[] = [];
  const available = needle
    ? actions
    : [...actions].sort(
        ([a], [b]) =>
          Number(['note', 'task', 'daily', 'schedule', 'template', 'ai'].includes(b)) -
          Number(['note', 'task', 'daily', 'schedule', 'template', 'ai'].includes(a)),
      );
  for (const [id, name, icon] of available) {
    if (scope.value !== 'all' && scope.value !== 'actions') break;
    if (id === 'settings' && needle === '设置') continue;
    if (id === 'linked' && !props.hasNote) continue;
    if (
      query &&
      !name.toLowerCase().includes(query.toLowerCase()) &&
      !id.includes(query.toLowerCase())
    )
      continue;
    actionRows.push({
      key: id,
      title: name,
      detail: '',
      kind: '操作',
      icon,
      run: () =>
        id === 'task' || id === 'schedule' ? newTask('', id === 'schedule') : emit('command', id),
    });
  }
  if (!needle && showActions) actionRows.push(...destinations);
  if (needle) list.push(...actionRows);
  else group('常用操作', actionRows.slice(0, limits.value.actions), 'actions', actionRows.length);
  if (query && (scope.value === 'all' || scope.value === 'tasks'))
    list.push({
      key: 'create',
      title: '新建任务「' + query + '」',
      detail: '',
      kind: '操作',
      icon: 'plus',
      run: () => newTask(query),
    });
  return list;
});
function persistDraft() {
  if (!key || !creating.value) return;
  try {
    if (!title.value.trim() && !queue.value.length) {
      sessionStorage.removeItem(key);
      return;
    }
    sessionStorage.setItem(
      key,
      JSON.stringify({
        title: title.value,
        date: date.value,
        time: time.value,
        duration: duration.value,
        scheduling: scheduling.value,
        timeZone: timeZone.value,
        queue: queue.value,
        retry,
      }),
    );
  } catch {}
}
function clearDraft() {
  creating.value = false;
  recovered.value = false;
  retry = undefined;
  try {
    if (key) sessionStorage.removeItem(key);
  } catch {}
}
function closeEditor(back = false, discard = false) {
  if (writing.value) return;
  if (creating.value && (title.value.trim() || queue.value.length)) {
    if (discard) {
      if (!confirm('放弃尚未创建的任务或日程草稿？')) return;
      clearDraft();
      queue.value = [];
    } else {
      persistDraft();
      let stored = false;
      try {
        stored = !!key && JSON.parse(sessionStorage.getItem(key) || 'null')?.title === title.value;
      } catch {}
      if (
        !confirm(
          stored
            ? '已暂存草稿，离开后可从快捷搜索继续。确认离开？'
            : '当前无法暂存，继续离开将失去本次输入。',
        )
      )
        return;
    }
  }
  creating.value = false;
  if (back) nextTick(() => search.value?.focus());
  else emit('close');
}
function resume() {
  if (!key) return false;
  try {
    const s = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (!s || typeof s.title !== 'string' || !Array.isArray(s.queue)) return false;
    creating.value = true;
    title.value = s.title;
    scheduling.value = !!s.scheduling;
    date.value = s.date;
    time.value = s.time;
    duration.value = s.duration;
    timeZone.value = s.timeZone;
    queue.value = s.queue;
    retry = s.retry;
    recovered.value = true;
    if (scheduling.value && !timeZone.value) void loadZone();
    return true;
  } catch {
    return false;
  }
}
watch([title, date, time, duration, scheduling, queue], persistDraft, { deep: true });
async function loadZone() {
  if (loadingZone.value || timeZone.value) return;
  loadingZone.value = true;
  error.value = '';
  try {
    const [settings, { toDooLocalDate }] = await Promise.all([
      api<{ timeZone: string; defaultDurationMinutes: number }>('/api/to-doo/settings'),
      import('../to-doo-workbench'),
    ]);
    date.value = toDooLocalDate(new Date(), settings.timeZone);
    duration.value = settings.defaultDurationMinutes;
    timeZone.value = settings.timeZone;
  } catch {
    if (scheduling.value) error.value = '无法读取日历时区，请重试。';
  } finally {
    loadingZone.value = false;
  }
}
async function newTask(text: string, schedule = false) {
  if (!creating.value && resume()) {
    if (!confirm('已有未提交的草稿，要放弃并开始新的输入吗？')) return;
    clearDraft();
    queue.value = [];
  }
  scheduling.value = schedule;
  title.value = text;
  creating.value = true;
  error.value = '';
  if (schedule) void loadZone();
  await nextTick();
  search.value?.focus();
}
async function saveTask() {
  const value = title.value.trim();
  if (!valid.value || writing.value) return;
  writing.value = true;
  error.value = '';
  try {
    const start = { date: date.value, time: time.value, timeZone: timeZone.value };
    if (scheduling.value) {
      const { toDooDisplayTime } = await import('../to-doo-workbench');
      const resolved = toDooDisplayTime(start, start.timeZone);
      if (resolved.date !== start.date || resolved.time !== start.time)
        throw Error('所选时间在此时区不存在，请调整日期或时间。');
    }
    const command = scheduling.value
      ? {
          action: 'save_entity',
          payload: {
            kind: 'timeBlock',
            entity: { title: value, start, durationMinutes: duration.value },
          },
        }
      : {
          action: 'create_task',
          payload: {
            title: value,
            ...(queue.value[0]?.noteId
              ? { noteRefs: [{ noteId: queue.value[0].noteId, role: 'source' }] }
              : {}),
          },
        };
    const signature = JSON.stringify(command);
    if (retry?.signature !== signature) retry = { signature, requestId: crypto.randomUUID() };
    persistDraft();
    const response = await api<{ ids: string[] }>('/api/to-doo/commands', 'POST', {
      ...command,
      requestId: retry.requestId,
    });
    if (!response.ids[0]) throw Error('请核对创建结果');
    window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    if (queue.value.length > 1) {
      queue.value.shift();
      title.value = queue.value[0].title.slice(0, 256);
      retry = undefined;
      persistDraft();
      nextTick(() => search.value?.focus());
      return;
    }
    clearDraft();
    if (scheduling.value) emit('schedule', start.date);
    else emit('task', { task: response.ids[0], list: null });
  } catch (e) {
    error.value = String(e);
  } finally {
    writing.value = false;
  }
}
async function nextPage(signal: AbortSignal) {
  paging.value = 'tasks';
  try {
    const page = await api<NoteTaskPage>(
      '/api/to-doo/note-tasks',
      'POST',
      { q: term.value, offset: tasks.value.length },
      { signal },
    );
    if (signal.aborted) return;
    if (page.version !== taskVersion || page.total !== taskTotal.value || !page.items.length) {
      status.value = '任务已变化，请重新搜索以核对全部结果。';
      taskTotal.value = tasks.value.length;
      return;
    }
    tasks.value.push(...page.items);
  } catch {
    if (!signal.aborted) status.value = '加载更多失败，请重试或重新搜索。';
  } finally {
    if (!signal.aborted) paging.value = '';
  }
}
let manualSelection = false;
watch(
  [term, scope, creating],
  ([query, filter, editing], _, cleanup) => {
    manualSelection = false;
    limits.value = { hits: 15, targets: 12, actions: 6 };
    taskTotal.value = 0;
    paging.value = '';
    request = undefined;
    active.value = 0;
    tasks.value = [];
    status.value = '';
    taskBusy.value = !!query && !editing && (filter === 'tasks' || filter === 'all');
    results.value?.scrollTo(0, 0);
    if (!taskBusy.value) return;
    const controller = new AbortController(),
      signal = controller.signal;
    request = signal;
    const timer = setTimeout(async () => {
      await api<NoteTaskPage>('/api/to-doo/note-tasks', 'POST', { q: query }, { signal })
        .then((p) => {
          if (signal.aborted) return;
          tasks.value = p.items;
          taskTotal.value = p.total;
          taskVersion = p.version;
        })
        .catch(() => {
          if (!signal.aborted) status.value += ' 任务搜索暂不可用。';
        });
      if (!signal.aborted) taskBusy.value = false;
    }, 220);
    cleanup(() => {
      controller.abort();
      clearTimeout(timer);
    });
  },
  { immediate: true },
);
watch(choices, (list, old) => {
  const key = old[active.value]?.key;
  active.value = manualSelection
    ? Math.max(
        0,
        list.findIndex((item) => item.key === key),
      )
    : 0;
});
function keydown(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    if (creating.value) void saveTask();
    else {
      const choice = choices.value[active.value];
      if (
        choice?.key === 'create' &&
        (loading.value || shortcuts?.loading.value) &&
        !manualSelection
      )
        return;
      choice?.run();
    }
    return;
  }
  if (creating.value || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault();
  const count = choices.value.length;
  if (!count) return;
  manualSelection = true;
  active.value = (active.value + (e.key === 'ArrowDown' ? 1 : -1) + count) % count;
  results.value?.querySelector('#quick-row-' + active.value)?.scrollIntoView({ block: 'nearest' });
}
onMounted(() => {
  void shortcuts?.refresh();
  const incoming = props.taskDrafts?.slice();
  const hasDraft = resume();
  if (incoming?.length) {
    if (hasDraft && !confirm('已有快捷草稿，要用选中的收集项替换吗？')) return;
    clearDraft();
    queue.value = incoming;
    scheduling.value = false;
    creating.value = true;
    title.value = incoming[0].title.slice(0, 256);
    persistDraft();
  } else if (!hasDraft && props.initialAction) void newTask('', props.initialAction === 'schedule');
  nextTick(() => search.value?.focus());
});
</script>
<template>
  <AModal
    :open="true"
    :title="creating ? (scheduling ? '新建日程' : '新建收集箱任务') : '统一搜索与快捷操作'"
    :width="620"
    :footer="null"
    centered
    :closable="!writing"
    :focus-trigger-after-close="false"
    @cancel="closeEditor()"
    @after-open-change="(open: boolean) => open && search?.focus()"
  >
    <div class="quick">
      <template v-if="creating">
        <p v-if="recovered" role="status">已恢复当前标签页的草稿</p>
        <p v-if="queue.length" class="hint">
          来自收集箱 · 还剩 {{ queue.length }} 条，请逐条核对创建。
        </p>
        <input
          v-model="title"
          ref="search"
          :aria-label="scheduling ? '日程标题' : '新任务标题'"
          :placeholder="scheduling ? '日程标题' : '任务标题'"
          :disabled="writing"
          maxlength="256"
          @keydown="keydown"
        />
        <template v-if="scheduling">
          <p v-if="loadingZone" role="status">正在读取日历时区…</p>
          <AButton v-else-if="!timeZone" @click="loadZone">重试读取日历</AButton>
          <template v-else>
            <p class="hint">按 {{ timeZone }} 时区添加到 To Doo 日历</p>
            <div class="schedule-fields">
              <label>日期<input v-model="date" type="date" :disabled="writing" /></label>
              <label>开始时间<input v-model="time" type="time" :disabled="writing" /></label>
              <label
                >时长（分钟）<input
                  v-model.number="duration"
                  type="number"
                  min="1"
                  max="1440"
                  :disabled="writing"
              /></label>
            </div>
          </template>
        </template>
        <p v-if="error" role="alert">{{ error }}</p>
        <div class="buttons">
          <AButton :disabled="writing" @click="closeEditor(true)">返回</AButton>
          <AButton
            v-if="title.trim() || queue.length"
            :disabled="writing"
            type="text"
            @click="closeEditor(true, true)"
            >放弃草稿</AButton
          >
          <AButton type="primary" :disabled="!valid" :loading="writing" @click="saveTask">{{
            scheduling ? '创建日程' : '创建任务'
          }}</AButton>
        </div>
      </template>
      <template v-else>
        <input
          v-model="q"
          ref="search"
          role="combobox"
          aria-label="统一搜索"
          aria-controls="quick-results"
          :aria-activedescendant="choices.length ? 'quick-row-' + active : undefined"
          aria-expanded="true"
          placeholder="搜索笔记、文件、任务、项目或操作"
          autocomplete="off"
          maxlength="256"
          @keydown="keydown"
        />
        <div class="quick-scopes" role="group" aria-label="搜索范围">
          <button
            v-for="(name, key) in scopes"
            :key="key"
            type="button"
            :aria-pressed="scope === key"
            @click="selectScope(key)"
          >
            {{ name }}
          </button>
        </div>
        <div v-if="inLibrary && (term || directory || mode !== 'hybrid')" class="quick-library">
          <select v-if="searchBody" v-model="mode" aria-label="检索方式">
            <option value="hybrid">混合检索</option>
            <option value="text">文本检索</option>
            <option value="semantic">语义检索</option>
          </select>
          <DirectoryTreeSelect
            v-model:value="directory"
            :folders="folders"
            label="筛选目录"
            root-label="所有目录"
          />
          <AButton v-if="allowSidebar && term && searchBody" size="small" @click="emit('pin', term)"
            >在侧栏查看</AButton
          >
        </div>
        <p v-if="searchBody && library.feedback && term" role="status" class="hint">
          {{ library.feedback }}
        </p>
        <div
          class="hint"
          role="status"
          :class="{ keysOnly: !loading && !status && choices.length }"
        >
          {{
            loading
              ? '正在搜索…'
              : status ||
                (!choices.length
                  ? term
                    ? '此范围没有匹配项'
                    : '请输入搜索词'
                  : '↑ ↓ 选择　Enter 打开　Esc 关闭')
          }}
        </div>
        <div id="quick-results" ref="results" role="listbox" aria-label="快捷搜索结果">
          <template v-for="(item, i) of choices" :key="item.key">
            <div v-if="item.heading" class="result-section" role="presentation">
              {{ item.heading }}
            </div>
            <button
              type="button"
              :class="{ more: item.kind === '更多' }"
              role="option"
              :id="'quick-row-' + i"
              :aria-selected="i === active"
              @click="item.run()"
            >
              <Icon :name="item.icon" /><span
                >{{ item.title }}<small v-if="item.detail">{{ item.detail }}</small></span
              ><small>{{ item.kind }}</small>
            </button>
          </template>
        </div>
      </template>
    </div>
  </AModal>
</template>
<style scoped>
.schedule-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(145px, 100%), 1fr));
  gap: 8px;
}
.schedule-fields label,
.schedule-fields input {
  min-width: 0;
}
.quick input {
  box-sizing: border-box;
  width: 100%;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  color: var(--text);
  background: var(--panel);
  font-size: 16px;
}
.hint,
.quick small {
  font-size: 12px;
  color: var(--muted);
}
.hint {
  margin: 10px 0;
}
.quick-library {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-block: 6px;
}
.quick-library select {
  color: var(--text);
  background: var(--panel);
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: 6px;
}
.quick-library :deep(.ant-select) {
  flex: 1;
  min-width: 115px;
  max-width: 100%;
}
.quick-scopes {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 10px;
}
.quick-scopes button {
  border: 0;
  border-radius: 6px;
  background: none;
  color: var(--muted);
  cursor: pointer;
  padding: 6px 9px;
  font: inherit;
  font-size: 13px;
}
.quick-scopes button[aria-pressed='true'] {
  background: var(--blue-soft);
  color: var(--blue);
  font-weight: 600;
}
#quick-results {
  max-height: 50dvh;
  overflow: auto;
  overscroll-behavior: contain;
}
.quick button[role='option'] {
  display: grid;
  grid-template-columns: 20px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-align: left;
  background: transparent;
  color: var(--text);
  border: 0;
  border-radius: 7px;
  padding: 11px;
  cursor: pointer;
  font: inherit;
}
.quick button[aria-selected='true'],
.quick button[role='option']:hover {
  background: var(--blue-soft);
  color: var(--blue);
}
.quick span,
.quick span small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 18px;
}
.result-section {
  color: var(--muted);
  font-size: 12px;
  margin: 10px 6px 4px;
}
.quick button.more {
  color: var(--blue);
  font-size: 14px;
}
@media (max-width: 700px), (pointer: coarse) {
  .keysOnly {
    display: none;
  }
  .quick-scopes {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .quick-library {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  }
  .quick-library .ant-btn {
    grid-column: 1/-1;
    min-height: 34px;
  }
  .quick-library :deep(.ant-select) {
    min-width: 0;
  }
  .quick-scopes button {
    padding-inline: 3px;
    min-height: 40px;
  }
  .quick button[role='option'] {
    min-height: 44px;
  }
}
@media (max-height: 500px) {
  #quick-results {
    max-height: 38dvh;
  }
}
</style>
