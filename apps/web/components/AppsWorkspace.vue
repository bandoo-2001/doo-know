<script setup lang="ts">
import type { AiLaunch, AiCitation, AiOrganization } from '../../../shared/ai-contracts';
import type { TaskIdea } from '../../../shared/studio-targets';
import type { ToDooReminderCard } from '../../../shared/to-doo-reminders';
import type { ToDooFilter } from '../../../shared/to-doo-contracts';
import type { MediaSource } from '../studio/media-source';
import { asyncPanel } from '../async-panel';
import { computed, watch, ref, defineAsyncComponent, defineComponent, h } from 'vue';
import { graphNavigation } from './graph/graph-navigation';
import AppsHome from './AppsHome.vue';
import type { TreeEntry } from '../../../shared/contracts';
import type { BlogSection, BlogWorkbench } from '../blog-workbench';
import type { ToDooAppSection, ToDooRouteSelection, WorkspaceRoute } from '../navigation';
import { studioPage } from '../studio/pages';
import '../blog.css';
import '../to-doo-tokens.css';
import { type AppLocation, type WorkspaceAppId } from '../app-shortcuts';
import { useWorkspaceMainMenu, type WorkspaceMainMenuDefinition } from '../workspace-main-menu';
import ToDooLoadingState from './to-doo/ToDooLoadingState.vue';
import ToDooAppLoadError from './to-doo/ToDooAppLoadError.vue';
const ToolWorkspace = asyncPanel(() => import('../studio/tools/ToolWorkspace.vue'));
const toolWorkspace = ref<InstanceType<typeof ToolWorkspace>>();
const Studio = asyncPanel(() => import('../studio/Studio.vue'));
const studio = ref<InstanceType<typeof Studio>>();
const AssistantWorkspace = asyncPanel(() => import('./ai/AssistantWorkspace.vue'));
const assistant = ref<InstanceType<typeof AssistantWorkspace>>();
const AppManagement = asyncPanel(() => import('./AppManagement.vue'));
const management = ref<InstanceType<typeof AppManagement>>();
const destination = computed(() => ({ app: props.app, ...props.location }));
const page = computed(() => studioPage(destination.value));
const BlogWorkspace = asyncPanel(() => import('./BlogWorkspace.vue'));
const ToDooWorkspace = defineAsyncComponent({
  loader: () => import('./ToDooWorkspace.vue'),
  loadingComponent: defineComponent({
    inheritAttrs: false,
    setup: () => () =>
      h(ToDooLoadingState, {
        section: props.section as ToDooAppSection,
        onBack: () => emit('return-app'),
      }),
  }),
  errorComponent: defineComponent({
    inheritAttrs: false,
    setup: () => () => h(ToDooAppLoadError, { onBack: () => emit('return-app') }),
  }),
  delay: 150,
});
const GraphWorkspace = defineAsyncComponent(() => import('./GraphWorkspace.vue'));

type Selection = ToDooRouteSelection;
const toDooRef = ref<{
  hasUnsavedChanges(): boolean;
  requestLeave(): Promise<boolean>;
  requestSectionLeave?(section: ToDooAppSection): Promise<boolean>;
}>();
const graphRef = ref<InstanceType<typeof GraphWorkspace>>();
const currentApp = computed(
  () =>
    toolWorkspace.value ||
    studio.value ||
    management.value ||
    assistant.value ||
    toDooRef.value ||
    graphRef.value,
);
const props = defineProps<{
  recentVisits?: string[];
  refreshTree?: () => Promise<void>;
  mediaSource?: MediaSource;
  noteId?: string;
  originLabel?: string;
  compact: boolean;
  launch?: AiLaunch;
  location: AppLocation;
  draftScope?: import('../drafts').DraftScope;
  app?: WorkspaceRoute['app'];
  section: BlogSection | ToDooAppSection;
  selection?: Selection;
  tree: TreeEntry[];
  model: BlogWorkbench;
  pinnedApps: readonly WorkspaceAppId[];
}>();

const emit = defineEmits<{
  ask: [input: AiLaunch];
  clip: [value: NonNullable<ReturnType<typeof import('../incoming-clip').takeClip>>];
  navigate: [
    app: WorkspaceRoute['app'],
    section?: BlogSection | ToDooAppSection,
    selection?: Selection,
  ];
  'open-file': [id: string, page?: number];
  'open-note': [id: string, line?: number];
  'note-created': [id: string];
  refresh: [];
  'task-drafts': [items: TaskIdea[]];
  reminder: [card: ToDooReminderCard];
  conflict: [id?: string];
  recognize: [source: MediaSource];
  insert: [text: string];
  'toggle-pin': [app: WorkspaceAppId];
  favorite: [id?: WorkspaceAppId];
  reorder: [id: WorkspaceAppId, step: -1 | 1];
  shortcut: [id: WorkspaceAppId];
  go: [route: WorkspaceRoute];
  locate: [location: AppLocation, replace?: boolean];
  cite: [source: AiCitation];
  organize: [source: AiCitation, proposal: AiOrganization];
  move: [source: AiCitation, path: string];
  'menu-select': [];
  'return-app': [];
  'open-mcp-settings': [];
  settings: [id: string];
  quick: [id: string];
}>();
const plannerOrigin = ref<WorkspaceRoute>();
const plannerFilter = ref<ToDooFilter>();
const graphDestination = ref<string>();
const graphAnchor = computed(() => props.location.graphNote || props.noteId);
function plan(selection: ToDooRouteSelection, filter: ToDooFilter) {
  plannerOrigin.value = {
    app: 'to-doo',
    appSection: props.section as ToDooAppSection,
    ...props.selection,
    ...selection,
  };
  plannerFilter.value = filter;
  emit('go', {
    app: 'to-doo',
    tool: 'planner',
    date: selection?.date,
    list: selection?.list,
    calendarView: selection?.calendarView,
  });
}
const backLabel = computed(() => {
  if (props.location.tool === 'planner' && plannerOrigin.value)
    return (
      '返回' +
      (({ calendar: '日历', timeline: '时间线', stats: '复盘' } as Record<string, string>)[
        plannerOrigin.value.appSection || ''
      ] || '任务')
    );
  if (props.location.tool === 'relations') return '返回图谱';
  if (props.location.event) return '返回工作台';
  if (['cross', 'offline', 'sync'].includes(props.location.tool || '') || props.mediaSource)
    return props.originLabel;
  return '';
});
function fromPage(route: WorkspaceRoute) {
  if (props.location.tool === 'relations' && !route.tool && (!route.app || route.app === 'graph')) {
    emit('go', { app: 'graph', graphNote: props.location.graphNote });
    return;
  }
  if (
    props.location.tool === 'planner' &&
    ((!route.app && !route.tool && plannerOrigin.value) ||
      (route.app === 'to-doo' && !route.tool && !route.appSection))
  ) {
    emit(
      'go',
      plannerOrigin.value || {
        app: 'to-doo',
        appSection: props.selection?.date ? 'calendar' : 'tasks',
        ...props.selection,
      },
    );
    return;
  }
  if (!route.app && !route.tool) {
    if (props.location.event) return emit('go', { tool: 'today' });
    if (backLabel.value) return emit('return-app');
  }
  emit('go', route);
}
watch(
  () => props.app,
  (app) => {
    if (app !== 'to-doo') {
      plannerOrigin.value = undefined;
      plannerFilter.value = undefined;
    }
  },
);
defineExpose({
  // The async component ref can temporarily point to its loading placeholder.
  hasUnsavedChanges: () => !!currentApp.value?.hasUnsavedChanges?.(),
  requestLeave: async () => (await currentApp.value?.requestLeave?.()) ?? true,
  requestSectionLeave: async (section: ToDooAppSection) =>
    props.app !== 'to-doo' ||
    !toDooRef.value?.requestSectionLeave ||
    (await toDooRef.value.requestSectionLeave(section)),
});
const hostedNavigation = useWorkspaceMainMenu(
  computed<WorkspaceMainMenuDefinition | undefined>(() => {
    if (props.location.tool === 'relations')
      return graphNavigation('relations', (id) => {
        if (id === 'relations') return;
        graphDestination.value = id;
        fromPage({ app: 'graph' });
      });
    if (props.location.tool === 'planner')
      return {
        id: 'to-doo-planner',
        label: 'To Doo',
        icon: 'task',
        activeId: 'planner',
        items: [
          { id: 'today', label: '今天', icon: 'calendar' },
          { id: 'inbox', label: '收集箱', icon: 'download' },
          { id: 'calendar', label: '日历', icon: 'calendar' },
          { id: 'planner', label: '排期', icon: 'stats' },
          { id: 'tasks', label: '任务', icon: 'task' },
          { id: 'timeline', label: '时间线', icon: 'list' },
          { id: 'matrix', label: '四象限', icon: 'matrix' },
          { id: 'focus', label: '专注', icon: 'focus' },
          { id: 'habits', label: '习惯', icon: 'habits' },
          { id: 'anniversaries', label: '纪念日', icon: 'anniversaries' },
          { id: 'stats', label: '复盘', icon: 'stats' },
        ],
        utilities: [
          { id: 'notifications', label: '通知', icon: 'notifications' },
          { id: 'settings', label: '设置', icon: 'settings' },
        ],
        onSelect(id) {
          if (id === 'planner') return;
          if (id === 'today' || id === 'inbox') {
            emit('navigate', 'to-doo', 'tasks', { taskFilter: id });
            return;
          }
          if (plannerOrigin.value?.appSection === id) return fromPage({ app: 'to-doo' });
          const source = plannerOrigin.value || props.selection;
          const selection =
            id === 'calendar' || id === 'timeline'
              ? { date: source?.date, calendarView: source?.calendarView, list: source?.list }
              : {};
          emit('navigate', 'to-doo', id as ToDooAppSection, selection);
        },
      };
    if (props.location.tool || (props.app !== 'blog' && props.app !== 'to-doo')) return undefined;
    if (props.app === 'to-doo') {
      const activeId = ['tasks', 'board', 'overview'].includes(props.section)
        ? 'tasks'
        : props.section === 'timeline'
          ? 'calendar'
          : props.section;
      return {
        id: 'to-doo',
        label: 'To Doo',
        navigationMode: 'embedded',
        icon: 'task',
        activeId,
        items: [
          { id: 'tasks', label: '任务', icon: 'task' },
          { id: 'calendar', label: '日历', icon: 'calendar' },
          { id: 'matrix', label: '四象限', icon: 'matrix' },
          { id: 'focus', label: '专注', icon: 'focus' },
          { id: 'habits', label: '习惯', icon: 'habits' },
          { id: 'anniversaries', label: '纪念日', icon: 'anniversaries' },
          { id: 'stats', label: '复盘', title: '统计与复盘', icon: 'stats' },
        ],
        utilities: [
          { id: 'notifications', label: '通知', title: '通知中心', icon: 'notifications' },
          { id: 'settings', label: '设置', title: 'To Doo 设置', icon: 'settings' },
        ],
        onSelect(id) {
          const selection: Selection = ['tasks', 'board', 'matrix', 'overview'].includes(id)
            ? { list: props.selection?.list, taskFilter: props.selection?.taskFilter }
            : ['calendar', 'timeline'].includes(id)
              ? { date: props.selection?.date, calendarView: props.selection?.calendarView }
              : {};
          emit('navigate', 'to-doo', id as ToDooAppSection, selection);
        },
      };
    }
    return {
      id: 'blog',
      label: '博客',
      icon: 'book',
      activeId: props.section,
      items: [
        { id: 'overview', label: '概览', icon: 'apps' },
        { id: 'articles', label: '文章', icon: 'file' },
        { id: 'design', label: '装修主页', icon: 'monitor' },
        { id: 'taxonomy', label: '分类与标签', icon: 'list' },
        { id: 'publish', label: '发布中心', icon: 'monitor', separated: true },
      ],
      utilities: [{ id: 'settings', label: '站点设置', icon: 'settings' }],
      onSelect: (id) =>
        id === 'publish'
          ? emit('go', { app: 'blog', tool: 'public' })
          : emit('navigate', 'blog', id as BlogSection),
    };
  }),
);
watch(
  () => props.app === 'blog' && !props.location.tool,
  (editor) => {
    if (editor) void props.model.load();
  },
  { immediate: true },
);
watch(
  () => props.location.post,
  (id) => {
    if (id && props.app === 'blog') void props.model.select(id);
  },
  { immediate: true },
);
</script>
<template>
  <ToolWorkspace
    v-if="app === 'light-apps' && location.run"
    :key="location.run"
    :id="location.run"
    :view-id="location.toolView"
    @select-view="(toolView, replace) => emit('locate', {run: location.run, toolView}, replace)"
    ref="toolWorkspace"
    @go="emit('go', $event)"
  />
  <Studio
    v-else-if="page"
    :key="app || (location.tool === 'inbox' ? 'today' : location.tool)"
    ref="studio"
    :page="page"
    :destination="destination"
    :previous="plannerOrigin || selection"
    :back-label="backLabel"
    :media-source="mediaSource"
    @recognize="(s) => emit('recognize', s)"
    @insert="(text) => emit('insert', text)"
    @reminder="(card) => emit('reminder', card)"
    @conflict="(id) => emit('conflict', id)"
    @task-drafts="(items) => emit('task-drafts', items)"
    :tree="tree"
    :recent-visits="recentVisits"
    :refresh-tree="refreshTree"
    :draft-scope="draftScope"
    @go="fromPage"
    @locate="(location, replace) => emit('locate', location, replace)"
    @calendar="(date) => emit('navigate', 'to-doo', 'calendar', { date, calendarView: 'week' })"
    @clip="(clip) => emit('clip', clip)"
    @file="(id, page) => emit('open-file', id, page)"
    @ask="(req) => emit('ask', req)"
    @open="(id, line) => emit('open-note', id, line)"
    @quick="(id) => emit('quick', id)"
    @settings="(id) => emit('settings', id)"
    @task="
      (id, occurrence) =>
        emit('navigate', 'to-doo', 'tasks', id ? { task: id, occurrence } : undefined)
    "
  />
  <AppManagement
    v-else-if="location.tool"
    ref="management"
    :destination="destination"
    @go="emit('go', $event)"
    @open="emit('open-note', $event)"
    @changed="emit('refresh')"
    @settings="emit('settings', $event)"
  />
  <AssistantWorkspace
    v-else-if="app === 'assistant'"
    ref="assistant"
    :tree="tree"
    :draft-scope="draftScope"
    :launch="launch"
    @close="emit('return-app')"
    @settings="emit('settings', 'ai')"
    @cite="emit('cite', $event)"
    @refresh="emit('refresh')"
    @organize="(source, proposal) => emit('organize', source, proposal)"
    @move="(source, path) => emit('move', source, path)"
  />
  <BlogWorkspace
    v-else-if="app === 'blog'"
    :section="section as BlogSection"
    :tree="tree"
    :model="model"
    :hosted-navigation="hostedNavigation"
    @section="emit('navigate', 'blog', $event)"
    @back="emit('navigate', undefined)"
    @open-note="emit('open-note', $event)"
  />
  <ToDooWorkspace
    v-else-if="app === 'to-doo'"
    ref="toDooRef"
    @planner="plan"
    :initial-filter="plannerFilter"
    :section="section as ToDooAppSection"
    :selection="selection"
    :hosted-navigation="hostedNavigation"
    :tree="tree"
    @navigate="(next, value) => emit('navigate', 'to-doo', next, value)"
    @open-note="(id, line) => emit('open-note', id, line)"
    @back="emit('return-app')"
    @note-created="emit('note-created', $event)"
    @open-mcp-settings="emit('open-mcp-settings')"
  />
  <GraphWorkspace
    v-else-if="app === 'graph'"
    ref="graphRef"
    :note-id="graphAnchor"
    :initial-focus="location.graphNote"
    :initial-panel="graphDestination"
    @ready="graphDestination = undefined"
    @relations="
      (id) => emit('go', { app: 'graph', tool: 'relations', graphNote: id || graphAnchor })
    "
    :tree="tree"
    @menu-select="emit('menu-select')"
    @back="emit('navigate', undefined)"
    @open-note="(id, line) => emit('open-note', id, line)"
  />
  <AppsHome
    v-else
    :pinned-apps="pinnedApps"
    :compact="compact"
    @workbench="emit('go', { tool: 'today' })"
    @open="(id) => emit('shortcut', id)"
    @reorder="(id, step) => emit('reorder', id, step)"
    @favorite="(id) => emit('favorite', id)"
    @pin="(id) => emit('toggle-pin', id)"
  />
</template>
