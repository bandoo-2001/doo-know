<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { toDooUiScale as scale } from '../../platform-theme';
import SidebarResizer from '../SidebarResizer.vue';

const props = defineProps<{
  active: boolean;
  controls: string;
  viewportWidth: number;
  docked: boolean;
}>();
const emit = defineEmits<{ resize: [width: number | undefined] }>();
const storageKey = 'to-doo.navigation-directory-width.v1';
const minimum = 176;
const maximum = 480;

function readWidth() {
  try {
    const width = Number(localStorage.getItem(storageKey));
    if (Number.isInteger(width) && width >= minimum && width <= maximum) return width;
  } catch {
    // A browser can deny storage while still allowing an in-session width.
  }
}
const preferred = ref(readWidth());
const preview = ref<number>();
const defaultWidth = computed(() =>
  Math.round(Math.min(256, scale.navWidth + Math.max(0, props.viewportWidth - 1600) / 10)),
);
// Reserve the same content, gutters and reader minimum as the docked task grid.
// A narrower window must not replace the user's preferred width in storage.
const limit = computed(() => {
  const reserved =
    scale.collapsedNavWidth +
    scale.listMinWidth +
    3 * scale.pagePadding +
    (props.docked ? scale.detailMinWidth : 0);
  return Math.max(minimum, Math.min(maximum, props.viewportWidth - reserved));
});
const width = computed(() =>
  Math.min(limit.value, preview.value ?? preferred.value ?? defaultWidth.value),
);

function save(value?: number) {
  preferred.value = value;
  try {
    if (value === undefined) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, String(value));
  } catch {
    // Keep the current session usable even without persistent browser storage.
  }
}
function commit() {
  const next = preview.value;
  preview.value = undefined;
  if (next !== undefined && next !== width.value) save(next);
}
function reset() {
  preview.value = undefined;
  save();
}
function syncPreference(event: StorageEvent) {
  if (event.key === storageKey || event.key === null) preferred.value = readWidth();
}
onMounted(() => window.addEventListener('storage', syncPreference));
onBeforeUnmount(() => window.removeEventListener('storage', syncPreference));
watch(
  () => props.active,
  () => {
    preview.value = undefined;
  },
);
watch(
  () =>
    props.active && (preview.value !== undefined || preferred.value !== undefined)
      ? width.value
      : undefined,
  (value) => emit('resize', value),
  { immediate: true },
);
</script>

<template>
  <SidebarResizer
    v-if="active"
    :model-value="width"
    @update:model-value="preview = $event"
    class="todo-directory-resizer"
    label="调整清单导航宽度"
    :controls="controls"
    :min="minimum"
    :max="limit"
    :default-width="defaultWidth"
    :aria-valuetext="width + ' 像素'"
    title="拖动或使用左右方向键调整清单宽度，双击或按回车恢复默认"
    @commit="commit"
    @pointercancel.capture="preview = undefined"
    @lostpointercapture.capture="preview = undefined"
    @dblclick.capture="reset"
    @keydown.enter.prevent="reset"
  />
</template>
