<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue';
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
const closed = ref<string[]>([]);
const finder = ref<HTMLDialogElement>();
const query = ref('');
const search = ref<HTMLInputElement>();
const closedKey = () => props.scope + ':recently-closed';
function keepClosed(ids: string[]) {
  closed.value = ids.slice(0, 12);
  try {
    sessionStorage.setItem(closedKey(), JSON.stringify(closed.value));
  } catch {}
}
function showFinder() {
  query.value = '';
  finder.value?.showModal();
  nextTick(() => search.value?.focus());
}
function choose(id: string) {
  if (!props.entries.some((e) => e.id === id && e.type === 'note')) return;
  finder.value?.close();
  // Let the normal workspace leave guard decide. Remove the closed item
  // only after the parent actually switches the document.
  if (id !== props.current) emit('open', id);
}
const closedNotes = computed(() => {
  const ids = new Set(closed.value);
  const lookup = new Map(
    props.entries.filter((e) => e.type === 'note' && e.id && ids.has(e.id)).map((e) => [e.id!, e]),
  );
  const opened = new Set(tabs.value.map((t) => t.id));
  return closed.value.flatMap((id) => {
    const entry = lookup.get(id);
    return entry && !opened.has(id) ? [{ id, name: entry.name, path: entry.path }] : [];
  });
});
function locate(name: string) {
  const term = query.value.trim().toLocaleLowerCase();
  return !term || name.toLocaleLowerCase().includes(term);
}
const closedMatches = computed(() => closedNotes.value.filter((e) => locate(e.path)));
function parent(path: string) {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '根目录';
}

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
const openedMatches = computed(() =>
  tabs.value.flatMap((tab, i) =>
    locate(labels.value[i].title) ? [{ ...tab, ...labels.value[i] }] : [],
  ),
);
const disambiguate = computed(() => {
  const names = new Set<string>();
  const doubles = new Set<string>();
  for (const t of labels.value) {
    if (names.has(t.name)) doubles.add(t.name);
    names.add(t.name);
  }
  return doubles;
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
    finder.value?.close();
    query.value = '';
    try {
      const ids = JSON.parse(sessionStorage.getItem(closedKey()) || '[]');
      closed.value = Array.isArray(ids)
        ? [...new Set<string>(ids.filter((id) => typeof id === 'string'))].slice(0, 12)
        : [];
    } catch {
      closed.value = [];
    }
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
    if (closed.value.includes(props.current))
      keepClosed(closed.value.filter((id) => id !== props.current));
    if (!props.current || tabs.value.some((t) => t.id === props.current)) return;
    while (tabs.value.length >= limit) {
      const index = tabs.value.findIndex((t) => !t.pin);
      if (index < 0) break;
      removeTab(index);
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
function removeTab(index: number) {
  const [removed] = tabs.value.splice(index, 1);
  if (removed) keepClosed([removed.id, ...closed.value.filter((id) => id !== removed.id)]);
}
function close(index: number) {
  const item = tabs.value[index];
  if (!item || item.pin || (props.locked && props.current === item.id)) return;
  removeTab(index);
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
  <nav
    v-if="tabs.length > 1 || tabs[0]?.pin || closedNotes.length"
    class="note-tabs"
    aria-label="笔记标签页"
  >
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
            <small v-if="disambiguate.has(labels[i].name)" class="tab-origin">{{
              parent(labels[i].title)
            }}</small>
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
    <button
      type="button"
      class="tab-action"
      aria-label="查找与恢复标签"
      title="查找与恢复标签"
      @click="showFinder"
    >
      <Icon name="search" :size="16" />
    </button>
  </nav>
  <dialog class="tab-finder" ref="finder" aria-label="查找与恢复标签">
    <div class="finder-bar">
      <input
        aria-label="搜索标签"
        type="search"
        ref="search"
        placeholder="按笔记名或目录搜索"
        v-model="query"
        @keydown.enter.prevent="
          !$event.isComposing && choose(openedMatches[0]?.id || closedMatches[0]?.id || '')
        "
      />
      <button type="button" @click="finder?.close()">关闭</button>
    </div>
    <section v-if="openedMatches.length">
      <h3>已打开 · {{ openedMatches.length }}</h3>
      <button
        type="button"
        v-for="t in openedMatches"
        :key="t.id"
        :aria-current="t.id === current ? 'page' : undefined"
        @click="choose(t.id)"
      >
        <span>{{ t.name }} {{ t.pin ? ' · 已固定' : '' }}</span>
        <small>{{ parent(t.title) }}</small>
      </button>
    </section>
    <section v-if="closedMatches.length">
      <h3>最近关闭</h3>
      <button
        type="button"
        v-for="t in closedMatches"
        :key="t.id"
        :aria-label="'恢复标签 ' + t.name + ' · ' + parent(t.path)"
        @click="choose(t.id)"
      >
        <span>恢复 · {{ t.name }}</span
        ><small>{{ parent(t.path) }}</small>
      </button>
    </section>
    <p v-if="!openedMatches.length && !closedMatches.length">未找到匹配的标签</p>
  </dialog>
</template>
<style scoped>
.tab-origin {
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11px;
  color: var(--muted);
  max-width: 42%;
  direction: rtl;
}
.tab-finder {
  padding: 0 14px 14px;
  margin: auto;
  width: min(480px, calc(100vw - 28px));
  max-height: min(72dvh, 640px);
  overflow: auto;
  overscroll-behavior: contain;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
}
.tab-finder::backdrop {
  background: rgb(0 0 0 / 25%);
}
.finder-bar {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 14px 0;
  display: flex;
  gap: 9px;
  align-items: center;
  background: var(--panel);
}
.finder-bar input {
  font-size: 16px;
  color: inherit;
  background: var(--surface);
  border: 1px solid var(--ui-field-line);
  border-radius: 8px;
  padding: 8px;
  min-width: 0;
  flex: 1;
}
.tab-finder h3 {
  font-size: 13px;
  margin: 10px;
  color: var(--muted);
}
.tab-finder button {
  border: 0;
  background: none;
  color: var(--blue);
  font: inherit;
  min-height: 42px;
  cursor: pointer;
}
.tab-finder section button {
  width: 100%;
  display: grid;
  gap: 3px;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--text);
  text-align: start;
  overflow-wrap: anywhere;
}
.tab-finder section small {
  color: var(--muted);
}
.tab-finder section button:is(:hover, [aria-current]) {
  background: var(--blue-soft);
  color: var(--blue);
}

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
