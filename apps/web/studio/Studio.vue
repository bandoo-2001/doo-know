<script setup lang="ts">
import type { AiLaunch } from '../../../shared/ai-contracts';
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import type { TaskIdea } from '../../../shared/studio-targets';
import type { MediaSource } from './media-source';
import Icon from '../components/Icon.vue';
import { api } from '../api';
import type { TreeEntry } from '../../../shared/contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import type { StudioSnapshot } from '../../../shared/studio';
import { loadAgendaLinks } from './project-agenda';
import { toDooLocalDate } from '../to-doo-workbench';
import { download } from './browser';
import OfflineNotes from '../components/OfflineNotes.vue';
import { collectInbox, type InboxItem } from './inbox';
import type { PublicationTarget } from './publication-catalog';
import type { StudioPage } from './pages';
import AppSectionNav from '../components/AppSectionNav.vue';
import type { WorkspaceRoute } from '../navigation';
import type { AppLocation } from '../app-catalog';
import { asyncPanel } from '../async-panel';
import './studio.css';
import { readStudio, useStudioSave } from './use-studio-save';
import StudioConflicts from './StudioConflicts.vue';
import StudioStorage from './StudioStorage.vue';
import { completeTaskPages } from './task-pages';

// Load each editor only when opened.
const Inbox = asyncPanel(() => import('./Inbox.vue'));
const Media = asyncPanel(() => import('./Media.vue'));
const Sites = asyncPanel(() => import('./Sites.vue'));
const Reading = asyncPanel(() => import('./Reading.vue'));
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
  refreshTree?: () => Promise<void>;
  draftScope?: import('../drafts').DraftScope;
}>();
const emit = defineEmits<{
  'task-drafts': [items: TaskIdea[]];
  insert: [text: string];
  file: [id: string, page?: number];
  ask: [input: AiLaunch];
  open: [id: string, line?: number];
  task: [id?: string, occurrence?: string];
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
  taskProgress = ref('');
const {
  initialize,
  saving,
  dirty,
  problem,
  cached,
  conflicts,
  resolve,
  save,
  pendingCopy,
  unreadableDraft,
  discardUnreadable,
} = useStudioSave(model);
let mounted = true;
onBeforeUnmount(() => (mounted = false));
function publication(target: PublicationTarget, id?: string) {
  if (target === 'blog')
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
  if (page.value !== '项目空间' && page.value !== '排期与统计') return;
  dayClock = setInterval(() => {
    now.value = Date.now();
  }, 60000);
});
onBeforeUnmount(() => clearInterval(dayClock));
const today = computed(() => toDooLocalDate(new Date(now.value), todo.value?.settings.timeZone));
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
  if (saving.value || loading.value || (dirty.value && !confirm('丢弃尚未保存的更改并重新载入？')))
    return;
  loading.value = true;
  error.value = '';
  notice.value = '';
  try {
    const snapshot = await readStudio();
    if (!mounted) return;
    initialize(snapshot);
    if (isInbox.value || page.value === '项目空间' || page.value === '阅读与摘录') {
      try {
        await props.refreshTree?.();
      } catch {
        error.value = '目录暂未更新，仍显示上次的笔记和文件。';
      }
    }
    linkedEvents.value = undefined;
    if (!['统一收集箱', '知识图谱', '项目空间', '排期与统计'].includes(page.value)) return;
    await refreshTasks(snapshot, false);
  } catch (e) {
    error.value = String(e);
  } finally {
    loading.value = false;
  }
}
const lastChecked = ref('');
// Only the active editor owns a draft. Never remount it during a background check.
const activeEditor = ref<{ hasUnsavedChanges?(): boolean; requestLeave?(): boolean }>();
const editing = computed(() => !!activeEditor.value?.hasUnsavedChanges?.());
const updateMessage = ref('');
const refreshing = ref(false);
const isInbox = computed(() => page.value === '统一收集箱');
let pendingRefresh = false;
function checked() {
  lastChecked.value = new Date().toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  updateMessage.value = '';
}
const blocked = () =>
  saving.value || dirty.value || editing.value || loading.value || dayPending.value;
async function refreshTasks(snapshot: StudioSnapshot, background: boolean) {
  const original = model.value;
  const version = original?.version;
  const current = () => mounted && model.value === original && version === original?.version;
  let message = '';
  try {
    let next = await api<ToDooSnapshot>(
      isInbox.value
        ? '/api/to-doo/state?kind=task&listIds=inbox&limit=500'
        : '/api/to-doo/state?kinds=list,task,occurrence,timeBlock,calendarEvent,habit,habitEntry,focusSession,reminderEvent&limit=1000',
    );
    if (page.value !== '排期与统计') {
      try {
        next = await completeTaskPages(
          next,
          (url) => api<ToDooSnapshot>(isInbox.value ? url + '&listIds=inbox' : url),
          {
            isCurrent: current,
            progress: (n, max) => {
              if (!background) taskProgress.value = '补全任务记录 ' + n + ' / ' + max;
            },
          },
        );
      } catch (e) {
        message = '仅显示已载入部分，请刷新后核对。' + (e instanceof Error ? e.message : '');
      } finally {
        taskProgress.value = '';
      }
    }
    if (!current()) return;
    let links: ToDooSnapshot | undefined;
    try {
      if (!isInbox.value)
        links = await loadAgendaLinks(next, snapshot.data.projects, (url) =>
          api<ToDooSnapshot>(url),
        );
    } catch {
      message += '部分关联日程暂未载入，请刷新核对。';
    }
    if (!current()) return;
    if (background && blocked()) return deferRefresh();
    if (background && snapshot !== original) initialize(snapshot);
    todo.value = next;
    linkedEvents.value = links;
    notice.value = message;
    checked();
  } catch {
    if (!current()) return;
    if (background) updateMessage.value = '未能获取最新任务，仍显示上次数据。';
    else {
      todo.value = undefined;
      notice.value = 'To Doo 暂不可用，任务统计未载入。';
    }
  }
}
function deferRefresh() {
  pendingRefresh = true;
  updateMessage.value = '其他页面有更新，当前输入已保留。处理完编辑后将自动刷新。';
}
async function checkLatest(force = false) {
  const previous = model.value;
  if (mounted && previous && !document.hidden && !loading.value && page.value === '阅读与摘录') {
    try {
      await props.refreshTree?.();
      error.value = '';
    } catch {
      error.value = '原文目录未能刷新，摘录位置可能已变化。';
    }
    return;
  }
  if (!mounted || document.hidden || !previous || (!isInbox.value && page.value !== '项目空间'))
    return;
  if (loading.value || refreshing.value) {
    pendingRefresh = true;
    return;
  }
  refreshing.value = true;
  pendingRefresh = false;
  const version = previous.version;
  try {
    const [head, tasks] = await Promise.all([
      api<{ scope: string; version: number }>('/api/studio/revision'),
      api<Pick<ToDooSnapshot, 'version' | 'datasetId'>>('/api/to-doo/state?kind=list&limit=1'),
      props.refreshTree?.(),
    ]);
    if (!mounted || previous !== model.value || version !== previous.version) return;
    if (head.scope !== previous.scope || (todo.value && tasks.datasetId !== todo.value.datasetId)) {
      updateMessage.value = '知识库或任务数据集已切换，请重新打开当前页面。';
      return;
    }
    error.value = '';
    const changed = head.version !== previous.version;
    if (
      (!force || blocked()) &&
      !changed &&
      tasks.version === todo.value?.version &&
      !notice.value
    ) {
      checked();
      return;
    }
    if (blocked()) return deferRefresh();
    const latest = changed ? await readStudio() : previous;
    if (previous !== model.value || version !== previous.version || !mounted) return;
    if (latest.scope !== previous.scope) throw Error('知识库已切换');
    if (blocked()) return deferRefresh();
    await refreshTasks(latest, true);
  } catch {
    if (mounted) updateMessage.value = '更新检查未完成，仍显示上次数据。';
  } finally {
    refreshing.value = false;
    if (pendingRefresh && !blocked()) scheduleRefresh();
  }
}
let refreshTimer: ReturnType<typeof setTimeout>;
function scheduleRefresh() {
  if (!mounted) return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void checkLatest(), 120);
}
watch(page, scheduleRefresh);
watch(blocked, (value) => {
  if (!value && pendingRefresh) scheduleRefresh();
});
const refreshEvents = ['focus', 'online', 'pageshow', 'dooknow-to-doo-changed'];
onMounted(() => {
  for (const name of refreshEvents) window.addEventListener(name, scheduleRefresh);
  document.addEventListener('visibilitychange', scheduleRefresh);
});
onBeforeUnmount(() => {
  clearTimeout(refreshTimer);
  for (const name of refreshEvents) window.removeEventListener(name, scheduleRefresh);
  document.removeEventListener('visibilitychange', scheduleRefresh);
});
function updated(id: string) {
  window.dispatchEvent(new CustomEvent('dooknow-workspace-changed', { detail: { noteId: id } }));
}
function exportCopy() {
  const state = model.value;
  if (!state) return;
  download(new Blob([JSON.stringify(state.data, null, 2)]), '资料编辑副本.json');
}
function exportPending() {
  download(
    new Blob([unreadableDraft.value || pendingCopy()], { type: 'application/json' }),
    '资料待提交修改.json',
  );
}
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
    <AppSectionNav :destination="destination" :back-label="backLabel" @go="emit('go', $event)">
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
        v-if="page !== '文档站'"
        type="button"
        class="studio-refresh"
        aria-label="刷新"
        title="刷新"
        @click="isInbox && model ? checkLatest(true) : load()"
        :disabled="loading || saving || refreshing || (editing && !isInbox)"
      >
        <Icon name="refresh" :size="16" />
      </button>
    </AppSectionNav>
    <div v-if="isInbox || page === '项目空间'" class="studio-data-time">
      <span v-if="updateMessage" role="status">{{ updateMessage }}</span>
      <span v-else-if="lastChecked">任务数据 · {{ lastChecked }} 核对</span>
      <button v-if="updateMessage" class="quiet" :disabled="refreshing" @click="checkLatest()">
        重新核对
      </button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <section v-if="problem && model && !saving" class="studio-recovery" role="alert">
      <strong>{{ problem }}</strong>
      <div v-if="unreadableDraft" class="ui-toolbar">
        <button @click="exportPending">下载待核对内容</button>
        <button @click="discardUnreadable">丢弃上次修改</button>
      </div>
      <StudioConflicts
        v-if="conflicts.length"
        :scope="model.scope"
        :entries="conflicts"
        @resolve="resolve"
      />
      <div class="ui-toolbar" v-if="dirty">
        <button v-if="!conflicts.length" class="accent" @click="save">重试保存</button>
        <button @click="exportPending">仅导出待提交修改</button>
        <button @click="exportCopy">导出编辑副本</button>
        <small>{{
          cached
            ? '本页已暂存，尚未写入服务器'
            : '暂存失败，修改仅保留在当前页面。请先导出，切勿刷新。'
        }}</small>
      </div>
    </section>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-else-if="todo?.page?.truncated">任务仅统计当前已载入的数据。</p>
    <template v-if="model && !unreadableDraft && !loading">
      <template v-if="page === '排期与统计'"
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
        :initial-note-id="destination.graphNote"
        :discovery="destination.tool === 'discover'"
        @explore="(graphNote) => emit('go', { app: 'graph', tool: 'relations', graphNote })"
        @anchor="(id) => emit('locate', { graphNote: id }, true)"
        ref="activeEditor"
        :todo="linkedEvents || todo"
        :entries="entries"
        :scope="model.scope"
        @file="(id: string) => emit('file', id)"
        @calendar="(date) => emit('calendar', date)"
        @project="(id) => emit('go', { app: 'projects', project: id })"
        v-else-if="page === '知识图谱'"
        :data="model.data"
        :links="links"
        @save="save"
        @open="(id: string, line?: number) => emit('open', id, line)"
        @task="(id) => emit('task', id)"
        @ask="(req) => emit('ask', req)"
      />
      <Projects
        @updated="
          (id) => {
            updated(id);
            void refreshTree?.();
          }
        "
        :saving="saving"
        :dirty="dirty"
        :version="model.version"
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
        @task="(id, occurrence) => emit('task', id, occurrence)"
        @save="save"
      />
      <OfflineNotes
        ref="activeEditor"
        v-else-if="page === '离线笔记'"
        :scope="model.scope"
        :entries="entries"
        @updated="(id) => updated(id)"
      />
      <Sites
        v-else-if="page === '文档站'"
        ref="activeEditor"
        :entries="entries"
        :selected="destination.site"
        @select="(site, replace) => emit('locate', { site }, replace)"
      />
      <Media
        ref="activeEditor"
        :key="destination.tool"
        :source="mediaSource"
        @ask="req=>emit('ask',req)"
        @insert="(text) => emit('insert', text)"
        :mode="destination.tool === 'ocr' ? 'ocr' : 'reading'"
        v-else-if="page === '媒体与识别'"
        :scope="model.scope"
        :entries="entries"
        @open="(id) => emit('open', id)"
      />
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
        @projects="emit('go', { app: 'projects' })"
      />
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
        @open="(id, line) => emit('open', id, line)"
      />
      <CrossFolders
        :draft-scope="draftScope"
        v-else-if="page === '跨目录笔记'"
        :entries="entries"
        :scope="model.scope"
        @open="(id) => emit('open', id)"
      />
      <LibraryReview
        v-else-if="page === '公开范围' || page === '同步设置'"
        :entries="entries"
        :section="page"
        :key="page"
        @navigate="publication"
        @open="(id) => emit('open', id)"
      />
    </template>
  </div>
</template>
