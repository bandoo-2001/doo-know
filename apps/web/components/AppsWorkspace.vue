<script setup lang="ts">
import type { AiLaunch, AiCitation, AiOrganization } from '../../../shared/ai-contracts';
import type { TaskIdea } from '../../../shared/studio-targets';
import type { ToDooFilter } from '../../../shared/to-doo-contracts';
import type { MediaSource } from '../studio/media-source';
import { asyncPanel } from '../async-panel';
import { computed, watch, ref, defineAsyncComponent, defineComponent, h } from 'vue';
import { graphNavigation } from './graph/graph-navigation';
import type { TreeEntry } from '../../../shared/contracts';
import type { BlogSection, BlogWorkbench } from '../blog-workbench';
import type { ToDooAppSection, ToDooRouteSelection, WorkspaceRoute } from '../navigation';
import { studioPage } from '../studio/pages';
import '../blog.css';
import '../to-doo-tokens.css';
import { type AppLocation } from '../app-shortcuts';
import { useWorkspaceMainMenu, type WorkspaceMainMenuDefinition } from '../workspace-main-menu';
import ToDooLoadingState from './to-doo/ToDooLoadingState.vue';
import ToDooAppLoadError from './to-doo/ToDooAppLoadError.vue';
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
  () => studio.value || management.value || assistant.value || toDooRef.value || graphRef.value,
);
const props = defineProps<{
  refreshTree?: () => Promise<void>;
  mediaSource?: MediaSource;
  noteId?: string;
  originLabel?: string;
  launch?: AiLaunch;
  location: AppLocation;
  draftScope?: import('../drafts').DraftScope;
  app?: WorkspaceRoute['app'];
  section: BlogSection | ToDooAppSection;
  selection?: Selection;
  tree: TreeEntry[];
  model: BlogWorkbench;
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
  insert: [text: string];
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
  if (props.app === 'graph') return '返回概念关系';
  return props.originLabel;
});
function fromPage(route: WorkspaceRoute) {
  if (props.app === 'graph' && !route.tool && (!route.app || route.app === 'graph')) {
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
  if (!route.app && !route.tool) return emit('return-app');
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
    if (props.app === 'graph' && props.location.tool)
      return graphNavigation(props.location.tool, (id) => {
        if (id === props.location.tool) return;
        const graphNote = props.location.graphNote;
        if (id === 'relations' || id === 'discover')
          return emit('go', { app: 'graph', tool: id, graphNote });
        if (id === 'notes' || id === 'knowledge')
          return emit('go', { app: 'graph', graphNote, graphView: id });
        graphDestination.value = id;
        emit('go', { app: 'graph', graphNote });
      });
    if (props.location.tool === 'planner')
      return {
        id: 'to-doo-planner',
        label: 'To Doo',
        icon: 'task',
        activeId: 'planner',
        items: [
          { id: 'tasks', label: '任务', icon: 'task' },
          { id: 'calendar', label: '日历', icon: 'calendar' },
          { id: 'planner', label: '排期', icon: 'stats' },
          { id: 'stats', label: '复盘', icon: 'stats' },
        ],
        utilities: [
          { id: 'notifications', label: '通知', icon: 'notifications' },
          { id: 'settings', label: '设置', icon: 'settings' },
        ],
        onSelect(id) {
          if (id === 'planner') return;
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
      const activeId = ['tasks', 'board', 'matrix', 'timeline', 'overview'].includes(props.section)
        ? 'tasks'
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
        { id: 'publish', label: '分享与发布', icon: 'monitor', separated: true },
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
  <Studio
    v-if="page"
    :key="app || location.tool"
    ref="studio"
    :page="page"
    :destination="destination"
    :previous="plannerOrigin || selection"
    :back-label="backLabel"
    :media-source="mediaSource"
    @insert="(text) => emit('insert', text)"
    @task-drafts="(items) => emit('task-drafts', items)"
    :tree="tree"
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
    @task="
      (id, occurrence) =>
        emit('navigate', 'to-doo', 'tasks', id ? { task: id, occurrence } : undefined)
    "
  />
  <AppManagement
    v-else-if="location.tool"
    ref="management"
    :destination="destination"
    @go="fromPage"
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
    @back="emit('return-app')"
    @open-note="emit('open-note', $event)"
  />
  <ToDooWorkspace
    v-else-if="app === 'to-doo'"
    ref="toDooRef"
    @planner="plan"
    @project="(id) => emit('go', { app: 'projects', project: id })"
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
    @ask-assistant="request=>emit('ask',request)"
    ref="graphRef"
    :note-id="graphAnchor"
    :initial-focus="location.graphNote"
    :graph-location="location"
    @update:graph-location="
      (next) => {
        if (next?.tool)
          emit('go', { app: 'graph', ...next, graphNote: next.graphNote || graphAnchor });
        else if (next) emit('locate', next);
      }
    "
    :initial-panel="graphDestination"
    @ready="graphDestination = undefined"
    @relations="
      (id) => emit('go', { app: 'graph', tool: 'relations', graphNote: id || graphAnchor })
    "
    :tree="tree"
    @menu-select="emit('menu-select')"
    @back="emit('return-app')"
    @open-note="(id, line) => emit('open-note', id, line)"
  />
</template>
