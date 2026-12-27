import type { MiniField, MiniRow, MiniTable, MiniView } from './studio.js';
import { finiteDecimal, formulaCall, validDate, numericKinds } from './mini-fields.js';
function displayNumber(value: number) {
  return Number.isFinite(value) ? String(Number(value.toPrecision(14))) : '#数值';
}
export function evaluate(table: MiniTable, row: MiniRow, field: MiniField): string {
  if (field.kind !== '公式') return row.cells[field.id] ?? '';
  const expr = formulaCall(field.options);
  if (!expr) return '#公式格式';
  const left = table.fields.find((f) => f.name === expr.left),
    right = table.fields.find((f) => f.name === expr.right);
  if (!left || !right || left.kind === '公式' || right.kind === '公式') return '#请引用普通字段';
  const a = row.cells[left.id] ?? '',
    b = row.cells[right.id] ?? '';
  if (expr.op === '拼接') return a + b;
  if (expr.op === '如果为空') return a.trim() ? a : b;
  if (!a.trim() || !b.trim()) return '';
  if (expr.op === '间隔天数')
    return validDate(a) && validDate(b)
      ? String((Date.parse(b) - Date.parse(a)) / 86400000)
      : '#日期';
  if (!finiteDecimal(a) || !finiteDecimal(b)) return '#数值';
  switch (expr.op) {
    case '加':
      return displayNumber(+a + +b);
    case '减':
      return displayNumber(+a - +b);
    case '乘':
      return displayNumber(+a * +b);
    case '除':
      return +b === 0 ? '#除数为零' : displayNumber(+a / +b);
  }
}
export function summary(values: string[]) {
  const numbers = values.filter(finiteDecimal).map(Number);
  if (!numbers.length) return '计数 0 · 无数值';
  const total = numbers.reduce((x, y) => x + y, 0);
  return (
    '计数 ' +
    numbers.length +
    ' · 合计 ' +
    displayNumber(total) +
    ' · 平均 ' +
    displayNumber(total / numbers.length) +
    ' · 最小 ' +
    Math.min(...numbers) +
    ' · 最大 ' +
    Math.max(...numbers)
  );
}

const natural = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' });
export function orderedRows(
  table: MiniTable,
  view: MiniView,
  show: (row: MiniRow, field: MiniField) => string,
) {
  const words = view.filter.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const rows = table.rows.filter((r) => {
    if (!words.length) return true;
    const cells = table.fields.map((f) => show(r, f).toLocaleLowerCase());
    return words.every((word) => cells.some((v) => v.includes(word)));
  });
  const sort = table.fields.find((f) => f.id === view.sort);
  if (sort) {
    const values = new Map(rows.map((r) => [r.id, show(r, sort)]));
    rows.sort((a, b) => {
      const x = values.get(a.id)!,
        y = values.get(b.id)!;
      if (!x.trim() || !y.trim()) return +!x.trim() - +!y.trim();
      const diff =
        finiteDecimal(x) && finiteDecimal(y) ? Number(x) - Number(y) : natural.compare(x, y);
      return diff * (view.desc ? -1 : 1);
    });
  }
  return rows;
}

export type MiniResult = {
  version: number;
  total: number;
  ids: string[];
  summary: Record<string, string>;
  offset?: number;
  rows?: MiniRow[];
};
export const miniPageSize = 50;
export function pageable(table: MiniTable, view: MiniView) {
  return (
    !view.group &&
    ['表格', '卡片'].includes(view.mode) &&
    !table.fields.some((f) => f.kind === '关联' || f.kind === '附件')
  );
}
export function queryTable(
  table: MiniTable,
  view: MiniView,
  version: number,
  limit: number,
  offset?: number,
): MiniResult {
  const rows = orderedRows(table, view, (row, f) => evaluate(table, row, f));
  const fields = table.fields.filter((f) => numericKinds.has(f.kind) || f.kind === '公式');
  const start = offset ?? 0;
  const selected = rows.slice(start, start + limit);
  return {
    version,
    total: rows.length,
    ids: selected.map((row) => row.id),
    ...(offset === undefined ? {} : { offset, rows: selected }),
    summary: Object.fromEntries(
      fields.map((f) => [f.id, summary(rows.map((r) => evaluate(table, r, f)))]),
    ),
  };
}
