<script setup lang="ts">
import type { AiLaunch } from '../../../shared/ai-contracts';
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { newestEntries } from '../notebook-home';
import type { TaskIdea } from '../../../shared/studio-targets';
import type { ToDooReminderCard } from '../../../shared/to-doo-reminders';
import type { MediaSource } from './media-source';
import ObjectShortcuts from '../components/ObjectShortcuts.vue';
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
import Inbox from './Inbox.vue';
import { collectInbox, type InboxItem } from './inbox';
import type { StudioPage } from './pages';
import AppSectionNav from '../components/AppSectionNav.vue';
import type { WorkspaceRoute } from '../navigation';
import type { AppLocation } from '../app-catalog';
import { asyncPanel } from '../async-panel';
import './studio.css';
import { useStudioSave } from './use-studio-save';
import StudioStorage from './StudioStorage.vue';
import { completeTaskPages } from './task-pages';

// The dashboard and inbox share a snapshot. Load each independent editor only when opened.
const Media = asyncPanel(() => import('./Media.vue'));
const LightApps = asyncPanel(() => import('./LightApps.vue'));
const Sites = asyncPanel(() => import('./Sites.vue'));
const Reading = asyncPanel(() => import('./Reading.vue'));
const MiniData = asyncPanel(() => import('./MiniData.vue'));
const Planner = asyncPanel(() => import('./Planner.vue'));
const Relations = asyncPanel(() => import('./Relations.vue'));
const Projects = asyncPanel(() => import('./Projects.vue'));
const LibraryReview = asyncPanel(() => import('./LibraryReview.vue'));
const CrossFolders = asyncPanel(() => import('./CrossFolders.vue'));

const props = defineProps<{
  page: StudioPage;
  previous?: WorkspaceRoute;
  mediaSource?: MediaSource;
  backLabel?: string;
  destination: WorkspaceRoute;
  tree: TreeEntry[];
  recentVisits?: string[];
  draftScope?: import('../drafts').DraftScope;
}>();
const emit = defineEmits<{
  'task-drafts': [items: TaskIdea[]];
  reminder: [card: ToDooReminderCard];
  conflict: [id?: string];
  recognize: [source: MediaSource];
  insert: [text: string];
  file: [id: string, page?: number];
  ask: [input: AiLaunch];
  open: [id: string, line?: number];
  task: [id?: string, occurrence?: string];
  settings: [id: string];
  calendar: [date: string];
  quick: [id: string];
  clip: [value: NonNullable<ReturnType<typeof import('../incoming-clip').takeClip>>];
  go: [route: WorkspaceRoute];
  locate: [location: AppLocation, replace?: boolean];
}>();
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
const page = computed(() => props.page);
const model = ref<StudioSnapshot>(),
  todo = ref<ToDooSnapshot>(),
  error = ref(''),
  notice = ref(''),
  loading = ref(false),
  taskProgress = ref(''),
  drag = ref(-1);
const { initialize, saving, dirty, problem, cached, conflicts, resolve, save } =
  useStudioSave(model);
let mounted = true;
onBeforeUnmount(() => (mounted = false));
function publication(target: 'blog' | 'sites' | 'light-apps' | 'shares' | 'folders', id?: string) {
  if (target === 'light-apps') emit('go', { app: target, form: id });
  else if (target === 'blog')
    emit('go', { app: 'blog', ...(id ? { appSection: 'articles', post: id } : {}) });
  else emit('go', { app: 'blog', tool: target, site: id });
}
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
  习惯: 'habits',
  收集箱: 'download',
  最近工作: 'file',
  通知: 'notifications',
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
const expandedWidgets = ref(new Set<string>());
const previewSize = 4;
function toggleWidget(name: string) {
  if (expandedWidgets.value.has(name)) expandedWidgets.value.delete(name);
  else expandedWidgets.value.add(name);
}
function preview<T>(name: string, items: T[] | undefined) {
  return expandedWidgets.value.has(name) ? items : items?.slice(0, previewSize);
}
const recentWork = computed(() => {
  const items = visited.value.map((v) => ({ ...v, kind: '访问' }));
  const edits = [
    ...recent.value.map((e) => ({
      id: 'note:' + e.id,
      title: e.name,
      kind: '笔记',
      at: e.updatedAt || '',
    })),
    ...(todo.value?.tasks || [])
      .filter((t) => !t.archivedAt && !t.deletedAt)
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 4)
      .map((t) => ({ id: 'task:' + t.id, title: t.title, kind: '任务', at: t.updatedAt })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const seen = new Set(items.map((item) => item.id));
  const collected = new Set(inbox.value.slice(0, 4).map((item) => item.id));
  // Keep recently accessed work first. Avoid showing the same documents in adjacent summaries.
  const changes = edits.filter((entry) => !seen.has(entry.id));
  if (!model.value?.data.layout.find((w) => w.name === '收集箱' && !w.hidden))
    return [...items, ...changes];
  const duplicate = (e: (typeof changes)[number]) => collected.has(e.id.slice(5));
  return [...items, ...changes.filter((e) => !duplicate(e)), ...changes.filter(duplicate)];
});
const widgetSizes = computed<Record<string, number>>(() => ({
  今天: agenda.value?.due.length ?? 0,
  日程: agenda.value?.schedule.length ?? 0,
  习惯: agenda.value?.habits.length ?? 0,
  最近工作: recentWork.value.length,
}));
const todayLabel = computed(() =>
  new Intl.DateTimeFormat('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    timeZone: 'UTC',
  }).format(new Date(today.value + 'T12:00:00Z')),
);
function resetLayout() {
  if (!model.value || saving.value) return;
  drag.value = -1;
  expandedWidgets.value.clear();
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
    if (!mounted) return;
    initialize(snapshot);
    linkedEvents.value = undefined;
    if (
      !['今日工作台', '统一收集箱', '关系地图', '项目空间', '排期与统计', 'Mini 数据库'].includes(
        page.value,
      )
    )
      return;
    try {
      todo.value = await api<ToDooSnapshot>(
        '/api/to-doo/state?kinds=list,task,occurrence,timeBlock,calendarEvent,habit,habitEntry,focusSession,reminderEvent&limit=1000',
      );
      if (page.value !== '排期与统计') {
        try {
          todo.value = await completeTaskPages(todo.value, (url) => api<ToDooSnapshot>(url), {
            isCurrent: () => mounted,
            progress: (n, max) => (taskProgress.value = '补全任务记录 ' + n + ' / ' + max),
          });
        } catch (e) {
          notice.value = '仅显示已载入部分，请刷新后核对。' + (e instanceof Error ? e.message : '');
        } finally {
          taskProgress.value = '';
        }
      }
      try {
        if (todo.value && mounted)
          linkedEvents.value = await loadAgendaLinks(
            todo.value,
            model.value!.data.projects,
            (url) => api<ToDooSnapshot>(url),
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
function reorder(to: number, from = drag.value) {
  const layout = model.value?.data.layout;
  drag.value = -1;
  if (!layout || from < 0 || from === to || to < 0 || to >= layout.length) return;
  layout.splice(to, 0, ...layout.splice(from, 1));
  void save();
}
function updated(id: string) {
  window.dispatchEvent(new CustomEvent('dooknow-workspace-changed', { detail: { noteId: id } }));
}
function exportCopy() {
  download(new Blob([JSON.stringify(model.value?.data, null, 2)]), '工作台编辑副本.json');
}
// Only the active page can own a draft. Async placeholders have no editor methods.
const activeEditor = ref<{ hasUnsavedChanges?(): boolean; requestLeave?(): boolean }>();
const editing = computed(() => !!activeEditor.value?.hasUnsavedChanges?.());
defineExpose({
  hasUnsavedChanges: () => editing.value || dirty.value || saving.value,
  requestLeave: () =>
    !saving.value &&
    (activeEditor.value?.requestLeave?.() ?? true) &&
    (!dirty.value ||
      confirm(
        cached.value
          ? '还有未提交的修改，已在本标签页暂存。继续离开？'
          : '本页修改尚未保存，离开可能丢失。确认离开？',
      )),
});
onMounted(load);
</script>
<template>
  <div class="studio app-section-page">
    <AppSectionNav
      :destination="destination"
      :back-label="backLabel"
      @go="emit('go', $event)"
      @settings="emit('settings', $event)"
    >
      <StudioStorage v-if="model" :data="model.data" />
      <span
        class="status"
        :class="{ synced: model && !loading && !saving && !dirty && !editing }"
        >{{
          loading
            ? taskProgress || '载入中'
            : saving
              ? '正在保存'
              : dirty
                ? '未提交'
                : editing
                  ? '正在编辑'
                  : model
                    ? '已同步'
                    : ''
        }}</span
      ><button
        v-if="page !== '文档站' && page !== '轻应用'"
        type="button"
        class="studio-refresh"
        aria-label="刷新"
        title="刷新"
        @click="load"
        :disabled="loading || saving || editing"
      >
        <Icon name="refresh" :size="16" />
      </button>
    </AppSectionNav>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="problem && model && !saving" class="studio-recovery" role="alert">
      <strong>{{ problem }}</strong>
      <div v-if="conflicts.length" class="conflict-records">
        <article v-for="(entry, i) in conflicts" :key="i">
          <b>{{ entry.path }}</b>
          <div>本页　{{ entry.local }}</div>
          <div>服务器　{{ entry.remote }}</div>
        </article>
      </div>
      <div class="ui-toolbar" v-if="dirty">
        <template v-if="conflicts.length">
          <button @click="resolve('local')">冲突用本页</button
          ><button @click="resolve('remote')">冲突用服务器</button>
        </template>
        <button v-else class="accent" @click="save">重试保存</button>
        <button @click="exportCopy">导出编辑副本</button>
        <small>{{ cached ? '本页已暂存，尚未写入服务器' : '仅保留在当前页面' }}</small>
      </div>
    </section>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-else-if="todo?.page.truncated">任务仅统计当前已载入的数据。</p>
    <template v-if="model && (!loading || page === '轻应用')">
      <MiniData
        :version="model.version"
        :dirty="dirty"
        ref="activeEditor"
        :location="destination"
        @locate="(location, replace) => emit('locate', location, replace)"
        :scope="model.scope"
        :saving="saving"
        @link="openVisited"
        @design="(id) => emit('go', { app: 'light-apps', form: id })"
        v-if="page === 'Mini 数据库'"
        :data="model.data"
        :links="links"
        :files="entries.filter((e) => e.type !== 'note').map((e) => e.path)"
        @save="save" />
      <template v-else-if="page === '排期与统计'"
        ><Planner
          ref="activeEditor"
          :initial-date="previous?.date"
          :initial-list="previous?.list"
          v-if="todo"
          :todo="todo"
          :projects="model.data.projects"
          :scope="model.scope"
          :today="today"
          @task="(id) => emit('task', id)"
          @refresh="load"
      /></template>
      <Relations
        ref="activeEditor"
        :todo="linkedEvents || todo"
        :entries="entries"
        :scope="model.scope"
        @file="(id: string) => emit('file', id)"
        @calendar="(date) => emit('calendar', date)"
        @project="(id) => emit('go', { app: 'projects', project: id })"
        v-else-if="page === '关系地图'"
        :data="model.data"
        :links="links"
        @save="save"
        @open="(id: string, line?: number) => emit('open', id, line)"
        @task="(id) => emit('task', id)"
        @ask="(req) => emit('ask', req)" />
      <Projects
        :scope="model.scope"
        :selected="destination.project"
        @list="
          (id) => emit('go', { app: 'to-doo', appSection: 'tasks', list: id, taskFilter: 'all' })
        "
        @select="(project, replace) => emit('locate', { project }, replace)"
        @calendar="(date) => emit('calendar', date)"
        @file="(id: string) => emit('file', id)"
        @ask="(req) => emit('ask', req)"
        v-else-if="page === '项目空间'"
        :data="model.data"
        :entries="entries"
        :todo="linkedEvents || todo"
        ref="activeEditor"
        :today="today"
        :day-pending="dayPending"
        @date="fetchProjectDate"
        @open="(id) => emit('open', id)"
        @task="(id) => emit('task', id)"
        @save="save" />
      <OfflineNotes
        ref="activeEditor"
        v-else-if="page === '离线笔记'"
        :scope="model.scope"
        :entries="entries"
        @updated="(id) => updated(id)" />
      <LightApps
        @refresh="load"
        v-else-if="page === '轻应用'"
        ref="activeEditor"
        :scope="model.scope"
        :version="model.version"
        @open="(id) => emit('go', { app: 'light-apps', run: id })"
        @settings="emit('settings', 'ai')"
        :selected="destination.form"
        :event-id="destination.event"
        @select="(form) => emit('locate', { form })"
        :key="model.scope"
        :data="model.data"
        :dirty="dirty"
        :saving="saving || loading"
        @ask="(req) => emit('ask', req)"
        @save="save" />
      <Sites
        v-else-if="page === '文档站'"
        ref="activeEditor"
        :entries="entries"
        :selected="destination.site"
        @select="(site, replace) => emit('locate', { site }, replace)" />
      <Media
        ref="activeEditor"
        :key="destination.tool"
        :source="mediaSource"
        @insert="(text) => emit('insert', text)"
        :mode="destination.tool === 'ocr' ? 'ocr' : 'reading'"
        v-else-if="page === '媒体与识别'"
        :scope="model.scope"
        :entries="entries"
        @open="(id) => emit('open', id)" />
      <Inbox
        :scope="model.scope"
        :dirty="dirty"
        :version="model.version"
        v-else-if="page === '统一收集箱'"
        ref="activeEditor"
        :data="model.data"
        :items="inbox"
        :saving="saving || dirty"
        @task-drafts="(items) => emit('task-drafts', items)"
        @open="openCollected"
        @save="save"
        @updated="updated"
        @quick="(id) => emit('quick', id)"
        @projects="emit('go', { app: 'projects' })" />
      <Reading
        :scope="model.scope"
        ref="activeEditor"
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
        :entries="entries"
        v-else-if="page === '资料与隐私'"
        ref="activeEditor"
        :key="destination.tool || 'files'"
        :section="
          destination.tool === 'public'
            ? '公开范围'
            : destination.tool === 'sync'
              ? '同步设置'
              : '文件检查'
        "
        @recognize="(value) => emit('recognize', value)"
        @navigate="publication"
        :scope="model.scope"
        @settings="(id) => emit('settings', id)"
        @open="(id) => emit('open', id)" />
      <template v-else>
        <div class="today-actions ui-section-heading">
          <div>
            <strong :title="today">{{ todayLabel }}</strong>
            <p v-if="agenda">
              {{ agenda.due.length }} 项今日待办 · {{ agenda.schedule.length }} 个日程 ·
              {{ agenda.habits.filter((h) => h.status === '待打卡').length }} 项待打卡
            </p>
          </div>
          <div class="ui-toolbar">
            <button class="accent" @click="emit('quick', 'note')">
              <Icon name="plus" :size="15" />新建笔记
            </button>
            <button @click="emit('quick', 'task')"><Icon name="task" :size="16" />新建任务</button>
            <button @click="emit('quick', 'schedule')">
              <Icon name="calendar" :size="16" />新建日程
            </button>
            <button @click="emit('quick', 'whiteboard')">
              <Icon name="matrix" :size="16" />新建白板
            </button>
          </div>
        </div>
        <div class="today-tools">
          <ObjectShortcuts />
          <details class="layout-toggle">
            <summary>调整首页布局</summary>
            <button :disabled="saving" @click="resetLayout">恢复默认布局</button>
            <div
              class="layout-widget"
              v-for="(w, i) in model.data.layout"
              :key="w.name"
              role="group"
              :aria-label="w.name"
              draggable="true"
              @dragstart="drag = i"
              @dragover.prevent
              @drop.prevent="reorder(i)"
              @dragend="drag = -1"
            >
              <strong><Icon :name="icons[w.name] || 'file'" :size="16" />{{ w.name }}</strong>
              <label><input type="checkbox" v-model="w.hidden" @change="save" />隐藏</label>
              <label><input type="checkbox" v-model="w.wide" @change="save" />整行</label>
              <button :disabled="!i" @click="reorder(i - 1, i)">上移</button>
              <button :disabled="i === model.data.layout.length - 1" @click="reorder(i + 1, i)">
                下移
              </button>
            </div>
          </details>
        </div>
        <p v-if="model.data.layout.every((w) => w.hidden)">
          已隐藏全部卡片。展开“调整首页布局”可重新显示，或恢复默认布局。
        </p>
        <div class="grid today-grid">
          <section
            v-for="w in model.data.layout.filter((i) => !i.hidden)"
            :key="w.name"
            :data-widget="w.name"
            class="tile"
            :class="{ wide: w.wide }"
          >
            <div class="ui-section-heading">
              <h3 class="widget-title">
                <Icon :name="icons[w.name] || 'file'" :size="17" />{{ w.name }}
              </h3>
              <button class="quiet" v-if="w.name === '今天'" @click="emit('task')">任务清单</button>
              <button
                class="quiet"
                v-else-if="w.name === '日程'"
                @click="emit('quick', 'calendar')"
              >
                日程日历
              </button>
              <button
                class="quiet"
                v-else-if="w.name === '习惯'"
                @click="emit('go', { app: 'to-doo', appSection: 'habits' })"
              >
                习惯打卡
              </button>
              <button
                class="quiet"
                v-else-if="w.name === '收集箱'"
                @click="emit('go', { tool: 'inbox' })"
              >
                整理全部 {{ inbox.length }} 项
              </button>
            </div>
            <template v-if="w.name === '今天'"
              ><button
                class="item"
                v-for="o in preview(w.name, agenda?.due)"
                :key="o.id"
                :title="o.titleOverride || taskTitle(o.taskId)"
                @click="emit('task', o.taskId, o.id)"
              >
                {{ o.titleOverride || taskTitle(o.taskId) }}
              </button>
              <p v-if="agenda && !agenda.due.length">暂无今日待办</p></template
            >
            <template v-else-if="w.name === '日程'"
              ><button
                class="item"
                v-for="e in preview(w.name, agenda?.schedule)"
                :key="e.id"
                :title="e.title || '任务时间块'"
                @click="emit('calendar', today)"
              >
                <time>{{ e.time }}</time> {{ e.title || '任务时间块' }}
              </button>
              <p v-if="agenda && !agenda.schedule.length">暂无今日日程</p></template
            >
            <template v-else-if="w.name === '习惯'"
              ><p class="habit-brief" v-for="h in preview(w.name, agenda?.habits)" :key="h.id">
                <span
                  >{{ h.name }}<span v-if="h.date !== today">（{{ h.date }}）</span></span
                >
                <span :class="{ logged: h.status === '已记录' }">{{ h.status }}</span>
              </p>
              <p v-if="agenda && !agenda.habits.length">今日没有计划习惯</p></template
            >
            <template v-else-if="w.name === '收集箱'">
              <template v-for="item in inbox.slice(0, 4)" :key="item.key">
                <button
                  v-if="item.id"
                  class="item"
                  :title="item.title"
                  @click="openCollected(item)"
                >
                  <small>{{
                    item.section === 'tasks' ? '任务' : item.section === 'files' ? '文件' : '笔记'
                  }}</small>
                  {{ item.title }}
                </button>
                <a
                  v-else
                  class="item"
                  :href="'/api/library-files/download?path=' + encodeURIComponent(item.path)"
                  download
                  >下载 · {{ item.title }}</a
                >
              </template>
              <p v-if="!inbox.length">收集箱暂无资料</p>
            </template>
            <template v-else-if="w.name === '最近工作'">
              <button
                class="item"
                v-for="v in preview(w.name, recentWork)"
                :key="v.id"
                :title="v.title"
                @click="openVisited(v.id)"
              >
                <small>{{ v.kind }}</small> {{ v.title }}
              </button>
              <p v-if="!recentWork.length">暂无最近访问或修改</p>
            </template>
            <Notifications
              v-else
              :scope="model.scope"
              @thread="(id) => emit('ask', { threadId: id, job: 'ask', question: '', noteIds: [] })"
              @reminder="(card) => emit('reminder', card)"
              @action="
                (key, id) => {
                  if (key === 'flow') emit('go', { app: 'light-apps', event: id });
                  else if (key === 'status') emit('conflict', id);
                  else emit('quick', 'notifications');
                }
              "
            />
            <button
              v-if="widgetSizes[w.name] > previewSize"
              class="quiet widget-more"
              :aria-expanded="expandedWidgets.has(w.name)"
              @click="toggleWidget(w.name)"
            >
              {{ expandedWidgets.has(w.name) ? '收起' : '查看全部 ' + widgetSizes[w.name] + ' 项' }}
            </button>
          </section>
        </div></template
      ></template
    >
  </div>
</template>
