<script lang="ts">
export type TreeAction =
  | 'open'
  | 'media'
  | 'new-whiteboard'
  | 'new-mindmap'
  | 'new-flowchart'
  | 'new-note'
  | 'new-folder'
  | 'upload-files'
  | 'upload-folder'
  | 'publish'
  | 'copy'
  | 'duplicate'
  | 'move'
  | 'download'
  | 'download-complete'
  | 'favorite'
  | 'delete';
</script>
<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, type CSSProperties } from 'vue';
import { createFloatingTools, virtualAnchor } from '../editor/floating-tools';
import type { TreeEntry } from '../../../shared/contracts';
import Icon from './Icon.vue';
import { libraryAction } from '../studio/media-kinds';

type MenuItem = { key: TreeAction; label: string; icon: string; shortLabel?: string };
type MenuGroup = { items: MenuItem[]; layout?: 'shortcuts' | 'uploads'; label?: string };

const props = defineProps<{ path?: string; favoriteIds?: string[]; favoriteBusy?: boolean }>();
const emit = defineEmits<{
  action: [entry: TreeEntry, action: TreeAction];
  'update:path': [path: string];
}>();
const entry = ref<TreeEntry>();
const menu = ref<HTMLElement>();
const x = ref(0),
  y = ref(0),
  positioned = ref(false);
const menuStyle = ref<CSSProperties>();
let positioner: ReturnType<typeof createFloatingTools> | undefined;
let trigger: HTMLElement | undefined;
let triggerRect: DOMRect | undefined;
let opening = 0;

const createItems: MenuItem[] = [
  { key: 'new-note', label: '新建笔记', shortLabel: '笔记', icon: 'file' },
  { key: 'new-folder', label: '新建子文件夹', shortLabel: '文件夹', icon: 'folder' },
  { key: 'new-whiteboard', label: '新建白板', shortLabel: '白板', icon: 'whiteboard' },
  { key: 'new-mindmap', label: '新建脑图', shortLabel: '脑图', icon: 'graph' },
  { key: 'new-flowchart', label: '新建流程图', shortLabel: '流程图', icon: 'code' },
];
const openItem: MenuItem = { key: 'open', label: '打开', icon: 'forward' };
const moveItem: MenuItem = { key: 'move', label: '重命名或移动', icon: 'folder' };
const copyPathItem: MenuItem = { key: 'copy', label: '复制路径', icon: 'link' };
const downloadItem: MenuItem = { key: 'download', label: '下载原文件', icon: 'download' };
const trashGroup: MenuGroup = { items: [{ key: 'delete', label: '移入回收站', icon: 'trash' }] };

const groups = computed<MenuGroup[]>(() => {
  const target = entry.value;
  if (!target) return [];

  if (target.type === 'folder') {
    const canMove =
      !['90-Archive', '99-System'].includes(target.path) && !target.path.startsWith('99-System/');
    return [
      { items: [openItem] },
      { items: createItems, layout: 'shortcuts', label: '新建' },
      { items: canMove ? [moveItem, copyPathItem] : [copyPathItem] },
      {
        layout: 'uploads',
        items: [
          { key: 'upload-files', label: '上传文件', icon: 'upload' },
          { key: 'upload-folder', label: '上传文件夹', icon: 'upload' },
          { key: 'download-complete', label: '下载完整文件夹', icon: 'download' },
        ],
      },
      ...(!/^(90-Archive|99-System)(\/|$)/.test(target.path)
        ? [{ items: [{ key: 'publish', label: '发布目录资源', icon: 'share' } as MenuItem] }]
        : []),
      ...(canMove ? [trashGroup] : []),
    ];
  }

  if (target.type === 'note') {
    return [
      {
        items: [
          openItem,
          {
            key: 'favorite',
            label: props.favoriteIds?.includes(target.id || '') ? '取消收藏' : '收藏',
            icon: 'star',
          },
        ],
      },
      { items: [moveItem, { key: 'duplicate', label: '创建副本', icon: 'copy' }] },
      {
        items: [
          { key: 'download-complete', label: '下载完整文档', icon: 'download' },
          downloadItem,
          copyPathItem,
        ],
      },
      trashGroup,
    ];
  }

  const media = target.type === 'file' ? libraryAction(target.path) : '';
  const canMove = target.type === 'file' || (target.type === 'office' && !!target.relativePath);
  return [
    { items: [openItem] },
    ...(media ? [{ items: [{ key: 'media' as const, label: media, icon: 'image' }] }] : []),
    ...(canMove ? [{ items: [moveItem] }] : []),
    { items: [downloadItem, copyPathItem] },
    ...(canMove ? [trashGroup] : []),
  ];
});
function close(restoreFocus = false) {
  opening++;
  positioner?.stop();
  positioner = undefined;
  entry.value = undefined;
  emit('update:path', '');
  if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}
async function open(target: TreeEntry, event: MouseEvent | KeyboardEvent) {
  const epoch = ++opening;
  positioner?.stop();
  const source = event.target as HTMLElement;
  trigger =
    source.closest<HTMLElement>('button') ||
    (event.currentTarget as HTMLElement).querySelector<HTMLElement>(
      '.tree-select, .folder-entry-open',
    ) ||
    undefined;
  const rect = trigger?.getBoundingClientRect();
  triggerRect = rect;
  const pointer =
    event.type === 'contextmenu' && event instanceof MouseEvent && event.clientX !== 0;
  x.value = pointer ? event.clientX : rect?.left || 8;
  y.value = pointer ? event.clientY : rect?.bottom || 8;
  positioned.value = false;
  entry.value = target;
  emit('update:path', target.path);
  await nextTick();
  if (!menu.value || epoch !== opening) return;
  const anchor =
    pointer || !trigger
      ? virtualAnchor(() => new DOMRect(x.value, y.value, 0, 0), trigger)
      : trigger;
  positioner = createFloatingTools(
    anchor,
    menu.value,
    { padding: 8, gap: pointer ? 0 : 4 },
    (style) => {
      if (epoch !== opening) return;
      menuStyle.value = style;
      positioned.value = true;
    },
  );
  await positioner.update();
  await nextTick();
  if (epoch !== opening) return;
  menu.value.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
}
function choose(action: TreeAction) {
  const target = entry.value;
  close(true);
  if (target) emit('action', target, action);
}
function keydown(event: KeyboardEvent) {
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault();
    close(true);
    return;
  }
  const buttons = [
    ...(menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || []),
  ];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    const current = buttons[index];
    const neighbor = buttons[index + (event.key === 'ArrowRight' ? 1 : -1)];
    if (current && neighbor && current.offsetTop === neighbor.offsetTop) {
      event.preventDefault();
      neighbor.focus();
    }
    return;
  }
  let next: number;
  if (event.key === 'ArrowDown') next = (index + 1) % buttons.length;
  else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = buttons.length - 1;
  else return;
  event.preventDefault();
  buttons[next]?.focus();
}
function outside(event: Event) {
  if (!entry.value || menu.value?.contains(event.target as Node)) return;
  if (event.type === 'scroll' && trigger?.isConnected && triggerRect) {
    const rect = trigger.getBoundingClientRect();
    // Bringing a row into view can queue a scroll event before its menu opens.
    if (rect.x === triggerRect.x && rect.y === triggerRect.y) return;
  }
  close();
}
onMounted(() => {
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('scroll', outside, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('scroll', outside, true);
  positioner?.stop();
});
defineExpose({ open });
</script>
<template>
  <Teleport to="body">
    <div
      v-if="entry"
      id="tree-context-menu"
      ref="menu"
      role="menu"
      :aria-label="`${entry.name} 的操作`"
      class="tree-context-menu"
      :class="{ 'tree-context-menu--folder': entry.type === 'folder' }"
      :style="{ ...menuStyle, visibility: positioned ? 'visible' : 'hidden' }"
      @keydown="keydown"
      @contextmenu.prevent
    >
      <div class="tree-menu-title" :title="entry.path" aria-hidden="true">
        <Icon :name="entry.type === 'folder' ? 'folder' : 'file'" :size="14" />
        <span>{{ entry.name }}</span>
      </div>
      <div
        v-for="group in groups"
        :key="group.items[0].key"
        role="group"
        :aria-label="group.label"
        class="tree-menu-group"
        :class="group.layout && `tree-menu-group--${group.layout}`"
      >
        <span v-if="group.label" class="tree-menu-label" aria-hidden="true">{{ group.label }}</span>
        <button
          v-for="item in group.items"
          :key="item.key"
          type="button"
          role="menuitem"
          tabindex="-1"
          :aria-label="item.shortLabel ? item.label : undefined"
          :title="item.shortLabel ? item.label : undefined"
          :class="{ danger: item.key === 'delete' }"
          :disabled="item.key === 'favorite' && favoriteBusy"
          @click="choose(item.key)"
        >
          <Icon :name="item.icon" :size="16" />
          <span>{{ item.shortLabel ?? item.label }}</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>
<style>
.tree-context-menu,
.tree-context-menu * {
  /* Visibility must update immediately so opening can move keyboard focus. */
  transition-property: none;
}
.tree-context-menu {
  position: fixed;
  z-index: 2100;
  width: min(188px, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 5px;
  border: 1px solid var(--border, #dce0e7);
  border-radius: 8px;
  background: var(--panel, #fff);
  color: var(--text, #303746);
  box-shadow: 0 4px 16px rgb(0 0 0 / 8%);
}
.tree-context-menu--folder {
  width: min(250px, calc(100vw - 16px));
}
.tree-menu-title {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 600;
  line-height: 16px;
}
.tree-menu-title > span {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tree-menu-group {
  display: grid;
}
.tree-menu-group + .tree-menu-group {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}
.tree-menu-group--shortcuts {
  grid-template-columns: repeat(5, minmax(0, 1fr));
  column-gap: 2px;
}
.tree-menu-group--uploads {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 2px;
}
.tree-menu-label,
.tree-menu-group--uploads > button:last-child {
  grid-column: 1 / -1;
}
.tree-menu-label {
  padding: 2px 8px 0;
  color: var(--muted);
  font-size: 11px;
  line-height: 15px;
}
.tree-context-menu button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  min-height: 28px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  line-height: 1.35;
}
.tree-context-menu svg {
  flex-shrink: 0;
}
.tree-context-menu button > svg {
  color: var(--muted);
}
.tree-context-menu .tree-menu-group--shortcuts button {
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  min-height: 48px;
  padding-inline: 0;
  text-align: center;
  font-size: 12px;
}
.tree-menu-group--shortcuts button > svg {
  color: var(--blue);
}
.tree-context-menu button:not(:disabled):hover,
.tree-context-menu button:focus-visible {
  background: var(--blue-soft, #e9ecf2);
}
.tree-context-menu button:focus-visible {
  outline: 2px solid var(--blue, #4566c6);
  outline-offset: -2px;
}
.tree-context-menu button:disabled {
  cursor: default;
  opacity: 0.55;
}
.tree-context-menu button.danger,
.tree-context-menu button.danger > svg {
  color: var(--ui-danger-text);
}
@media (pointer: coarse) {
  .tree-context-menu button {
    min-height: 44px;
  }
}
</style>
