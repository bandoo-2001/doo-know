<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import Icon from './Icon.vue';

const props = defineProps<{ folder: string; canFilter: boolean }>();
const emit = defineEmits<{
  root: [];
  folder: [entry: { type: 'folder'; name: string; path: string }];
}>();
const filter = defineModel<string>({ required: true });
const crumbs = computed(() => {
  const parts = props.folder.split('/');
  return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
});
const expanded = ref(false);
const input = ref<HTMLInputElement>();
const trigger = ref<HTMLButtonElement>();

async function startFilter() {
  expanded.value = true;
  await nextTick();
  input.value?.focus();
}
async function clearFilter() {
  filter.value = '';
  expanded.value = false;
  await nextTick();
  if (trigger.value?.getClientRects().length) trigger.value.focus();
  else input.value?.focus();
}
</script>

<template>
  <div class="folder-header-path breadcrumb" :class="{ filtering: canFilter && (expanded || !!filter) }">
    <nav aria-label="文件夹路径">
      <button class="folder-path-root" data-library-folder="" type="button" aria-label="返回笔记本" @click="emit('root')">
        <Icon name="book" :size="16" /><span>笔记本</span>
      </button>
      <template v-for="crumb in crumbs" :key="crumb.path">
        <Icon name="chevron" :size="12" />
        <span v-if="crumb.path === folder" :data-library-folder="crumb.path" aria-current="page">{{ crumb.name }}</span>
        <button
          v-else
          type="button"
          :title="crumb.path"
          :data-library-folder="crumb.path"
          :aria-label="'打开目录 ' + crumb.path"
          @click="emit('folder', { type: 'folder', ...crumb })"
        >
          {{ crumb.name }}
        </button>
      </template>
    </nav>
    <div v-if="canFilter" class="folder-controls">
      <button
        type="button"
        ref="trigger"
        class="folder-filter-trigger"
        aria-label="筛选文件名"
        :aria-expanded="expanded"
        @click="startFilter"
      >
        <Icon name="filter" :size="17" />
      </button>
      <div class="folder-filter">
        <Icon name="search" :size="16" />
        <input
          ref="input"
          v-model="filter"
          type="text"
          aria-label="筛选当前文件夹"
          placeholder="筛选文件名"
          autocomplete="off"
          @keydown.esc="!$event.isComposing && clearFilter()"
        />
        <button
          v-if="filter || expanded"
          type="button"
          aria-label="清除文件名筛选"
          @click="clearFilter"
        >
          <Icon name="close" :size="16" />
        </button>
      </div>
      <slot />
    </div>
  </div>
</template>

<style scoped>
.folder-header-path {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 10px;
  overflow: visible;
  white-space: normal;
  color: var(--muted);
  font-size: 13px;
}
nav,
.folder-controls,
.folder-filter,
button {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 6px;
}
nav {
  flex-wrap: wrap;
  flex: 1;
  row-gap: 0;
}
nav > svg,
.folder-filter svg {
  flex-shrink: 0;
}
button {
  padding: 0;
  min-height: 32px;
  background: none;
  border: 0;
  color: inherit;
  border-radius: 5px;
  text-align: left;
  max-width: 100%;
  overflow-wrap: anywhere;
}
button:hover {
  color: var(--blue);
  background: var(--surface);
}
nav > span {
  color: var(--text);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.folder-controls {
  flex-shrink: 0;
  gap: 10px;
}
.folder-filter {
  width: clamp(142px, 21cqi, 220px);
  padding: 0 0 0 9px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
}
.folder-filter:focus-within {
  border-color: var(--blue);
  box-shadow: 0 0 0 2px var(--blue-soft);
}
.folder-filter input {
  padding: 0;
  min-width: 0;
  height: 32px;
  width: 100%;
  outline: none;
  border: 0;
  background: none;
  color: var(--text);
}
.folder-filter input::placeholder {
  color: var(--muted);
}
.folder-controls button {
  flex: 0 0 32px;
  justify-content: center;
}
.folder-controls .folder-filter-trigger {
  display: none;
}
@container folder (max-width: 640px) {
  .folder-header-path {
    font-size: 12px;
    gap: 8px;
    flex-wrap: wrap;
  }
  nav {
    flex-basis: 110px;
  }
  nav:has(button:nth-of-type(2)) {
    flex-basis: 100%;
  }
  .folder-controls {
    margin-left: auto;
    gap: 5px;
  }
  .folder-path-root span,
  .folder-filter {
    display: none;
  }
  .folder-controls .folder-filter-trigger {
    display: flex;
    border: 1px solid var(--border);
  }
  .filtering .folder-controls {
    width: 100%;
  }
  .filtering nav,
  .filtering .folder-filter-trigger {
    display: none;
  }
  .filtering .folder-filter {
    display: flex;
    flex: 1;
  }
  .folder-filter input {
    font-size: 16px;
  }
}
</style>
