<script setup lang="ts">
import { computed } from 'vue';
import type { TreeEntry } from '../../../shared/contracts';
import Icon from './Icon.vue';
import { gitDecorations as decorations } from '../git/status';
const props = defineProps<{
  entries: TreeEntry[];
  selected: string;
  expanded: ReadonlySet<string>;
  depth?: number;
  menuPath?: string;
  parent?: string;
  sortEntries: (entries: TreeEntry[], parent: string) => TreeEntry[];
}>();
const ordered = computed(() => props.sortEntries(props.entries, props.parent ?? ''));
const emit = defineEmits<{
  select: [entry: TreeEntry];
  menu: [entry: TreeEntry, event: MouseEvent | KeyboardEvent];
  toggle: [path: string];
}>();
function extension(entry: TreeEntry) {
  return entry.type === 'folder' ? '' : entry.name.match(/^.+(\.[^./]{1,10})$/u)?.[1] || '';
}
function menuKey(entry: TreeEntry, event: KeyboardEvent) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    emit('menu', entry, event);
  }
}
</script>
<template>
  <ul class="tree-level">
    <li v-for="entry in ordered" :key="entry.path">
      <div
        :data-library-path="entry.path"
        :class="['tree-row', 'is-' + entry.type, { selected: entry.path === selected }]"
        :style="{ '--tree-indent': Math.min(depth || 0, 4) * 10 + 'px' }"
        @contextmenu.prevent.stop="emit('menu', entry, $event)"
        @keydown="menuKey(entry, $event)"
      >
        <button
          v-if="entry.type === 'folder'"
          class="tree-toggle"
          :aria-label="`${expanded.has(entry.path) ? '收起' : '展开'} ${entry.name}`"
          :aria-expanded="expanded.has(entry.path)"
          @click="emit('toggle', entry.path)"
        >
          <Icon name="chevron" :size="14" :class="{ expanded: expanded.has(entry.path) }" /></button
        ><span v-else class="tree-spacer"></span
        ><button
          class="tree-select"
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          :aria-current="entry.path === selected ? 'page' : undefined"
          :title="entry.path"
          :aria-label="entry.name"
          @click="emit('select', entry)"
        >
          <Icon class="row-drag-icon"
            :name="
              entry.type === 'folder'
                ? 'folder'
                : entry.documentType === 'mindmap'
                  ? 'graph'
                  : entry.documentType === 'flowchart'
                    ? 'code'
                    : entry.documentType === 'whiteboard' || /\.excalidraw$/i.test(entry.path)
                      ? 'whiteboard'
                      : 'file'
            "
            :size="18"
          /><span v-if="extension(entry)" class="tree-filename"
            ><span class="tree-stem">{{ entry.name.slice(0, -extension(entry).length) }}</span
            ><span class="tree-suffix">{{ extension(entry) }}</span></span
          >
          <span v-else>{{ entry.name }}</span>
        </button>
        <span
          v-if="decorations.get(entry.path)"
          class="dooknow-git-decoration"
          role="img"
          :aria-label="decorations.get(entry.path)?.title"
          :title="decorations.get(entry.path)?.title"
          :style="{ backgroundColor: decorations.get(entry.path)?.color }"
        />
        <button
          type="button"
          class="tree-more"
          :aria-label="`${entry.name} 的更多操作`"
          aria-haspopup="menu"
          :aria-expanded="menuPath === entry.path"
          :aria-controls="menuPath === entry.path ? 'tree-context-menu' : undefined"
          @click.stop="emit('menu', entry, $event)"
        >
          <Icon name="more" :size="16" />
        </button>
      </div>
      <TreeBranch
        v-if="entry.children?.length && expanded.has(entry.path)"
        :entries="entry.children"
        :parent="entry.path"
        :sort-entries="sortEntries"
        :selected="selected"
        :expanded="expanded"
        :depth="(depth || 0) + 1"
        :menu-path="menuPath"
        @select="emit('select', $event)"
        @menu="(entry, event) => emit('menu', entry, event)"
        @toggle="emit('toggle', $event)"
      />
    </li>
  </ul>
</template>
<style>
.tree-scroll .tree-row .tree-select .tree-filename {
  min-width: 0;
  display: flex;
  align-items: baseline;
  overflow: hidden;
  white-space: nowrap;
}
.tree-scroll .tree-select .tree-filename .tree-stem {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tree-scroll .tree-select .tree-filename .tree-suffix {
  flex: none;
  white-space: nowrap;
}

.dooknow-git-decoration {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin: 0 4px;
  flex-shrink: 0;
}
.tree-more {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 28px;
  min-height: 30px;
  margin-right: 3px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  color: inherit;
  background: transparent;
  cursor: pointer;
  opacity: 0;
}
.tree-row:hover .tree-more,
.tree-row:focus-within .tree-more,
.tree-more[aria-expanded='true'] {
  opacity: 1;
}
.tree-more:hover {
  background: var(--blue-soft, #e4eafa);
}
@media (hover: none), (pointer: coarse) {
  .tree-more {
    opacity: 1;
    min-height: 36px;
    width: 32px;
  }
}
</style>
