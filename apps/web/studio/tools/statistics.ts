import { finiteDecimal } from '../../../../shared/mini-fields';
import type { MiniField, MiniRow } from '../../../../shared/studio';
import type { ToolChart, ToolMeasure } from '../../../../shared/personal-tools';

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
export const formatValue = (n: number | null) =>
  n !== null && Number.isFinite(n) ? number.format(n) : '—';
export type Point = { label: string; value: number; count: number };
export function report(
  fields: MiniField[],
  rows: MiniRow[],
  metric: ToolMeasure,
  chart?: ToolChart,
) {
  const id = (key: string) => fields.find((f) => f.name === key)?.id;
  const filter = metric.where && id(metric.where.field);
  const valueId = id(metric.value),
    groupId = chart && id(chart.group);
  const groups = new Map<string, number[]>();
  const accepted: number[] = [];
  const size =
    chart?.period === '年' ? 4 : chart?.period === '月' ? 7 : chart?.period === '日' ? 10 : 0;
  for (const row of rows) {
    if (metric.where && (!filter || row.cells[filter] !== metric.where.equals)) continue;
    let value = 1;
    if (metric.operation !== '计数') {
      const raw = valueId ? row.cells[valueId] : '';
      if (!raw || !finiteDecimal(raw)) continue;
      value = Number(raw);
    }
    accepted.push(value);
    if (!groupId) continue;
    const raw = row.cells[groupId]?.trim();
    const group = raw ? (size ? raw.slice(0, size) : raw) : '未填写';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(value);
  }
  function reduce(values: number[]) {
    if (metric.operation === '计数') return values.length;
    if (metric.operation === '最大') return Math.max(...values);
    if (metric.operation === '最小') return Math.min(...values);
    const total = values.reduce((a, b) => a + b, 0);
    return metric.operation === '平均' ? total / values.length : total;
  }
  const points: Point[] = [...groups].map(([label, values]) => ({
    label,
    value: reduce(values),
    count: values.length,
  }));
  const time = !!size || (groupId && fields.find((f) => f.id === groupId)?.kind === '日期');
  const chronological = chart?.type === '折线图' || time;
  if (chronological)
    points.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { numeric: true }));
  else points.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  let note = '';
  if (chronological && points.length > 12) {
    points.splice(0, points.length - 12);
    note = '仅展示末尾 12 组';
  } else if (!chronological && points.length > 7) {
    const rest = points.splice(6).flatMap((p) => groups.get(p.label)!);
    points.push({ label: '其余分组', value: reduce(rest), count: rest.length });
  }
  const total = accepted.length || metric.operation === '计数' ? reduce(accepted) : null;
  return { points, total, note };
}
