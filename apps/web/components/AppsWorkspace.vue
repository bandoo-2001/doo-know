<script setup lang="ts">
import type {AiLaunch} from '../../../shared/ai-contracts';
import { asyncPanel } from '../async-panel';
import { computed, watch, ref, defineAsyncComponent, defineComponent, h } from 'vue';
import Icon from './Icon.vue';
import type { TreeEntry } from '../../../shared/contracts';
import type { BlogSection, BlogWorkbench } from '../blog-workbench';
import type { ToDooAppSection, ToDooRouteSelection, WorkspaceRoute } from '../navigation';
import '../blog.css';
import '../to-doo-tokens.css';
import { workspaceApps, type WorkspaceAppId } from '../app-shortcuts';
import { useWorkspaceMainMenu, type WorkspaceMainMenuDefinition } from '../workspace-main-menu';
import ToDooLoadingState from './to-doo/ToDooLoadingState.vue';
import ToDooAppLoadError from './to-doo/ToDooAppLoadError.vue';
const Studio = asyncPanel(()=>import('../studio/Studio.vue'));
const studioOpen=ref(false),studio=ref<InstanceType<typeof Studio>>();
const BlogWorkspace = asyncPanel(() => import('./BlogWorkspace.vue'));
const ToDooWorkspace = defineAsyncComponent({
  loader: () => import('./ToDooWorkspace.vue'),
  loadingComponent: defineComponent({
    inheritAttrs: false,
    setup: () => () => h(ToDooLoadingState, {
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
const currentApp = computed(() =>
  props.app === 'to-doo'
    ? toDooRef.value
    : props.app === 'graph'
      ? graphRef.value
      : undefined,
);
const props = defineProps<{
  recentVisits?:string[];
  draftScope?:import('../drafts').DraftScope;
  app?: WorkspaceRoute['app'];
  section: BlogSection | ToDooAppSection;
  selection?: Selection;
  tree: TreeEntry[];
  model: BlogWorkbench;
  pinnedApps: readonly WorkspaceAppId[];
}>();
watch(()=>props.app,()=>studioOpen.value=false);
const emit = defineEmits<{ask:[input:AiLaunch];
  clip: [value: NonNullable<ReturnType<typeof import('../incoming-clip').takeClip>>];
  navigate: [
    app: WorkspaceRoute['app'],
    section?: BlogSection | ToDooAppSection,
    selection?: Selection,
  ];
  'open-file':[id:string,page?:number];
  'open-note': [id: string, line?: number];
  'note-created': [id: string];
  'toggle-pin': [app: WorkspaceAppId];
  'menu-select': [];
  'return-app': [];
  'open-mcp-settings': [];
  settings:[id:string];quick:[id:string];
}>();
defineExpose({
  // The async component ref can temporarily point to its loading placeholder.
  hasUnsavedChanges: () => !!studio.value?.hasUnsavedChanges?.() || !!currentApp.value?.hasUnsavedChanges?.(),
  requestLeave: async () => studio.value?.requestLeave?.() ?? (await currentApp.value?.requestLeave?.()) ?? true,
  requestSectionLeave: async (section: ToDooAppSection) =>
    props.app !== 'to-doo' ||
    !toDooRef.value?.requestSectionLeave ||
    (await toDooRef.value.requestSectionLeave(section)),
});
const hostedNavigation = useWorkspaceMainMenu(
  computed<WorkspaceMainMenuDefinition | undefined>(() => {
    if (!props.app || props.app === 'graph') return undefined;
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
      ],
      utilities: [{ id: 'settings', label: '站点设置', icon: 'settings' }],
      onSelect: (id) => emit('navigate', 'blog', id as BlogSection),
    };
  }),
);
watch(
  () => props.app,
  (app) => {
    if (app === 'blog') void props.model.load();
  },
  { immediate: true },
);
</script>
<template>
  <BlogWorkspace
    v-if="app === 'blog'"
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
    :tree="tree"
    @menu-select="emit('menu-select')"
    @back="emit('navigate', undefined)"
    @open-note="(id, line) => emit('open-note', id, line)"
  />
  <Studio @calendar="date=>emit('navigate','to-doo','calendar',{date,calendarView:'week'})" @clip="clip=>emit('clip', clip)" :recent-visits="recentVisits" :draft-scope="draftScope" @file="(id,page)=>emit('open-file',id,page)" @ask="req=>emit('ask',req)" v-else-if="studioOpen" ref="studio" :tree="tree" @close="studioOpen=false" @open="(id,line)=>emit('open-note',id,line)" @quick="id=>emit('quick',id)" @settings="id=>emit('settings',id)" @task="(id,occurrence)=>emit('navigate','to-doo','tasks',id?{task:id,occurrence}:undefined)" />
  <section v-else class="apps-home" aria-labelledby="apps-title">
    <div class="apps-content">
      <h1 id="apps-title">应用</h1>
      <button class="app-open-button" type="button" style="margin-bottom:20px" @click="studioOpen=true">个人工作台 · 项目空间 · Mini 数据库</button>
      <div class="apps-grid">
        <article
          v-for="item in workspaceApps"
          :key="item.id"
          class="app-card"
          :data-app="item.id"
          :aria-labelledby="`app-name-${item.id}`"
        >
          <div class="app-card-art" aria-hidden="true">
            <div v-if="item.id === 'graph'" class="app-art-graph">
              <span v-for="branch in 6" :key="branch" class="app-art-branch"></span>
              <span class="app-art-node"><Icon name="file" :size="18" /></span>
            </div>
            <div v-else-if="item.id === 'blog'" class="app-art-blog">
              <div class="app-art-sheet">
                <div class="app-art-cover"></div>
                <span class="app-art-line"></span>
                <span class="app-art-line"></span>
              </div>
            </div>
            <div v-else class="app-art-tasks">
              <div class="app-art-checklist">
                <div v-for="row in 3" :key="row" class="app-art-task">
                  <span><Icon v-if="row < 3" name="check" :size="10" /></span>
                  <span class="app-art-line"></span>
                </div>
              </div>
              <span class="app-art-calendar"><Icon name="calendar" :size="20" /></span>
            </div>
          </div>
          <div class="app-card-body">
            <div class="app-card-heading">
              <span class="app-card-icon"><Icon :name="item.icon" :size="20" /></span>
              <h2 :id="`app-name-${item.id}`">{{ item.name }}</h2>
            </div>
            <p :id="`app-description-${item.id}`">{{ item.description }}</p>
          </div>
          <div class="app-card-actions">
            <button
              class="app-open-button"
              type="button"
              :aria-labelledby="`app-open-${item.id} app-name-${item.id} app-description-${item.id}`"
              @click="emit('navigate', item.id, item.id === 'to-doo' ? undefined : 'overview')"
            >
              <span :id="`app-open-${item.id}`">打开</span>
              <Icon name="forward" :size="15" />
            </button>
            <button
              class="app-pin-button"
              type="button"
              :aria-label="
                pinnedApps.includes(item.id)
                  ? `将${item.name}从左侧菜单移除`
                  : `将${item.name}加入左侧菜单`
              "
              :aria-pressed="pinnedApps.includes(item.id)"
              @click="emit('toggle-pin', item.id)"
            >
              <Icon :name="pinnedApps.includes(item.id) ? 'check' : 'sidebar'" :size="16" />
              {{ pinnedApps.includes(item.id) ? '已固定' : '固定到侧栏' }}
            </button>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped src="../apps-home.css"></style>
