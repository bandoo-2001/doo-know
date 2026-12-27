import { finiteDecimal, validDate } from '../../../../shared/mini-fields';
import type { MiniField, MiniRow } from '../../../../shared/studio';
import type { ToolChart, ToolMeasure } from '../../../../shared/personal-tools';

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 });
export const formatValue = (n: number | null) =>
  n !== null && Number.isFinite(n) ? number.format(n) : '—';
export type Point = { label: string; keys: string[]; value: number; count: number };
export type Drill = { chartIndex: number; label: string; keys: string[] };
const groupKey = (raw: string | undefined, period: ToolChart['period']) => {
  const key = raw?.trim() ?? '';
  return period === '年' ? key.slice(0, 4) : period === '月' ? key.slice(0, 7) : key;
};
function accumulator(fields: MiniField[], metric: ToolMeasure) {
  const id = (key: string) => fields.find((f) => f.name === key)?.id;
  const filter = metric.where && id(metric.where.field);
  const valueId = id(metric.value);
  return (row: MiniRow): number | undefined => {
    if (metric.where && (!filter || row.cells[filter] !== metric.where.equals)) return;
    if (metric.operation === '计数') return 1;
    const raw = valueId && row.cells[valueId];
    return raw && finiteDecimal(raw) ? Number(raw) : undefined;
  };
}
export function contributors(
  fields: MiniField[],
  rows: MiniRow[],
  chart: ToolChart,
  keys: string[],
) {
  const id = fields.find((f) => f.name === chart.group)?.id;
  if (!id) return [];
  const accept = accumulator(fields, chart),
    selected = new Set(keys);
  return rows.filter(
    (r) => accept(r) !== undefined && selected.has(groupKey(r.cells[id], chart.period)),
  );
}
export function report(
  fields: MiniField[],
  rows: MiniRow[],
  metric: ToolMeasure,
  chart?: ToolChart,
) {
  const group = chart && fields.find((f) => f.name === chart.group);
  const accept = accumulator(fields, metric);
  const groups = new Map<string, number[]>(),
    accepted: number[] = [];
  for (const row of rows) {
    const value = accept(row);
    if (value === undefined) continue;
    accepted.push(value);
    if (!group || !chart) continue;
    const key = groupKey(row.cells[group.id], chart.period);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(value);
  }
  function reduce(values: number[]) {
    if (metric.operation === '计数') return values.length;
    if (metric.operation === '最大') return Math.max(...values);
    if (metric.operation === '最小') return Math.min(...values);
    const sum = values.reduce((a, b) => a + b, 0);
    return metric.operation === '平均' ? sum / values.length : sum;
  }
  const points: Point[] = [...groups].map(([label, values]) => ({
    label: label || '未填写',
    keys: [label],
    value: reduce(values),
    count: values.length,
  }));
  const chronological = chart?.type === '折线图' || group?.kind === '日期';
  if (chronological)
    points.sort((a, b) => a.keys[0].localeCompare(b.keys[0], 'zh-CN', { numeric: true }));
  else points.sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const notes: string[] = [];
  if (chronological && points.length > 12) {
    const hidden = points.length - 12;
    points.splice(0, hidden);
    notes.push('仅展示末尾 12 组，隐藏 ' + hidden + ' 组');
  } else if (!chronological && points.length > 7) {
    const keys = points.splice(6).flatMap((p) => p.keys),
      rest = keys.flatMap((k) => groups.get(k)!);
    points.push({ label: '其余分组', keys, value: reduce(rest), count: rest.length });
    notes.push('其余分组合并 ' + keys.length + ' 组');
  }
  const total = accepted.length || metric.operation === '计数' ? reduce(accepted) : null;
  if (accepted.length < rows.length)
    notes.push('按条件或空值排除 ' + (rows.length - accepted.length) + ' 条');
  return { points, total, count: accepted.length, note: notes.join(' · ') };
}
export function monthRange(offset: number, now = new Date()) {
  const month = now.getMonth() + offset,
    year = now.getFullYear();
  return [new Date(Date.UTC(year, month, 1)), new Date(Date.UTC(year, month + 1, 0))].map((day) =>
    day.toISOString().slice(0, 10),
  );
}
export function previousRange(from: string, to: string) {
  if (!validDate(from) || !validDate(to) || from > to) return;
  const start = Date.parse(from),
    end = Date.parse(to);
  const previousEnd = new Date(start - 86400000);
  const startDate = new Date(from),
    after = new Date(end + 86400000);
  const wholeMonths = startDate.getUTCDate() === 1 && after.getUTCDate() === 1;
  const previousStart = wholeMonths
    ? Date.UTC(
        startDate.getUTCFullYear(),
        startDate.getUTCMonth() -
          ((after.getUTCFullYear() - startDate.getUTCFullYear()) * 12 +
            after.getUTCMonth() -
            startDate.getUTCMonth()),
        1,
      )
    : start - (end - start + 86400000);
  if (new Date(previousStart).getUTCFullYear() < 1) return;
  return [
    new Date(previousStart).toISOString().slice(0, 10),
    previousEnd.toISOString().slice(0, 10),
  ];
}
