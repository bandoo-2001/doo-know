<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { PushpinFilled, PushpinOutlined } from '@ant-design/icons-vue';
import type { TreeEntry } from '../../../shared/contracts';
import Icon from './Icon.vue';

const props = defineProps<{
  scope: string;
  locked: boolean;
  current: string;
  entries: TreeEntry[];
}>();
const emit = defineEmits<{ open: [id: string]; home: [] }>();
type Tab = { id: string; pin: boolean };
const limit = 24;
const tabs = ref<Tab[]>([]);
const dragged = ref(''),
  over = ref('');
const rail = ref<HTMLElement>(),
  track = ref<HTMLElement>(),
  controls = ref<HTMLElement>();
const overflow = ref(false),
  canBack = ref(false),
  canForward = ref(false);

// Keep a newly opened document visible even when every saved slot is pinned.
// Only the extra, unpinned document is temporary.
const pinnedFull = computed(() => tabs.value.filter((t) => t.pin).length >= limit);
const labels = computed(() => {
  const required = new Set(tabs.value.map((t) => t.id));
  const byId = new Map<string, TreeEntry>();
  for (const entry of props.entries) {
    if (entry.id && required.has(entry.id)) byId.set(entry.id, entry);
    if (byId.size === required.size) break;
  }
  return tabs.value.map((tab) => {
    const entry = byId.get(tab.id);
    const name = entry?.name || '已移除';
    return { name, title: entry?.path || name, text: name.replace(/\.md$/i, '') || name };
  });
});
function persist() {
  try {
    const extra =
      tabs.value.length > limit &&
      (tabs.value.find((t) => !t.pin && t.id !== props.current) || tabs.value.find((t) => !t.pin));
    localStorage.setItem(
      props.scope,
      JSON.stringify(extra ? tabs.value.filter((t) => t !== extra) : tabs.value),
    );
  } catch {
    /* session only */
  }
}
function endDrag() {
  dragged.value = over.value = '';
}
watch(
  () => props.scope,
  () => {
    endDrag();
    try {
      const old: unknown = JSON.parse(localStorage.getItem(props.scope) || '[]');
      const seen = new Set<string>();
      const restored: Tab[] = [];
      if (Array.isArray(old)) {
        for (const tab of old) {
          if (
            typeof tab?.id !== 'string' ||
            !tab.id ||
            typeof tab.pin !== 'boolean' ||
            seen.has(tab.id)
          )
            continue;
          seen.add(tab.id);
          restored.push({ id: tab.id, pin: tab.pin });
          if (restored.length === limit) break;
        }
      }
      tabs.value = restored;
    } catch {
      tabs.value = [];
    }
  },
  { immediate: true },
);
watch(
  [() => props.current, () => props.scope],
  () => {
    if (!props.current || tabs.value.some((t) => t.id === props.current)) return;
    while (tabs.value.length >= limit) {
      const index = tabs.value.findIndex((t) => !t.pin);
      if (index < 0) break;
      tabs.value.splice(index, 1);
    }
    tabs.value.push({ id: props.current, pin: false });
    persist();
  },
  { immediate: true },
);
function togglePin(tab: Tab) {
  if (!tab.pin && pinnedFull.value) return;
  tab.pin = !tab.pin;
  persist();
}
function close(index: number) {
  const item = tabs.value[index];
  if (!item || item.pin || (props.locked && props.current === item.id)) return;
  tabs.value.splice(index, 1);
  persist();
  if (item.id === props.current) {
    const next = tabs.value[index] || tabs.value[index - 1];
    if (next) emit('open', next.id);
    else emit('home');
  }
}
function startDrag(event: DragEvent, id: string) {
  dragged.value = id;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-dooknow-note-tab', 'move');
  }
}
function dragOver(event: DragEvent, id: string) {
  if (!dragged.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  over.value = id;
  const view = rail.value;
  if (!view) return;
  const rect = view.getBoundingClientRect();
  if (event.clientX < rect.left + 22) view.scrollLeft -= 18;
  else if (event.clientX > rect.right - 22) view.scrollLeft += 18;
}
function drop(event: DragEvent, index: number) {
  const from = tabs.value.findIndex((t) => t.id === dragged.value);
  if (from < 0) return;
  event.preventDefault();
  endDrag();
  if (from === index) return;
  tabs.value.splice(index, 0, ...tabs.value.splice(from, 1));
  persist();
}
function syncEdges() {
  const view = rail.value;
  if (!view) return;
  canBack.value = view.scrollLeft > 1;
  canForward.value = view.scrollLeft + view.clientWidth < view.scrollWidth - 1;
}
function revealCurrent() {
  const view = rail.value,
    row = track.value;
  if (!view || !row || !view.clientWidth) return;
  overflow.value = row.scrollWidth > view.clientWidth + (controls.value?.offsetWidth || 0) + 1;
  const active = row.querySelector<HTMLElement>('.current');
  if (active && !dragged.value) {
    // Move only this strip. scrollIntoView would also move the editor's ancestors.
    const bounds = view.getBoundingClientRect(),
      item = active.getBoundingClientRect();
    if (item.left < bounds.left) view.scrollLeft += item.left - bounds.left;
    else if (item.right > bounds.right) view.scrollLeft += item.right - bounds.right;
  }
  syncEdges();
}
watch(
  [rail, track],
  ([view, row], _, onCleanup) => {
    if (!view || !row) return;
    revealCurrent();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(view);
    observer.observe(row);
    onCleanup(() => observer.disconnect());
  },
  { flush: 'post' },
);
watch([() => props.current, labels, controls], revealCurrent, { flush: 'post' });
function scroll(direction: number) {
  const view = rail.value;
  if (view) view.scrollLeft += direction * Math.max(80, view.clientWidth * 0.72);
}
function wheel(event: WheelEvent) {
  const view = rail.value;
  if (
    !view ||
    !overflow.value ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    Math.abs(event.deltaX) >= Math.abs(event.deltaY)
  )
    return;
  const before = view.scrollLeft;
  view.scrollLeft +=
    event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view.clientWidth : 1);
  if (view.scrollLeft !== before) event.preventDefault();
}
</script>
<template>
  <nav v-if="tabs.length > 1 || tabs[0]?.pin" class="note-tabs" aria-label="笔记标签页">
    <div ref="rail" class="tab-rail" @scroll.passive="syncEdges" @wheel="wheel">
      <div ref="track" class="tab-track">
        <div
          v-for="(tab, i) in tabs"
          :key="tab.id"
          class="note-tab"
          :class="{
            current: current === tab.id,
            pinned: tab.pin,
            dragging: dragged === tab.id,
            target: over === tab.id && dragged !== tab.id,
          }"
          draggable="true"
          @dragstart="startDrag($event, tab.id)"
          @dragend="endDrag"
          @dragover="dragOver($event, tab.id)"
          @drop="drop($event, i)"
        >
          <button
            type="button"
            class="name"
            :title="labels[i].title"
            :aria-current="tab.id === current ? 'page' : undefined"
            :aria-label="'切换笔记 ' + labels[i].name"
            @click="emit('open', tab.id)"
          >
            <Icon name="file" :size="15" />
            <span>{{ labels[i].text }}</span>
          </button>
          <button
            type="button"
            class="tab-action pin"
            :aria-label="tab.pin ? '取消固定标签' : '固定标签'"
            :aria-pressed="tab.pin"
            :disabled="!tab.pin && pinnedFull"
            :title="
              tab.pin
                ? '取消固定标签'
                : pinnedFull
                  ? '已固定 24 个标签，请先取消一个固定'
                  : '固定标签'
            "
            @click="togglePin(tab)"
          >
            <PushpinFilled v-if="tab.pin" aria-hidden="true" />
            <PushpinOutlined v-else aria-hidden="true" />
          </button>
          <button
            type="button"
            class="tab-action close"
            v-if="!tab.pin"
            :disabled="tab.id === current && locked"
            :title="tab.id === current && locked ? '请先保存当前笔记' : '关闭标签'"
            aria-label="关闭标签"
            @click="close(i)"
          >
            <Icon name="close" :size="15" />
          </button>
        </div>
      </div>
    </div>
    <div v-if="overflow" ref="controls" class="tab-controls">
      <button type="button" aria-label="向左滚动标签" :disabled="!canBack" @click="scroll(-1)">
        <Icon name="back" :size="16" />
      </button>
      <button type="button" aria-label="向右滚动标签" :disabled="!canForward" @click="scroll(1)">
        <Icon name="forward" :size="16" />
      </button>
    </div>
  </nav>
</template>
<style scoped>
.note-tabs,
.tab-track,
.note-tab,
.tab-controls,
.note-tabs button {
  display: flex;
  align-items: center;
  min-width: 0;
}
.note-tabs {
  --tab-height: 30px;
  --action-size: 24px;
  gap: 0;
  flex: 0 0 auto;
  width: 100%;
  padding: 6px 24px;
  border-bottom: 1px solid var(--workbench-line, var(--border));
  color: var(--text);
  background: var(--workbench-paper, var(--panel));
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  user-select: none;
}
.tab-rail {
  container-type: inline-size;
  min-width: 0;
  flex: 1 1 0;
  overflow-x: auto;
  overflow-y: hidden;
  overscroll-behavior-inline: contain;
  scrollbar-width: none;
}
.tab-rail::-webkit-scrollbar {
  display: none;
}
.tab-track {
  width: max-content;
  gap: 4px;
}
.note-tab {
  flex: none;
  height: var(--tab-height);
  max-width: 224px;
  max-width: min(224px, 100cqi);
  padding-inline: 2px 3px;
  border-radius: var(--ui-radius, 8px);
  transition:
    background-color 0.12s ease,
    color 0.12s ease;
}
.note-tab:hover {
  background: var(--surface);
}
.note-tab.current {
  background: var(--blue-soft);
  color: var(--blue);
  font-weight: 500;
}
.note-tabs button {
  justify-content: center;
  height: var(--action-size);
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.note-tabs button:focus-visible {
  outline: 2px solid var(--focus, var(--blue));
  outline-offset: -2px;
}
.note-tab .name {
  flex: 1 1 auto;
  justify-content: flex-start;
  height: 100%;
  gap: 6px;
  padding: 0 6px;
  white-space: nowrap;
}
.name svg {
  flex: none;
  color: var(--muted);
}
.current .name svg {
  color: inherit;
}
.name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.note-tabs .tab-action,
.tab-controls button {
  width: var(--action-size);
  flex: none;
  color: var(--muted);
  font-size: 14px;
}
.tab-action.pin {
  font-size: 13px;
}
.current .tab-action,
.pinned .pin {
  color: var(--blue);
}
.tab-action:not(:disabled):hover,
.tab-controls button:not(:disabled):hover {
  background: color-mix(in srgb, var(--blue) 11%, transparent);
  color: var(--blue);
}
.note-tabs button:disabled {
  cursor: default;
  opacity: 0.45;
}
.tab-controls {
  flex: none;
  padding-inline-start: 6px;
  margin: 0;
}
.note-tab.dragging {
  opacity: 0.5;
}
.note-tab.target {
  outline: 1px dashed var(--blue);
  outline-offset: -1px;
}
@container document-area (max-width:700px) {
  .note-tabs {
    padding-inline: 14px;
  }
}
@media (hover: hover) and (pointer: fine) {
  .note-tab:not(.current, .pinned, :hover, :focus-within) .tab-action {
    opacity: 0.6;
  }
}
@media (max-width: 720px), (pointer: coarse) {
  .note-tabs {
    --tab-height: 36px;
    --action-size: 32px;
    padding-block: 4px;
    font-size: 13px;
  }
  .note-tab {
    max-width: min(208px, 100cqi);
  }
  .tab-action.pin {
    font-size: 15px;
  }
  .note-tab .name {
    gap: 5px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .note-tab {
    transition: none;
  }
}
</style>
