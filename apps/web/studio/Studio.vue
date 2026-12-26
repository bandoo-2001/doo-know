<script setup lang="ts">
import type { AiLaunch } from '../../../shared/ai-contracts';
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { newestEntries } from '../notebook-home';
import Icon from '../components/Icon.vue';
import Notifications from './Notifications.vue';
import { api } from '../api';
import type { TreeEntry } from '../../../shared/contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { emptyStudio, type StudioSnapshot } from '../../../shared/studio';
import { loadAgendaLinks } from './project-agenda';
import { studioDay } from './today';
import { download } from './mini';
import OfflineNotes from '../components/OfflineNotes.vue';
import Media from './Media.vue';
import LightApps from './LightApps.vue';
import Sites from './Sites.vue';
import Reading from './Reading.vue';
import Inbox from './Inbox.vue';
import { collectInbox, type InboxItem } from './inbox';
import CrossFolders from './CrossFolders.vue';
import MiniData from './MiniData.vue';
import Relations from './Relations.vue';
import Planner from './Planner.vue';
import Projects from './Projects.vue';
import LibraryReview from './LibraryReview.vue';
import './studio.css';
const props = defineProps<{
  tree: TreeEntry[];
  recentVisits?: string[];
  draftScope?: import('../drafts').DraftScope;
}>();
const emit = defineEmits<{
  file: [id: string, page?: number];
  ask: [input: AiLaunch];
  open: [id: string, line?: number];
  task: [id?: string, occurrence?: string];
  settings: [id: string];
  calendar: [date: string];
  quick: [id: string];
  clip: [value: NonNullable<ReturnType<typeof import('../incoming-clip').takeClip>>];
  close: [];
}>();
const planner = ref<InstanceType<typeof Planner>>();
const projectsView = ref<InstanceType<typeof Projects>>();
const linkedEvents = ref<ToDooSnapshot>();
const dayPending = ref(false);
async function fetchProjectDate(date: string) {
  if (dayPending.value || !date || !todo.value || !model.value) return;
  const original = todo.value;
  error.value = '';
  dayPending.value = true;
  try {
    const result = await loadAgendaLinks(
      original,
      model.value.data.projects,
      (url) => api<ToDooSnapshot>(url),
      date,
    );
    if (original === todo.value) linkedEvents.value = result;
  } catch (e) {
    if (original === todo.value) error.value = String(e);
  } finally {
    dayPending.value = false;
  }
}
const media = ref<InstanceType<typeof Media>>();
const library = ref<InstanceType<typeof LibraryReview>>();
const reading = ref<InstanceType<typeof Reading>>();
const inboxView = ref<InstanceType<typeof Inbox>>();
const offline = ref<InstanceType<typeof OfflineNotes>>();
const mini = ref<InstanceType<typeof MiniData>>();
const light = ref<InstanceType<typeof LightApps>>();
const sites = ref<InstanceType<typeof Sites>>();
const pages = [
  '今日工作台',
  '统一收集箱',
  '排期与统计',
  '项目空间',
  'Mini 数据库',
  '跨目录笔记',
  '阅读与摘录',
  '媒体与识别',
  '离线笔记',
  '关系地图',
  '文档站',
  '轻应用',
  '资料与隐私',
];
const projectSelected = ref('');
const tabs = ref<HTMLElement>();
const page = ref(pages[0]),
  model = ref<StudioSnapshot>(),
  todo = ref<ToDooSnapshot>(),
  error = ref(''),
  notice = ref(''),
  loading = ref(false),
  saving = ref(false),
  dirty = ref(false),
  drag = ref(-1);
watch(
  page,
  () => {
    const strip = tabs.value;
    const current = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !current) return;
    const bounds = strip.getBoundingClientRect();
    const selected = current.getBoundingClientRect();
    if (selected.left < bounds.left || selected.right > bounds.right) {
      strip.scrollLeft += (selected.left + selected.right - bounds.left - bounds.right) / 2;
    }
  },
  { flush: 'post' },
);
const entries = computed(() => {
  const result: TreeEntry[] = [];
  function walk(tree: TreeEntry[]) {
    for (const e of tree)
      if (e.type === 'folder') walk(e.children || []);
      else result.push(e);
  }
  walk(props.tree);
  return result;
});
const links = computed(() => [
  ...entries.value
    .filter((e) => e.id)
    .map((e) => ({ id: (e.type === 'note' ? 'note:' : 'file:') + e.id, title: e.path })),
  ...(todo.value?.tasks || []).map((t) => ({ id: 'task:' + t.id, title: '任务 · ' + t.title })),
]);
const now = ref(Date.now());
let dayClock: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  dayClock = setInterval(() => {
    now.value = Date.now();
  }, 60000);
});
onBeforeUnmount(() => clearInterval(dayClock));
const agenda = computed(() =>
  todo.value ? studioDay(todo.value, new Date(now.value)) : undefined,
);
const today = computed(
  () => agenda.value?.today || new Intl.DateTimeFormat('sv-SE').format(now.value),
);
const taskNames = computed(() => new Map(todo.value?.tasks.map((t) => [t.id, t.title])));
const taskTitle = (id: string) => taskNames.value.get(id) || '未载入任务';
const icons: Record<string, string> = {
  今天: 'task',
  日程: 'calendar',
  习惯: 'star',
  收集箱: 'folder',
  最近工作: 'file',
  通知: 'list',
};
const visited = computed(() => {
  const names = new Map(links.value.map((l) => [l.id, l.title]));
  return (props.recentVisits || [])
    .filter((id) => names.has(id))
    .map((id) => ({ id, title: names.get(id) }))
    .slice(0, 6);
});
function openVisited(value: string) {
  const id = value.slice(value.indexOf(':') + 1);
  if (value.startsWith('note:')) emit('open', id);
  else if (value.startsWith('file:')) emit('file', id);
  else emit('task', id);
}
const recent = computed(() =>
  newestEntries(
    entries.value.filter((e) => e.type === 'note' && e.id),
    8,
  ),
);
function resetLayout() {
  if (!model.value || saving.value) return;
  drag.value = -1;
  model.value.data.layout = emptyStudio().layout;
  void save();
}
const inbox = computed(() =>
  model.value ? collectInbox(entries.value, model.value.data, todo.value) : [],
);
function openCollected(item: InboxItem) {
  if (!item.id) return;
  if (item.section === 'notes') emit('open', item.id);
  else if (item.section === 'tasks') emit('task', item.id);
  else emit('file', item.id);
}
async function load() {
  if (
    saving.value ||
    loading.value ||
    (dirty.value && !confirm('丢弃工作台尚未保存的更改并重新载入？'))
  )
    return;
  loading.value = true;
  error.value = '';
  notice.value = '';
  try {
    const snapshot = await api<StudioSnapshot>('/api/studio');
    model.value = snapshot;
    dirty.value = false;
    linkedEvents.value = undefined;
    try {
      todo.value = await api<ToDooSnapshot>(
        '/api/to-doo/state?kinds=list,task,occurrence,timeBlock,calendarEvent,habit,habitEntry,focusSession,reminderEvent&limit=1000',
      );
      try {
        if (todo.value)
          linkedEvents.value = await loadAgendaLinks(todo.value, snapshot.data.projects, (url) =>
            api<ToDooSnapshot>(url),
          );
      } catch (e) {
        notice.value = String(e);
      }
    } catch {
      todo.value = undefined;
      notice.value = 'To Doo 暂不可用，任务统计未载入。';
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    loading.value = false;
  }
}
async function save() {
  dirty.value = true;
  if (!model.value || saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    while (dirty.value) {
      dirty.value = false;
      const result = await api<{ version: number }>('/api/studio', 'PUT', model.value);
      model.value.version = result.version;
    }
  } catch (e) {
    dirty.value = true;
    error.value = String(e);
  } finally {
    saving.value = false;
  }
}
function reorder(to: number) {
  const layout = model.value?.data.layout;
  if (!layout || drag.value < 0) return;
  layout.splice(to, 0, ...layout.splice(drag.value, 1));
  drag.value = -1;
  void save();
}
function updated(id: string) {
  window.dispatchEvent(new CustomEvent('dooknow-workspace-changed', { detail: { noteId: id } }));
}
function exportCopy() {
  download(new Blob([JSON.stringify(model.value?.data, null, 2)]), '工作台编辑副本.json');
}
function requestLeave() {
  return (
    (planner.value?.requestLeave() ?? true) &&
    (projectsView.value?.requestLeave() ?? true) &&
    (offline.value?.requestLeave() ?? true) &&
    (media.value?.requestLeave() ?? true) &&
    (library.value?.requestLeave() ?? true) &&
    (reading.value?.requestLeave() ?? true) &&
    (inboxView.value?.requestLeave() ?? true) &&
    (mini.value?.requestLeave?.() ?? true) &&
    (light.value?.requestLeave() ?? true) &&
    (sites.value?.requestLeave() ?? true) &&
    !saving.value &&
    (!dirty.value || confirm('工作台有未保存的修改，仍要离开吗？'))
  );
}
defineExpose({
  hasUnsavedChanges: () =>
    !!planner.value?.hasUnsavedChanges() ||
    !!projectsView.value?.hasUnsavedChanges() ||
    !!offline.value?.hasUnsavedChanges() ||
    !!media.value?.hasUnsavedChanges() ||
    !!library.value?.hasUnsavedChanges() ||
    !!reading.value?.hasUnsavedChanges() ||
    !!inboxView.value?.hasUnsavedChanges() ||
    !!mini.value?.hasUnsavedChanges?.() ||
    !!light.value?.hasUnsavedChanges() ||
    !!sites.value?.hasUnsavedChanges() ||
    dirty.value ||
    saving.value,
  requestLeave,
});
onMounted(load);
</script>
<template>
  <div class="studio">
    <div class="line studio-head">
      <button @click="requestLeave() && emit('close')">‹ 应用</button>
      <h1>个人工作台</h1>
      <span class="status">{{
        loading ? '载入中' : saving ? '正在保存' : dirty ? '有未保存的修改' : model ? '已同步' : ''
      }}</span
      ><button
        @click="load"
        :disabled="
          loading ||
          saving ||
          !!sites ||
          !!light ||
          !!mini?.hasUnsavedChanges?.() ||
          !!projectsView?.hasUnsavedChanges() ||
          !!media?.hasUnsavedChanges() ||
          !!library?.hasUnsavedChanges() ||
          !!reading?.hasUnsavedChanges() ||
          !!inboxView?.hasUnsavedChanges() ||
          !!offline?.hasUnsavedChanges() ||
          !!planner?.hasUnsavedChanges()
        "
      >
        刷新
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="line" v-if="dirty && model && !saving">
      <button @click="save">重试保存</button><button @click="exportCopy">导出编辑副本</button>
    </div>
    <nav ref="tabs" class="line studio-nav" aria-label="工作台功能">
      <button
        v-for="p in pages"
        :key="p"
        :aria-pressed="page === p"
        @click="page !== p && requestLeave() && (page = p)"
      >
        {{ p }}
      </button>
    </nav>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-else-if="todo?.page.truncated">任务仅统计当前已载入的数据。</p>
    <template v-if="model && (!loading || page === '轻应用')">
      <MiniData
        ref="mini"
        :scope="model.scope"
        :saving="saving"
        @link="openVisited"
        v-if="page === 'Mini 数据库'"
        :data="model.data"
        :links="links"
        :files="entries.filter((e) => e.type !== 'note').map((e) => e.path)"
        @save="save" />
      <template v-else-if="page === '排期与统计'"
        ><Planner
          ref="planner"
          v-if="todo"
          :todo="todo"
          :projects="model.data.projects"
          :scope="model.scope"
          :today="today"
          @task="(id) => emit('task', id)"
          @refresh="load"
      /></template>
      <Relations
        :todo="linkedEvents || todo"
        :entries="entries"
        :scope="model.scope"
        @file="(id: string) => emit('file', id)"
        @calendar="(date) => emit('calendar', date)"
        @project="
          (id) => {
            if (requestLeave()) {
              projectSelected = id;
              page = '项目空间';
            }
          }
        "
        v-else-if="page === '关系地图'"
        :data="model.data"
        :links="links"
        @save="save"
        @open="(id: string, line?: number) => emit('open', id, line)"
        @task="(id) => emit('task', id)"
        @ask="(req) => emit('ask', req)" />
      <Projects
        :selected="projectSelected"
        @select="(id) => (projectSelected = id)"
        @calendar="(date) => emit('calendar', date)"
        @file="(id: string) => emit('file', id)"
        @ask="(req) => emit('ask', req)"
        v-else-if="page === '项目空间'"
        :data="model.data"
        :entries="entries"
        :todo="linkedEvents || todo"
        ref="projectsView"
        :day-pending="dayPending"
        @date="fetchProjectDate"
        @open="(id) => emit('open', id)"
        @task="(id) => emit('task', id)"
        @save="save" />
      <OfflineNotes
        ref="offline"
        v-else-if="page === '离线笔记'"
        :scope="model.scope"
        :entries="entries"
        @updated="(id) => updated(id)" />
      <LightApps
        @refresh="load"
        v-else-if="page === '轻应用'"
        ref="light"
        :key="model.scope"
        :data="model.data"
        :dirty="dirty"
        :saving="saving || loading"
        @ask="(req) => emit('ask', req)"
        @save="save" />
      <Sites v-else-if="page === '文档站'" ref="sites" :entries="entries" />
      <Media
        ref="media"
        v-else-if="page === '媒体与识别'"
        :scope="model.scope"
        :entries="entries"
        @open="(id) => emit('open', id)" />
      <Inbox
        v-else-if="page === '统一收集箱'"
        ref="inboxView"
        :data="model.data"
        :items="inbox"
        :saving="saving || dirty"
        @open="openCollected"
        @save="save"
        @updated="updated"
        @quick="(id) => emit('quick', id)"
        @projects="requestLeave() && (page = '项目空间')" />
      <Reading
        ref="reading"
        :saving="saving || loading"
        @clip="(clip) => emit('clip', clip)"
        @file="(id, page) => emit('file', id, page)"
        v-else-if="page === '阅读与摘录'"
        :data="model.data"
        :entries="entries"
        @save="save"
        @open="(id, line) => emit('open', id, line)" />
      <CrossFolders
        :draft-scope="draftScope"
        v-else-if="page === '跨目录笔记'"
        :entries="entries"
        :scope="model.scope"
        @open="(id) => emit('open', id)" />
      <LibraryReview
        v-else-if="page === '资料与隐私'"
        ref="library"
        :scope="model.scope"
        @settings="(id) => emit('settings', id)"
        @open="(id) => emit('open', id)" />
      <template v-else>
        <div class="line today-actions">
          <strong>{{ today }}</strong
          ><button class="accent" @click="emit('quick', 'note')">新建笔记</button
          ><button @click="emit('quick', 'whiteboard')">新建白板</button
          ><button @click="emit('quick', 'task')">新建任务</button
          ><button @click="emit('quick', 'schedule')">新建日程</button
          ><button @click="emit('task')">任务清单</button
          ><button @click="emit('quick', 'calendar')">日程日历</button>
        </div>
        <details class="layout-toggle">
          <summary>调整首页布局</summary>
          <button :disabled="saving" @click="resetLayout">恢复默认布局</button>
          <div
            class="line"
            v-for="(w, i) in model.data.layout"
            :key="w.name"
            draggable="true"
            @dragstart="drag = i"
            @dragover.prevent
            @drop.prevent="reorder(i)"
            @dragend="drag = -1"
          >
            <strong>⠿ {{ w.name }}</strong
            ><label><input type="checkbox" v-model="w.hidden" @change="save" />隐藏</label
            ><label><input type="checkbox" v-model="w.wide" @change="save" />整行</label
            ><button
              :disabled="!i"
              @click="
                drag = i;
                reorder(i - 1);
              "
            >
              上移
            </button>
          </div>
        </details>
        <div class="grid">
          <section
            v-for="w in model.data.layout.filter((i) => !i.hidden)"
            :key="w.name"
            class="tile"
            :class="{ wide: w.wide }"
          >
            <h3 class="widget-title">
              <Icon :name="icons[w.name] || 'file'" :size="17" />{{ w.name }}
            </h3>
            <template v-if="w.name === '今天'"
              ><button
                class="item"
                v-for="o in agenda?.due"
                :key="o.id"
                @click="emit('task', o.taskId, o.id)"
              >
                {{ o.titleOverride || taskTitle(o.taskId) }}
              </button>
              <p v-if="agenda && !agenda.due.length">暂无今日待办</p></template
            >
            <template v-else-if="w.name === '日程'"
              ><button
                class="item"
                v-for="e in agenda?.schedule"
                :key="e.id"
                @click="emit('calendar', today)"
              >
                {{ e.time }} · {{ e.title || '任务时间块' }}
              </button>
              <p v-if="agenda && !agenda.schedule.length">暂无今日日程</p></template
            >
            <template v-else-if="w.name === '习惯'"
              ><p v-for="h in agenda?.habits" :key="h.id">
                {{ h.name }} · {{ h.status }}<span v-if="h.date !== today">（{{ h.date }}）</span>
              </p>
              <p v-if="agenda && !agenda.habits.length">今日没有计划习惯</p></template
            >
            <template v-else-if="w.name === '收集箱'">
              <template v-for="item in inbox.slice(0, 8)" :key="item.key">
                <button v-if="item.id" class="item" @click="openCollected(item)">
                  {{ item.section === 'tasks' ? '任务 · ' : '' }}{{ item.title }}
                </button>
                <a
                  v-else
                  class="item"
                  :href="'/api/library-files/download?path=' + encodeURIComponent(item.path)"
                  download
                  >下载 · {{ item.title }}</a
                >
              </template>
              <button @click="page = '统一收集箱'">整理全部 {{ inbox.length }} 项</button>
            </template>
            <template v-else-if="w.name === '最近工作'"
              ><button class="item" v-for="v in visited" :key="v.id" @click="openVisited(v.id)">
                {{ v.title }}</button
              ><small v-if="visited.length">最近修改</small
              ><button class="item" v-for="e in recent" :key="e.id" @click="emit('open', e.id!)">
                {{ e.name }}</button
              ><button
                class="item"
                v-for="t in todo?.tasks
                  .slice()
                  .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
                  .slice(0, 4)"
                :key="t.id"
                @click="emit('task', t.id)"
              >
                {{ t.title }}
              </button></template
            >
            <Notifications
              v-else
              :scope="model.scope"
              @thread="(id) => emit('ask', { threadId: id, job: 'ask', question: '', noteIds: [] })"
              @action="
                (key) => {
                  if (key === 'flow') page = '轻应用';
                  else if (key === 'status') emit('settings', 'status');
                  else emit('quick', 'notifications');
                }
              "
            />
          </section></div></template
    ></template>
  </div>
</template>
