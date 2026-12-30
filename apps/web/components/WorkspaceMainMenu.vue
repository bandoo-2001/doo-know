<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, useId, watch } from 'vue';
import Icon from './Icon.vue';
import { compactWorkspaceQuery } from '../workspace-layout';
import { useRowDrag } from '../row-drag';
import { useResizeObserver } from '@vueuse/core';
import type { WorkspaceMainMenuDefinition, WorkspaceMainMenuItem } from '../workspace-main-menu';
import '../workspace-main-menu.css';
const props = defineProps<{ definition: WorkspaceMainMenuDefinition }>();
const emit = defineEmits<{ close: [] }>();
const moreOpen = ref(false);
const compact = ref(false);
const moreTrigger = ref<HTMLButtonElement>();
const menuPanel = ref<HTMLElement>();
const tabbar = ref<HTMLElement>();
const panelId = useId();
const rail = ref<HTMLElement>();
const moreAbove = ref(false),
  moreBelow = ref(false);
function updateEdges() {
  const el = rail.value;
  if (!el || compact.value) return;
  moreAbove.value = el.scrollTop > 1;
  moreBelow.value = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}
function revealEntry() {
  const el = rail.value;
  if (compact.value || !el?.clientHeight) return;
  const target =
    el.querySelector<HTMLElement>(':focus-visible') ??
    el.querySelector<HTMLElement>('[aria-current="page"]');
  if (target) {
    const pane = el.getBoundingClientRect(),
      item = target.getBoundingClientRect();
    if (item.top < pane.top + 6) el.scrollTop += item.top - pane.top - 6;
    else if (item.bottom > pane.bottom - 6) el.scrollTop += item.bottom - pane.bottom + 6;
  }
  updateEdges();
}
useResizeObserver(rail, revealEntry);
watch([compact, () => props.definition.activeId, () => props.definition.items], revealEntry, {
  flush: 'post',
});
const tabs = computed(() => props.definition.items.slice(0, 4));
const overflowSelection = computed(() =>
  [...props.definition.items.slice(4), ...props.definition.utilities].find(
    (item) => item.id === props.definition.activeId,
  ),
);
const overflowBadge = computed(() =>
  [...props.definition.items.slice(4), ...props.definition.utilities].reduce(
    (sum, item) => sum + (item.badge || 0),
    0,
  ),
);
// Keep this query aligned with workspace-tabbar.css.
let disposeMedia: (() => void) | undefined;
let navigationFocused = false;
function trackFocus(event: FocusEvent) {
  const target = event.target as Node;
  navigationFocused = !!(menuPanel.value?.contains(target) || tabbar.value?.contains(target));
}
onMounted(() => {
  document.addEventListener('focusin', trackFocus);
  const media = window.matchMedia(compactWorkspaceQuery);
  const update = () => {
    const navigationHadFocus =
      navigationFocused ||
      menuPanel.value?.contains(document.activeElement) ||
      tabbar.value?.contains(document.activeElement);
    compact.value = media.matches;
    closeMenu();
    if (navigationHadFocus)
      void nextTick(() => {
        const navigation = media.matches ? tabbar.value : menuPanel.value;
        const buttons = Array.from(
          navigation?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [],
        ).filter((button) => button.getClientRects().length);
        const active = buttons.find((button) => button.getAttribute('aria-current') === 'page');
        (active || buttons[0])?.focus();
      });
  };
  update();
  void nextTick(revealEntry);
  media.addEventListener('change', update);
  disposeMedia = () => media.removeEventListener('change', update);
});
onScopeDispose(() => {
  disposeMedia?.();
  document.removeEventListener('focusin', trackFocus);
});
function closeMenu(restoreFocus = false) {
  moreOpen.value = false;
  emit('close');
  if (restoreFocus) moreTrigger.value?.focus();
}
async function toggleMenu() {
  if (moreOpen.value) return closeMenu(true);
  moreOpen.value = true;
  await nextTick();
  menuPanel.value?.querySelector<HTMLButtonElement>("[aria-current='page'], button")?.focus();
}
watch(
  // Background refreshes can rebuild the menu without changing the active page.
  [() => props.definition.id, () => props.definition.activeId],
  () => closeMenu(),
);
function select(item: WorkspaceMainMenuItem) {
  if (!item.disabled) {
    closeMenu();
    void props.definition.onSelect(item.id);
  }
}
type RailDrop = { kind: 'before' | 'after'; target: WorkspaceMainMenuItem };
const startDrag = useRowDrag<RailDrop>();
const reorderable = computed(() => !compact.value && !!props.definition.onReorder);
function moveEntry(source: WorkspaceMainMenuItem, drop: RailDrop, row: HTMLElement) {
  const items = props.definition.items;
  const order = items.filter((item) => item !== source);
  const index = order.indexOf(drop.target) + Number(drop.kind === 'after');
  if (index === items.indexOf(source)) return;
  order.splice(index, 0, source);
  const focused = row.matches(':focus-visible');
  props.definition.onReorder?.(order.map((item) => item.id));
  void nextTick(() => {
    if (focused) row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
  });
}
function dragEntry(event: PointerEvent, source: WorkspaceMainMenuItem) {
  if (!reorderable.value) return;
  const row = event.currentTarget as HTMLElement;
  const items = props.definition.items;
  startDrag(event, row, {
    enabled: () => reorderable.value && props.definition.items === items,
    scroller: '.rail-notes-navigation',
    targets(x, y) {
      const el = document.elementFromPoint(x, y);
      const rail = row.parentElement;
      if (!el || !rail?.contains(el)) return;
      const entry = el.closest<HTMLElement>('[data-rail-entry]');
      if (entry) return entry;
      // Gaps between buttons and the free space after the final entry are valid drops.
      const entries = [...rail.querySelectorAll<HTMLElement>('[data-rail-entry]')];
      return entries.find((item) => y < item.getBoundingClientRect().bottom) ?? entries.at(-1);
    },
    marker: 'railDrop',
    hintClass: 'rail-drag-hint',
    resolve(node, ratio) {
      const target = items.find((item) => item.id === node.dataset.railEntry);
      if (!target || target === source) return;
      const after =
        Math.abs(ratio - 0.5) < 0.1 ? items.indexOf(source) < items.indexOf(target) : ratio > 0.5;
      return { kind: after ? 'after' : 'before', target };
    },
    describe: (drop) =>
      drop
        ? '移到「' +
          (drop.target.label || '分隔线') +
          '」' +
          (drop.kind === 'before' ? '上方' : '下方')
        : '上下拖动排序，可跨分隔线',
    apply: (drop) => moveEntry(source, drop, row),
  });
}
function orderKey(event: KeyboardEvent, source: WorkspaceMainMenuItem) {
  if (
    !reorderable.value ||
    !event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !['ArrowUp', 'ArrowDown'].includes(event.key)
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  const items = props.definition.items,
    after = event.key === 'ArrowDown';
  const target = items[items.indexOf(source) + (after ? 1 : -1)];
  if (target)
    moveEntry(
      source,
      { target, kind: after ? 'after' : 'before' },
      event.currentTarget as HTMLElement,
    );
}
function menuKeydown(event: KeyboardEvent) {
  if (!moreOpen.value) return;
  if (event.key === 'Escape') {
    event.stopPropagation();
    event.preventDefault();
    closeMenu(true);
  } else if (event.key === 'Tab') {
    const buttons = Array.from(
      menuPanel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [],
    ).filter((button) => button.getClientRects().length);
    const first = buttons[0],
      last = buttons.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
}
</script>
<template>
  <div class="workspace-menu-host" @keydown="menuKeydown">
    <div v-if="moreOpen" class="workspace-menu-scrim" @click="closeMenu(true)"></div>
    <footer
      :id="panelId"
      ref="menuPanel"
      class="workspace-footer sidebar-footer workspace-main-menu"
      :class="{ 'workspace-menu-open': moreOpen }"
      :data-menu-id="definition.id"
      :role="compact ? 'dialog' : undefined"
      :aria-label="compact ? '更多导航' : undefined"
      :aria-modal="compact ? true : undefined"
    >
      <div class="workspace-menu-heading">
        <strong>{{ definition.label }}</strong
        ><button
          type="button"
          class="icon-button"
          aria-label="关闭更多导航"
          @click="closeMenu(true)"
        >
          <Icon name="close" :size="20" />
        </button>
      </div>
      <div class="workspace-menu-identity">
        <slot name="identity" :close="closeMenu" :compact="compact" />
      </div>
      <nav
        ref="rail"
        class="rail-notes-navigation"
        :class="{ 'has-above': !compact && moreAbove, 'has-below': !compact && moreBelow }"
        @scroll.passive="updateEdges"
        :aria-label="definition.label === 'DooKnow' ? '工作区' : definition.label + ' 主菜单'"
      >
        <template v-for="item in definition.items" :key="item.id">
          <span
            v-if="item.divider"
            class="rail-divider"
            :class="{ 'rail-group': item.label, 'row-drag-icon': reorderable }"
            role="separator"
            :tabindex="reorderable ? 0 : undefined"
            :title="item.label || '分隔线'"
            :aria-label="item.label || '分隔线'"
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            @pointerdown="dragEntry($event, item)"
            @keydown="orderKey($event, item)"
            :data-rail-entry="item.id"
            ><span v-if="item.label">{{ item.label }}</span></span
          >
          <button
            v-else
            type="button"
            :data-rail-entry="reorderable ? item.id : undefined"
            :aria-keyshortcuts="reorderable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined"
            @pointerdown="dragEntry($event, item)"
            @keydown="orderKey($event, item)"
            :disabled="item.disabled"
            :class="{ 'rail-apps-button': item.separated }"
            :title="item.title || item.label"
            :aria-label="
              item.id.startsWith('object:') || item.id.startsWith('app:') ? item.title : undefined
            "
            :aria-current="definition.activeId === item.id ? 'page' : undefined"
            @click="select(item)"
          >
            <slot name="icon" :item="item"
              ><Icon :name="item.icon" :size="21" :class="{ 'row-drag-icon': reorderable }"
            /></slot>
            <span>{{ item.label }}</span
            ><small v-if="item.badge" class="workspace-menu-badge">{{ item.badge }}</small>
          </button>
        </template>
      </nav>
      <nav
        class="footer-tools"
        :aria-label="definition.label === 'DooKnow' ? '常用工具' : definition.label + ' 工具'"
      >
        <button
          v-for="item in definition.utilities"
          :key="item.id"
          type="button"
          :disabled="item.disabled"
          :title="item.title || item.label"
          :aria-current="definition.activeId === item.id ? 'page' : undefined"
          @click="select(item)"
        >
          <slot name="icon" :item="item"><Icon :name="item.icon" :size="18" /></slot
          ><span>{{ item.label }}</span>
          <small v-if="item.badge" class="workspace-menu-badge">{{ item.badge }}</small>
        </button>
      </nav>
    </footer>
    <nav ref="tabbar" class="workspace-tabbar" :aria-label="definition.label + ' 标签导航'">
      <button
        v-for="item in tabs"
        :key="item.id"
        :aria-label="item.id.startsWith('app:') ? item.title : undefined"
        type="button"
        :disabled="item.disabled"
        :title="item.title || item.label"
        :aria-current="definition.activeId === item.id ? 'page' : undefined"
        @click="select(item)"
      >
        <slot name="icon" :item="item"><Icon :name="item.icon" :size="22" /></slot>
        <span>{{ item.label }}</span
        ><small v-if="item.badge" class="workspace-menu-badge">{{ item.badge }}</small>
      </button>
      <button
        ref="moreTrigger"
        type="button"
        aria-label="更多导航"
        aria-haspopup="dialog"
        :aria-controls="panelId"
        :aria-expanded="moreOpen"
        :aria-current="overflowSelection ? 'page' : undefined"
        title="更多导航"
        @click="toggleMenu"
      >
        <Icon :name="overflowSelection?.icon || 'more'" :size="22" />
        <span>更多</span
        ><small v-if="overflowBadge" class="workspace-menu-badge">{{ overflowBadge }}</small>
      </button>
    </nav>
  </div>
</template>
