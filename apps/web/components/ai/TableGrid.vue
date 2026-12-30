<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { coordinate, gridPage, letters, type Point, type TableSource } from './table-range';

const props = defineProps<{ source: TableSource; range: string; title: string }>();
const emit = defineEmits<{ select: [range: string] }>();
const windowStart = ref({ row: 1, column: 1 });
const anchor = ref<Point>();
const frame = ref<HTMLDivElement>();
const grid = computed(() => {
  try {
    return gridPage(props.source, windowStart.value);
  } catch {
    return undefined;
  }
});
const rowNumbers = computed(() => list('row', grid.value?.height ?? 0, grid.value?.rows ?? 0));
const columnNumbers = computed(() => list('column', grid.value?.width ?? 0, grid.value?.cols ?? 0));
function list(key: keyof Point, size: number, count: number) {
  const start = windowStart.value[key];
  return Array.from(
    { length: Math.min(count, Math.max(0, size - start + 1)) },
    (_, i) => start + i,
  );
}
const bounds = computed(() => {
  const [start, end = start, extra] = props.range.trim().toUpperCase().split(':');
  return { first: coordinate(start), last: coordinate(end), extra };
});
function inside(row: number, column: number) {
  const { first, last, extra } = bounds.value;
  return !!(
    extra === undefined &&
    first &&
    last &&
    first.row <= row &&
    row <= last.row &&
    first.column <= column &&
    column <= last.column
  );
}
function move(key: keyof Point, delta: number) {
  windowStart.value = { ...windowStart.value, [key]: Math.max(1, windowStart.value[key] + delta) };
  frame.value?.scrollTo(0, 0);
}
function jump() {
  const first = bounds.value.first,
    g = grid.value;
  if (!g || !first || first.row > g.height || first.column > g.width) return;
  windowStart.value = {
    row: first.row - ((first.row - 1) % g.rows),
    column: first.column - ((first.column - 1) % g.cols),
  };
  requestAnimationFrame(() =>
    frame.value
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
  );
}
defineExpose({ jump });
watch(
  () => props.range,
  (value) => {
    const first = anchor.value;
    if (first && value !== letters(first.column) + first.row) anchor.value = undefined;
  },
);
function select(row: number, column: number) {
  const first = anchor.value;
  if (!first) {
    anchor.value = { row, column };
    emit('select', letters(column) + row);
    return;
  }
  anchor.value = undefined;
  const low = letters(Math.min(first.column, column)) + Math.min(first.row, row);
  const high = letters(Math.max(first.column, column)) + Math.max(first.row, row);
  emit('select', low === high ? low : low + ':' + high);
}
let drag: Point | undefined;
function down(event: PointerEvent, row: number, column: number) {
  drag = event.pointerType === 'mouse' && event.button === 0 ? { row, column } : undefined;
}
function up(row: number, column: number) {
  if (drag && (drag.row !== row || drag.column !== column)) {
    anchor.value = drag;
    select(row, column);
  }
  drag = undefined;
}
</script>
<template>
  <div class="sheet">
    <small v-if="!grid || !grid.width">无法按坐标显示，请返回文字视图手动选段。</small>
    <template v-else>
      <div class="tools">
        <b>{{ title }}</b>
        <span>
          <button
            type="button"
            aria-label="上一组行"
            :disabled="windowStart.row === 1"
            @click="move('row', -grid.rows)"
          >
            ‹
          </button>
          {{ rowNumbers[0] }}–{{ rowNumbers.at(-1) }} / {{ grid.height }} 行
          <button
            type="button"
            aria-label="下一组行"
            :disabled="rowNumbers.at(-1) === grid.height"
            @click="move('row', grid.rows)"
          >
            ›
          </button>
        </span>
        <span v-if="grid.width > grid.cols">
          <button
            type="button"
            aria-label="上一组列"
            :disabled="windowStart.column === 1"
            @click="move('column', -grid.cols)"
          >
            ‹
          </button>
          {{ letters(windowStart.column) }}–{{ letters(columnNumbers.at(-1)!) }} 列
          <button
            type="button"
            aria-label="下一组列"
            :disabled="columnNumbers.at(-1) === grid.width"
            @click="move('column', grid.cols)"
          >
            ›
          </button>
        </span>
      </div>
      <div class="viewport" ref="frame">
        <table :aria-label="title + ' 表格'">
          <thead>
            <tr>
              <th></th>
              <th v-for="c in columnNumbers" :key="c" scope="col">{{ letters(c) }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rowNumbers" :key="r">
              <th scope="row">{{ r }}</th>
              <td v-for="c in columnNumbers" :key="c">
                <button
                  type="button"
                  :aria-label="'单元格 ' + letters(c) + r"
                  :aria-pressed="inside(r, c)"
                  @click="select(r, c)"
                  @pointerdown="down($event, r, c)"
                  @pointerup="up(r, c)"
                  @pointercancel="drag = undefined"
                >
                  {{ grid.cells.get(letters(c) + r) }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <small>{{
        anchor
          ? '已选起点。再点一个格子圈定范围，或直接预览单格。'
          : '点选两个角或用鼠标拖选。长内容已折叠，预览区域可核对全文。'
      }}</small>
    </template>
  </div>
</template>
<style scoped>
.sheet {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 170px;
  padding: 10px 12px;
  gap: 10px;
  overflow: auto;
  background: var(--panel);
}
.tools,
.tools span {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
.tools {
  flex-wrap: wrap;
}
.tools b {
  margin-right: auto;
  overflow-wrap: anywhere;
}
.tools button {
  padding: 2px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--panel);
  font-size: 16px;
  color: inherit;
}
.tools button:disabled {
  opacity: 0.4;
}
.viewport {
  flex: 1;
  min-height: 80px;
  overflow: auto;
  border-radius: 9px;
  border: 1px solid var(--border);
}
table {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  user-select: none;
  font-variant-numeric: tabular-nums;
}
td,
th {
  border-right: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
  padding: 0;
  height: 40px;
}
th {
  background: var(--surface);
  color: var(--muted);
  font-weight: 500;
  font-size: 12px;
  position: sticky;
  min-width: 36px;
}
thead th {
  top: 0;
  z-index: 1;
  height: 32px;
}
tbody th {
  left: 0;
}
thead th:first-child {
  left: 0;
  z-index: 2;
}
td button {
  width: 100%;
  min-width: 88px;
  max-width: 290px;
  height: 100%;
  min-height: 40px;
  padding: 6px 10px;
  color: inherit;
  background: var(--panel);
  border: 0;
  cursor: cell;
  font: inherit;
  text-align: left;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
td button[aria-pressed='true'],
td button:hover {
  background: var(--blue-soft);
  box-shadow: inset 0 0 0 1px var(--blue);
  color: var(--blue);
}
small {
  color: var(--muted);
  line-height: 1.6;
  font-size: 12px;
}
</style>
