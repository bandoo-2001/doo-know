<script setup lang="ts">
import { ref } from 'vue';
const props = withDefaults(
  defineProps<{
    modelValue: number;
    side?: 'left' | 'right' | 'top';
    min?: number;
    max?: number;
    defaultSize?: number;
    label?: string;
    controls?: string;
  }>(),
  {
    side: 'left',
    min: 240,
    max: 400,
    defaultSize: 260,
    label: '调整侧栏宽度',
    controls: 'notebook-navigation',
  },
);
const emit = defineEmits<{ 'update:modelValue': [size: number]; commit: [] }>();
const pointer = ref<number>();
let origin = 0,
  startSize = 0;
function coordinate(event: PointerEvent) {
  return props.side === 'top' ? event.clientY : event.clientX;
}
function update(size: number) {
  emit('update:modelValue', Math.max(props.min, Math.min(props.max, Math.round(size))));
}
function start(event: PointerEvent) {
  if (event.button !== 0 || !event.isPrimary || pointer.value !== undefined) return;
  origin = coordinate(event);
  startSize = props.modelValue;
  pointer.value = event.pointerId;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  event.preventDefault();
}
function move(event: PointerEvent) {
  if (pointer.value === event.pointerId)
    update(startSize + (coordinate(event) - origin) * (props.side === 'right' ? -1 : 1));
}
function finish(event: PointerEvent) {
  if (pointer.value !== event.pointerId) return;
  pointer.value = undefined;
  emit('commit');
}
function key(event: KeyboardEvent) {
  const step = props.side === 'right' ? -16 : 16;
  const size =
    event.key === 'Home'
      ? props.min
      : event.key === 'End'
        ? props.max
        : event.key === (props.side === 'top' ? 'ArrowUp' : 'ArrowLeft')
          ? props.modelValue - step
          : event.key === (props.side === 'top' ? 'ArrowDown' : 'ArrowRight')
            ? props.modelValue + step
            : undefined;
  if (size === undefined) return;
  event.preventDefault();
  update(size);
  emit('commit');
}
</script>
<template>
  <div
    :class="{
      'sidebar-resizer': side !== 'top',
      dragging: pointer !== undefined,
      'outline-resizer': side === 'right',
    }"
    role="separator"
    tabindex="0"
    :aria-label="label"
    :aria-orientation="side === 'top' ? 'horizontal' : 'vertical'"
    :aria-valuenow="modelValue"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-controls="controls"
    title="拖动调整目录宽度，双击还原"
    @pointerdown="start"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="finish"
    @lostpointercapture="finish"
    @keydown="key"
    @dblclick="
      update(defaultSize);
      emit('commit');
    "
  ></div>
</template>
