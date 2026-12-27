<script setup lang="ts">
import type { AiLaunch, AiCitation, AiOrganization } from '../../../shared/ai-contracts';
import { asyncPanel } from '../async-panel';
import { computed, watch, ref, defineAsyncComponent, defineComponent, h } from 'vue';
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
</script>
<template>
  <ToolWorkspace
    v-if="app === 'light-apps' && location.run"
    :key="location.run"
    :id="location.run"
    ref="toolWorkspace"
    @go="emit('go', $event)"
  />
  <Studio
    v-else-if="page"
    :key="app || (location.tool === 'inbox' ? 'today' : location.tool)"
    ref="studio"
    :page="page"
    :destination="destination"
    :tree="tree"
    :recent-visits="recentVisits"
    :draft-scope="draftScope"
    @go="emit('go', $event)"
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
    @planner="emit('go', { app: 'to-doo', tool: 'planner' })"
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
    @relations="emit('go', { app: 'graph', tool: 'relations' })"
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
