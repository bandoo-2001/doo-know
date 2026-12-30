<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';
import { NPopover } from 'naive-ui';
import Icon from './Icon.vue';
import WorkspaceMainMenu from './WorkspaceMainMenu.vue';
import {
  useInjectedWorkspaceMainMenu,
  type WorkspaceMainMenuDefinition,
  type WorkspaceMainMenuItem,
} from '../workspace-main-menu';
import {
  mobileFavorite,
  orderDesktopRail,
  saveDesktopRail,
  workspaceApps,
  primaryApps,
  railGroups,
  railEditorOpen,
  railRevision,
  canUndoRail,
  syncDesktopRail,
  undoDesktopRail,
  type AppTool,
  type WorkspaceAppId,
} from '../app-shortcuts';
import RailEditor from './RailEditor.vue';
import DensitySwitch from './DensitySwitch.vue';
import { useShortcuts } from '../object-shortcuts';
import type { SettingsSection } from '../../../shared/settings-contracts';
const props = defineProps<{
  username: string;
  active?: string;
  collection?: 'notes' | 'recent' | 'favorites';
  pinnedApps: readonly WorkspaceAppId[];
  activeApp?: WorkspaceAppId;
  compact?: boolean;
  tool?: AppTool;
}>();
function shortcut(id: WorkspaceAppId): WorkspaceMainMenuItem {
  const item = workspaceApps.find((a) => a.id === id)!;
  return {
    id: 'app:' + id,
    label:
      id === 'reading' ? '阅读' : id === 'projects' ? '项目' : id === 'blog' ? '发布' : item.name,
    title: item.name,
    icon: item.icon,
  };
}
const objects = useShortcuts();
const notes = { id: 'notes', label: '笔记', icon: 'file' };
const recent = { id: 'recent', label: '最近', icon: 'clock' };
const saved = { id: 'favorites', label: '收藏', icon: 'star' };
const items = computed<WorkspaceMainMenuItem[]>(() => {
  const primary: WorkspaceAppId[] = [...primaryApps];
  const favorite = mobileFavorite.value;
  if (props.compact && favorite) {
    const existing = primary.indexOf(favorite);
    if (existing >= 0) [primary[existing], primary[1]] = [primary[1], favorite];
    else primary[1] = favorite;
  }
  const top = [notes, ...primary.map(shortcut)];
  const secondary = props.pinnedApps.filter((id) => !primary.includes(id));
  const targets = (objects?.pinned.value || []).map((item) => ({
    id: 'object:' + item.id,
    icon: 'folder',
    title: item.kind + ' · ' + item.title,
    label: item.title,
  }));
  if (props.compact) {
    const more = [...new Set([...secondary, ...workspaceApps.map((item) => item.id)])].filter(
      (id) => !primary.includes(id),
    );
    return [
      ...top,
      ...more.map(shortcut),
      recent,
      saved,
      ...targets,
      { id: 'more', label: '导航设置', icon: 'sidebar' },
    ];
  }
  return orderDesktopRail<WorkspaceMainMenuItem>([
    ...top,
    ...secondary.map(shortcut),
    { id: 'more', label: '更多', icon: 'more' },
    ...Object.entries(railGroups.value).map(([id, label]) => ({
      id,
      divider: true,
      label,
      icon: '',
    })),
    ...targets,
  ]);
});
const emit = defineEmits<{
  settings: [section?: SettingsSection];
  trash: [];
  'quick-center': [];
  notifications: [];
  logout: [];
  notes: [];
  more: [];
  'open-app': [app: WorkspaceAppId];
  collection: [view: 'recent' | 'favorites'];
  'return-app': [];
  'order-not-saved': [];
  'order-changed': [];
}>();
const appMenu = useInjectedWorkspaceMainMenu();
const undoVisible = ref(false);
let undoTimer: ReturnType<typeof setTimeout> | undefined;
watch(railRevision, () => {
  clearTimeout(undoTimer);
  undoVisible.value = canUndoRail.value;
  if (undoVisible.value)
    undoTimer = setTimeout(() => {
      undoVisible.value = false;
    }, 6500);
});
onScopeDispose(() => clearTimeout(undoTimer));
watch(
  () => props.compact,
  (compact) => {
    if (compact) railEditorOpen.value = false;
  },
);
function undoOrder() {
  if (!undoDesktopRail()) emit('order-not-saved');
}
const defaultMenu = computed<WorkspaceMainMenuDefinition>(() => ({
  id: 'dooknow',
  label: 'DooKnow',
  activeId:
    props.active === 'settings' || props.active === 'trash'
      ? props.active
      : props.active === 'apps'
        ? props.tool === 'inbox' ||
          props.tool === 'cross' ||
          props.tool === 'offline' ||
          props.tool === 'ocr'
          ? 'notes'
          : props.tool === 'sync'
            ? 'settings'
            : props.activeApp && items.value.some((item) => item.id === 'app:' + props.activeApp)
              ? 'app:' + props.activeApp
              : 'more'
        : props.collection === 'recent' || props.collection === 'favorites'
          ? props.collection
          : 'notes',
  items: items.value,
  onReorder: props.compact
    ? undefined
    : (ids) => {
        const revision = railRevision.value;
        syncDesktopRail();
        if (revision !== railRevision.value) return emit('order-changed');
        if (!saveDesktopRail(ids)) emit('order-not-saved');
      },
  utilities: [
    { id: 'notifications', label: '通知', title: '通知中心', icon: 'notifications' },
    { id: 'trash', label: '回收站', icon: 'trash' },
    { id: 'settings', label: '设置', icon: 'settings' },
  ],
  onSelect(id) {
    if (id.startsWith('object:')) {
      const item = objects?.pinned.value.find((t) => t.id === id.slice(7));
      if (item) objects?.open(item.destination);
      return;
    }
    if (id === 'notes') emit('notes');
    else if (id === 'recent' || id === 'favorites') emit('collection', id);
    else if (id === 'more') emit('more');
    else if (id === 'notifications') emit('notifications');
    else if (id === 'trash') emit('trash');
    else if (id === 'settings') emit('settings');
    else if (id.startsWith('app:')) emit('open-app', id.slice(4) as WorkspaceAppId);
  },
}));
const open = ref(false),
  trigger = ref<HTMLButtonElement>(),
  menu = ref<HTMLElement>();
watch(open, async (shown) => {
  if (shown) {
    await nextTick();
    menu.value?.querySelector('button')?.focus();
  }
});
watch(appMenu, () => {
  open.value = false;
});
function close() {
  open.value = false;
  trigger.value?.focus();
}
function accountEscape(event: KeyboardEvent) {
  if (!open.value) return;
  event.stopPropagation();
  event.preventDefault();
  close();
}
function accountTab(event: KeyboardEvent) {
  const buttons = menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
  if (!buttons?.length) return;
  const first = buttons[0],
    last = buttons[buttons.length - 1];
  if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
function settings(section: SettingsSection) {
  close();
  emit('settings', section);
}
</script>
<template>
  <WorkspaceMainMenu :definition="appMenu || defaultMenu" @close="open = false">
    <template #identity="{ close: closeMainMenu, compact }">
      <button
        v-if="appMenu"
        type="button"
        class="workspace-menu-return"
        aria-label="返回 DooKnow"
        title="返回 DooKnow"
        @click="
          closeMainMenu();
          emit('return-app');
        "
      >
        <Icon name="back" :size="22" /><span>返回</span>
      </button>
      <NPopover
        v-else
        v-model:show="open"
        trigger="click"
        :placement="compact ? 'bottom-start' : 'right-start'"
        :to="compact ? false : undefined"
        :show-arrow="false"
      >
        <template #trigger
          ><button
            ref="trigger"
            class="nav-action account-row"
            aria-label="个人账户"
            :title="username"
            aria-haspopup="dialog"
            :aria-expanded="open"
            @keydown.esc="accountEscape"
          >
            <span class="avatar" aria-hidden="true">{{
              username.slice(0, 1).toUpperCase() || '我'
            }}</span
            ><span class="account-name">{{ username || '当前账户' }}</span
            ><Icon name="chevron" :size="16" /></button
        ></template>
        <div
          ref="menu"
          class="account-popup"
          role="dialog"
          aria-label="账户菜单"
          @keydown.esc.stop.prevent="close"
          @keydown.tab.stop="accountTab"
        >
          <strong>{{ username || '当前账户' }}</strong>
          <DensitySwitch />
          <button
            tabindex="0"
            @click="
              close();
              closeMainMenu();
              emit('quick-center');
            "
          >
            <Icon name="search" :size="17" />统一搜索与快捷操作
          </button>
          <button tabindex="0" @click="settings('account')">
            <Icon name="lock" :size="17" />账户设置
          </button>
          <button tabindex="0" @click="settings('about')">
            <Icon name="book" :size="17" />帮助与快捷键
          </button>
          <button
            tabindex="0"
            class="danger-action"
            @click="
              close();
              emit('logout');
            "
          >
            <Icon name="logout" :size="17" />退出登录
          </button>
        </div>
      </NPopover>
    </template>
  </WorkspaceMainMenu>
  <RailEditor
    v-if="railEditorOpen && !compact && !appMenu"
    :items="items"
    @unsaved="emit('order-not-saved')"
  />
  <Teleport to="body">
    <div v-if="undoVisible && !railEditorOpen && !compact" class="rail-undo" role="status">
      已调整侧栏 <button type="button" @click="undoOrder">撤销</button>
    </div>
  </Teleport>
</template>
