<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { MiniField, MiniRow } from '../../../../shared/studio';
import type { ToolChart } from '../../../../shared/personal-tools';
import { report, formatValue, type Point } from './statistics';
const props = defineProps<{
  chart: ToolChart;
  fields: MiniField[];
  rows: MiniRow[];
  prior?: MiniRow[];
}>();
const emit = defineEmits<{ detail: [point: Point] }>();
const series = computed(() => report(props.fields, props.rows, props.chart, props.chart));
const priorReport = computed(() =>
  props.prior ? report(props.fields, props.prior, props.chart) : undefined,
);
const values = computed(() => series.value.points);
const picked = ref(-1);
watch(values, () => (picked.value = -1));
const max = computed(() => Math.max(0, ...values.value.map((p) => p.value)));
const min = computed(() => Math.min(0, ...values.value.map((p) => p.value)));
const ratio = (v: number) => (v - min.value) / (max.value - min.value || 1);
const sum = computed(() => values.value.reduce((s, p) => s + p.value, 0));
const canSum = computed(() => ['计数', '合计'].includes(props.chart.operation));
const ring = computed(
  () => props.chart.type === '环形图' && min.value >= 0 && sum.value > 0 && canSum.value,
);
const overflow = computed(
  () =>
    values.value.some((p) => !Number.isFinite(p.value)) ||
    !Number.isFinite(max.value - min.value) ||
    !Number.isFinite(sum.value),
);
const color = (i: number) =>
  ['var(--tool-accent)', '#70bda8', '#e3ad62', '#8590de', '#df8197', '#5ca1c9', '#9aa7ba'][i];
const segments = computed(() => {
  let angle = 0;
  return values.value
    .map((p, i) => {
      const start = angle;
      angle += (p.value / sum.value) * 360;
      return color(i) + ' ' + start + 'deg ' + angle + 'deg';
    })
    .join(',');
});
const x = (i: number) =>
  values.value.length === 1 ? 160 : 14 + (292 * i) / (values.value.length - 1);
const y = (value: number) => 106 - ratio(value) * 92;
const line = computed(() => values.value.map((p, i) => x(i) + ',' + y(p.value)).join(' '));
const selected = computed(() => values.value[picked.value] ?? values.value.at(-1));
</script>
<template>
  <section class="tool-chart" :aria-label="chart.title">
    <header>
      <h3>{{ chart.title }}</h3>
      <small>{{
        chart.operation === '计数' ? '计数' : chart.value + ' · ' + chart.operation
      }}</small>
    </header>
    <p class="chart-note" v-if="chart.where">
      {{ chart.where.field }}为「{{ chart.where.equals }}」
    </p>
    <div class="chart-comparison" v-if="priorReport">
      <span>本期 {{ formatValue(series.total) }}{{ series.total !== null ? chart.unit : '' }}</span>
      <span
        >上期 {{ formatValue(priorReport.total)
        }}{{ priorReport.total !== null ? chart.unit : '' }}</span
      >
      <span v-if="series.total !== null && priorReport.total !== null"
        >变化 {{ series.total > priorReport.total ? '+' : ''
        }}{{ formatValue(series.total - priorReport.total) }}{{ chart.unit }}</span
      >
    </div>
    <p v-if="!values.length" class="chart-empty">还没有匹配的数据</p>
    <p v-else-if="overflow" class="chart-empty">数据超出统计范围</p>
    <div v-else-if="ring" class="ring-layout">
      <div
        class="tool-ring"
        :style="{ background: 'conic-gradient(' + segments + ')' }"
        aria-hidden="true"
      >
        <div>
          <small>合计</small><strong>{{ formatValue(sum) }}</strong>
        </div>
      </div>
      <div class="ring-legend">
        <button
          type="button"
          v-for="(p, i) in values"
          :key="i"
          @click="emit('detail', p)"
          :aria-label="
            '查看' + p.label + '明细，' + p.count + '条，' + formatValue(p.value) + chart.unit
          "
        >
          <i :style="{ background: color(i) }"></i><span :title="p.label">{{ p.label }}</span
          ><b>{{ formatValue(p.value) }}{{ chart.unit }}</b
          ><small>{{ Math.round((100 * p.value) / sum) }}%</small>
        </button>
      </div>
    </div>
    <div v-else-if="chart.type === '折线图'" class="trend-layout">
      <div v-if="selected" class="chart-tip">
        <span
          >{{ selected.label }}
          <strong>{{ formatValue(selected.value) }} {{ chart.unit }}</strong></span
        >
        <small v-if="values.length > 1"
          >最高 {{ formatValue(Math.max(...values.map((item) => item.value))) }}</small
        >
      </div>
      <svg viewBox="0 0 320 118" role="group" :aria-label="chart.title + '趋势'">
        <path
          v-for="n in [14, 37, 60, 83, 106]"
          :key="n"
          :d="'M14 ' + n + ' H306'"
          stroke="var(--border)"
          stroke-dasharray="3 4"
        />
        <line x1="14" :y1="y(0)" x2="306" :y2="y(0)" stroke="var(--ui-field-line)" />
        <polyline
          :points="line"
          stroke="var(--tool-accent)"
          fill="none"
          stroke-linejoin="round"
          stroke-width="2.8"
        />
        <g
          v-for="(p, i) in values"
          :key="i"
          @pointerenter="picked = i"
          role="button"
          @click="emit('detail', p)"
          @keydown.enter.prevent="emit('detail', p)"
          @keydown.space.prevent="emit('detail', p)"
          @focus="picked = i"
          tabindex="0"
          :aria-label="
            '查看' + p.label + '明细，' + p.count + '条，' + formatValue(p.value) + chart.unit
          "
        >
          <circle
            :cx="x(i)"
            :cy="y(p.value)"
            :r="selected === p ? 5 : 3.6"
            fill="var(--tool-accent)"
            stroke="var(--panel)"
            stroke-width="1.5"
          />
          <circle :cx="x(i)" :cy="y(p.value)" r="12" fill="transparent">
            <title>{{ p.label }} · {{ formatValue(p.value) }}{{ chart.unit }}</title>
          </circle>
        </g>
      </svg>
      <div class="trend-dates">
        <span v-if="values.length === 1">暂无其他分组可供对比</span>
        <template v-else
          ><span>{{ values[0].label }}</span
          ><span>{{ values.at(-1)?.label }}</span></template
        >
      </div>
    </div>
    <div v-else class="bar-layout">
      <button
        type="button"
        v-for="(p, i) in values"
        :key="i"
        class="tool-bar"
        @click="emit('detail', p)"
        :aria-label="
          '查看' + p.label + '明细，' + p.count + '条，' + formatValue(p.value) + chart.unit
        "
      >
        <span :title="p.label">{{ p.label }}</span>
        <div>
          <i
            :style="{
              left: 100 * Math.min(ratio(0), ratio(p.value)) + '%',
              width: 100 * Math.abs(ratio(p.value) - ratio(0)) + '%',
            }"
            :class="{ negative: p.value < 0 }"
          ></i>
        </div>
        <b>{{ formatValue(p.value) }}{{ chart.unit }}</b>
      </button>
      <small v-if="chart.type === '环形图'">该组数据不适合计算占比，已用柱状图展示。</small>
    </div>
    <small v-if="values.length" class="chart-count"
      >按{{ chart.group }}{{ chart.period === '原值' ? '' : ' · 每' + chart.period }}分组 ·
      {{ series.count }} 条{{ chart.operation === '计数' ? '' : '有效数值' }} ·
      点选分组看明细</small
    >
    <small v-if="series.note" class="chart-count">{{ series.note }}</small>
  </section>
</template>
<style scoped>
.chart-comparison {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 12px;
  margin-top: 6px;
  color: var(--tool-ink);
  font-size: 13px;
}
.tool-chart {
  min-width: 0;
  border: 1px solid var(--border);
  background: var(--panel);
  border-radius: 16px;
  padding: clamp(14px, 2vw, 21px);
  container: chart / inline-size;
}
.tool-chart header,
.trend-dates {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.tool-chart header h3 {
  font-size: 16px;
  line-height: 1.45;
  margin: 0;
  color: var(--text);
}
.tool-chart small,
.trend-dates,
.chart-note {
  color: var(--muted);
  font-size: 12px;
}
.tool-chart .chart-empty {
  display: grid;
  min-height: 140px;
  place-items: center;
  color: var(--muted);
  font-size: 14px;
}
.tool-chart b {
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  font-weight: 600;
}
.ring-layout {
  display: flex;
  align-items: center;
  gap: 6%;
  margin-top: 18px;
  min-height: 164px;
}
.tool-ring {
  flex: none;
  width: 34%;
  max-width: 154px;
  aspect-ratio: 1;
  display: grid;
  place-items: center;
  border-radius: 100%;
}
.tool-ring div {
  background: var(--panel);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border-radius: 100%;
  width: 72%;
  height: 72%;
  font-size: clamp(12px, 3.7cqw, 19px);
}
.tool-ring strong {
  max-width: 88%;
  text-align: center;
  line-height: 1.2;
}
.ring-legend,
.bar-layout {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.tool-chart .ring-legend button {
  display: grid;
  grid-template-columns: 9px minmax(40px, 1fr) auto auto;
  align-items: center;
  gap: 7px;
  font-size: 13px;
}
.tool-chart .ring-legend button,
.tool-chart button.tool-bar {
  border: 0;
  padding: 3px 4px;
  min-height: 32px;
  background: none;
  color: var(--text);
  text-align: start;
}
.tool-chart .ring-legend button:hover,
.tool-chart button.tool-bar:hover {
  background: var(--tool-subtle);
}
.chart-count {
  display: block;
  line-height: 1.5;
  margin-top: 9px;
}
.ring-legend i {
  width: 9px;
  height: 9px;
  border-radius: 3px;
}
.ring-legend span,
.tool-bar span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.bar-layout {
  margin-top: 22px;
}
.tool-chart button.tool-bar {
  display: grid;
  grid-template-columns: minmax(52px, 23%) minmax(28px, 1fr) auto;
  gap: 10px;
  align-items: center;
  font-size: 13px;
}
.tool-bar div {
  position: relative;
  width: 100%;
  height: 10px;
  background: var(--surface);
  border-radius: 4px;
}
.tool-bar i {
  position: absolute;
  top: 0;
  height: 100%;
  background: var(--tool-accent);
  border-radius: 4px;
}
.tool-bar i.negative {
  background: #d46461;
}
.trend-layout svg {
  width: 100%;
  max-height: 154px;
  display: block;
  overflow: visible;
}
.trend-layout g {
  cursor: pointer;
}
.chart-tip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 8px;
  font-size: 13px;
  color: var(--muted);
}
.chart-tip strong {
  color: var(--tool-accent);
  font-size: 16px;
}
@container chart (max-width:320px) {
  .ring-layout {
    flex-direction: column;
    gap: 12px;
  }
  .tool-ring {
    width: 110px;
  }
  .ring-legend {
    width: 100%;
  }
  .tool-chart .ring-legend button,
  .tool-chart button.tool-bar {
    min-height: 42px;
  }
}
</style>
