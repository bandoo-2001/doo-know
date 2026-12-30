<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useEventListener } from '@vueuse/core';
import Icon from './Icon.vue';

const props = defineProps<{
  scroller?: HTMLElement;
  handle?: HTMLElement;
  disabled: boolean;
  refresh: () => Promise<void>;
}>();
const scroller = computed(() => props.scroller);
const surfaces = computed(() =>
  [props.handle, props.scroller].filter((el): el is HTMLElement => !!el),
);
const threshold = 72;
const distance = ref(0);
const pending = ref(false);
const ready = computed(() => distance.value >= threshold);
let start: { x: number; y: number; pointer?: number } | undefined;

function available() {
  return !props.disabled && !pending.value && scroller.value && scroller.value.scrollTop <= 0;
}
function cancel() {
  start = undefined;
  distance.value = 0;
}
function move(x: number, y: number, event: Event) {
  if (!start) return;
  const dy = y - start.y;
  if (!available() || dy < 0 || (!distance.value && Math.abs(x - start.x) > dy)) return cancel();
  if (!event.cancelable) return cancel();
  event.preventDefault();
  distance.value = dy;
}
async function release() {
  const trigger = start && ready.value && available();
  cancel();
  if (!trigger) return;
  pending.value = true;
  try {
    await props.refresh();
  } finally {
    pending.value = false;
  }
}

// Touch on the icon and mouse on the entire row belong to library reordering.
useEventListener(
  surfaces,
  'touchstart',
  (event) => {
    cancel();
    if (
      !available() ||
      event.touches.length !== 1 ||
      (event.target as Element).closest('.row-drag-icon,.tree-more,.tree-toggle')
    )
      return;
    const point = event.touches[0];
    start = { x: point.clientX, y: point.clientY };
  },
  { passive: true },
);
useEventListener(
  surfaces,
  'touchmove',
  (event) => {
    if (event.touches.length !== 1) return cancel();
    const point = event.touches[0];
    move(point.clientX, point.clientY, event);
  },
  { passive: false },
);
useEventListener(surfaces, 'touchend', release);
useEventListener(surfaces, 'touchcancel', cancel);
useEventListener(surfaces, 'pointerdown', (event) => {
  if (
    event.pointerType !== 'mouse' ||
    event.button !== 0 ||
    !available() ||
    (event.target as Element).closest('.tree-row,button')
  )
    return;
  const el = event.currentTarget as HTMLElement;
  if (event.clientX >= el.getBoundingClientRect().left + el.clientWidth) return;
  start = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
  el.setPointerCapture(event.pointerId);
  event.preventDefault();
});
useEventListener(surfaces, 'pointermove', (event) => {
  if (start?.pointer === event.pointerId) move(event.clientX, event.clientY, event);
});
useEventListener(surfaces, 'pointerup', (event) => {
  if (start?.pointer === event.pointerId) void release();
});
useEventListener(surfaces, ['pointercancel', 'lostpointercapture'], (event) => {
  if (start?.pointer === event.pointerId) cancel();
});
useEventListener('blur', cancel);
useEventListener('keydown', (event) => {
  if (event.key === 'Escape') cancel();
});
watch([scroller, () => props.disabled], cancel);
</script>

<template>
  <div
    class="tree-pull"
    role="status"
    :class="{ ready, pending, pulling: distance > 0 }"
    :style="{ height: (pending ? 36 : Math.min(distance * 0.55, 60)) + 'px' }"
  >
    <template v-if="distance || pending">
      <Icon
        name="refresh"
        :size="15"
        :style="{ transform: 'rotate(' + Math.min(distance * 3, 270) + 'deg)' }"
      />
      {{ pending ? '正在刷新目录…' : ready ? '松开刷新' : '下拉刷新' }}
    </template>
  </div>
</template>

<style scoped>
:global(.tree-heading:has(.tree-pull-handle) .note-views) {
  flex: none;
  padding-inline: 2px;
}
:global(.tree-heading .tree-pull-handle) {
  display: grid;
  place-items: center;
  height: 32px;
  min-width: 16px;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
:global(.tree-pull-handle::before) {
  content: '';
  width: min(28px, 85%);
  height: 3px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--muted) 35%, transparent);
}
:global(.tree-pull-handle:is(:hover, :active)::before) {
  background: var(--blue);
}
:global(.tree-pull-handle:active) {
  cursor: grabbing;
}
.tree-pull {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  pointer-events: none;
  user-select: none;
}
.tree-pull.ready,
.tree-pull.pending {
  color: var(--blue);
}
@media (prefers-reduced-motion: no-preference) {
  .tree-pull:not(.pulling) {
    transition: height 160ms ease-out;
  }
  .tree-pull.pending svg {
    animation: tree-pull-spin 850ms linear infinite;
  }
}
@keyframes tree-pull-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
