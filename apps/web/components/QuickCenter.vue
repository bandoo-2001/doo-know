<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { Modal as AModal, Button as AButton } from 'ant-design-vue';
import type { TreeEntry } from '../../../shared/contracts';
import type { SearchOutput } from '../../../shared/knowledge-contracts';
import type { NoteTask, NoteTaskPage } from '../../../shared/note-tasks';
import { api } from '../api';
import { filenameResults, mergeSearchResults, type WorkspaceSearchResult } from '../search-results';
import Icon from './Icon.vue';
import { appCommands } from '../app-catalog';
const props = defineProps<{
  entries: TreeEntry[];
  hasNote: boolean;
  initialAction?: 'task' | 'schedule';
}>();
const emit = defineEmits<{
  close: [];
  command: [id: string];
  open: [entry: WorkspaceSearchResult, query: string];
  task: [task: Pick<NoteTask, 'task' | 'list'> & { occurrence?: string }];
  schedule: [date: string];
}>();
const q = ref(''),
  search = ref<HTMLInputElement>(),
  active = ref(0),
  results = ref<HTMLElement>();
const tasks = ref<NoteTask[]>([]),
  matches = ref<WorkspaceSearchResult[]>([]),
  status = ref(''),
  loading = ref(false);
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
  ['settings', '打开设置', 'settings'],
  ['trash', '回收站', 'trash'],
  ['apps', '应用中心', 'apps'],
];
type Choice = {
  key: string;
  title: string;
  detail: string;
  kind: string;
  icon: string;
  run: () => void;
};
const term = computed(() => q.value.trim());
const scopes = { all: '全部', notes: '笔记', files: '文件与目录', tasks: '任务', actions: '操作' };
const scope = ref<keyof typeof scopes>('all');
function selectScope(key: keyof typeof scopes) {
  scope.value = key;
  search.value?.focus();
}
const extraHits = ref<WorkspaceSearchResult[]>([]);
watch([term, scope, () => props.entries], ([q, range], _, cleanup) => {
  extraHits.value = [];
  if (q.length < 2 || range === 'tasks' || range === 'actions') return;
  let cancelled = false;
  const timer = setTimeout(async () => {
    const module = await import('../smart-filename').catch(() => undefined);
    if (!module) return;
    if (cancelled) return;
    const entries =
      range === 'all'
        ? props.entries
        : props.entries.filter((e) => (range === 'notes' ? e.type === 'note' : e.type !== 'note'));
    const ranked = await module.rankedNames(entries, q, 12, () => cancelled);
    if (!cancelled) extraHits.value = ranked;
  }, 180);
  cleanup(() => {
    cancelled = true;
    clearTimeout(timer);
  });
});
const localHits = computed(() => {
  if (!term.value || scope.value === 'tasks' || scope.value === 'actions') return [];
  const entries =
    scope.value === 'all'
      ? props.entries
      : props.entries.filter((entry) =>
          scope.value === 'notes' ? entry.type === 'note' : entry.type !== 'note',
        );
  return [...filenameResults(entries, term.value, '', 12), ...extraHits.value].slice(0, 12);
});
const choices = computed(() => {
  const query = term.value;
  const list: Choice[] = [];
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
  if (needle && (scope.value === 'actions' || scope.value === 'all')) list.push(...destinations);
  for (const hit of mergeSearchResults(localHits.value, matches.value).slice(0, 15)) {
    const folder = hit.type === 'folder',
      file = hit.type === 'file' || hit.type === 'office';
    list.push({
      key: 'hit:' + hit.id,
      title: hit.title,
      detail: hit.relativePath + (!hit.filenameMatch && hit.snippet ? ' · ' + hit.snippet : ''),
      kind: folder ? '目录' : file ? '文件' : '笔记',
      icon: folder ? 'folder' : 'file',
      run: () => emit('open', hit, query),
    });
  }
  for (const t of tasks.value)
    list.push({
      key: 'task:' + t.task,
      title: t.title,
      detail: [t.status === 'done' ? '已完成' : '待处理', t.date].filter(Boolean).join(' · '),
      kind: '任务',
      icon: 'task',
      run: () => emit('task', t),
    });
  for (const [id, name, icon] of actions) {
    if (scope.value !== 'all' && scope.value !== 'actions') break;
    if (id === 'linked' && !props.hasNote) continue;
    if (
      query &&
      !name.toLowerCase().includes(query.toLowerCase()) &&
      !id.includes(query.toLowerCase())
    )
      continue;
    list.push({
      key: id,
      title: name,
      detail: '',
      kind: '操作',
      icon,
      run: () =>
        id === 'task' || id === 'schedule' ? newTask('', id === 'schedule') : emit('command', id),
    });
  }
  if (!needle && (scope.value === 'actions' || scope.value === 'all')) list.push(...destinations);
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
      : { action: 'create_task', payload: { title: value } };
    const signature = JSON.stringify(command);
    if (retry?.signature !== signature) retry = { signature, requestId: crypto.randomUUID() };
    const response = await api<{ ids: string[] }>('/api/to-doo/commands', 'POST', {
      ...command,
      requestId: retry.requestId,
    });
    if (!response.ids[0]) throw Error('请核对创建结果');
    window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    if (scheduling.value) emit('schedule', start.date);
    else emit('task', { task: response.ids[0], list: null });
  } catch (e) {
    error.value = String(e);
  } finally {
    writing.value = false;
  }
}
let manualSelection = false;
watch([term, scope, creating], ([query, filter, editing], _, cleanup) => {
  manualSelection = false;
  active.value = 0;
  tasks.value = [];
  matches.value = [];
  status.value = '';
  const searchBody = filter === 'notes' || filter === 'all';
  const searchTasks = filter === 'tasks' || filter === 'all';
  loading.value = !!query && !editing && (searchBody || searchTasks);
  results.value?.scrollTo(0, 0);
  if (!loading.value) return;
  const controller = new AbortController(),
    signal = controller.signal;
  const timer = setTimeout(async () => {
    const noteRead =
      searchBody &&
      api<SearchOutput>('/api/search/advanced', 'POST', { query, mode: 'text' }, { signal })
        .then((data) => {
          if (signal.aborted) return;
          matches.value = data.results.map((r) => ({
            id: r.noteId,
            title: r.title,
            relativePath: r.relativePath,
            line: r.matches[0]?.matchLine || r.matches[0]?.startLine || 1,
            snippet: r.matches[0]?.snippet || '',
          }));
          if (
            !matches.value.length &&
            data.reasons?.some((reason) =>
              ['TOKENIZER_UNAVAILABLE', 'NOT_PREPARED'].includes(reason),
            )
          )
            status.value += ' 正文搜索未准备好。';
        })
        .catch(() => {
          if (!signal.aborted) status.value += ' 正文搜索暂不可用。';
        });
    const taskRead =
      searchTasks &&
      api<NoteTaskPage>('/api/to-doo/note-tasks', 'POST', { q: query }, { signal })
        .then((p) => {
          if (!signal.aborted) tasks.value = p.items;
        })
        .catch(() => {
          if (!signal.aborted) status.value += ' 任务搜索暂不可用。';
        });
    await Promise.all([noteRead, taskRead]);
    if (!signal.aborted) loading.value = false;
  }, 220);
  cleanup(() => {
    controller.abort();
    clearTimeout(timer);
  });
});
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
      if (choice?.key === 'create' && loading.value && !manualSelection) return;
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
  results.value?.children[active.value]?.scrollIntoView({ block: 'nearest' });
}
onMounted(() =>
  props.initialAction
    ? newTask('', props.initialAction === 'schedule')
    : nextTick(() => search.value?.focus()),
);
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
    @cancel="!writing && emit('close')"
    @after-open-change="(open: boolean) => open && search?.focus()"
  >
    <div class="quick">
      <template v-if="creating">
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
          <AButton
            :disabled="writing"
            @click="
              creating = false;
              nextTick(() => search?.focus());
            "
            >返回</AButton
          ><AButton type="primary" :disabled="!valid" :loading="writing" @click="saveTask">{{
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
          placeholder="搜索笔记、文件、目录、任务或操作"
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
        <div class="hint" role="status">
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
          <button
            type="button"
            v-for="(item, i) of choices"
            :key="item.key"
            role="option"
            :id="'quick-row-' + i"
            :aria-selected="i === active"
            @click="item.run()"
          >
            <Icon :name="item.icon" /><span
              >{{ item.title }}<small v-if="item.detail">{{ item.detail }}</small></span
            ><small>{{ item.kind }}</small>
          </button>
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
</style>
