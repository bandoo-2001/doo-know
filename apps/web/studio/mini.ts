import { z } from 'zod';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  studioSchema,
  type MiniField,
  type MiniRow,
  type MiniTable,
  type MiniView,
  type Studio,
} from '../../../shared/studio';
import {
  enumValues,
  finiteDecimal,
  formulaCall,
  miniDataIssue,
  miniTableIssue,
  validDate,
  validateCell,
} from '../../../shared/mini-fields';
export { enumValues, validDate, validateCell } from '../../../shared/mini-fields';

export const uuid = () => crypto.randomUUID();
export const newField = (
  name = '名称',
  kind: MiniField['kind'] = '文本',
  options = '',
): MiniField => ({ id: uuid(), name, kind, options, required: false, initial: '' });
export const defaultView = (): MiniView => ({
  name: '默认',
  mode: '表格',
  filter: '',
  group: '',
  sort: '',
  desc: false,
});
export function newTable(name: string, fields = [newField()]): MiniTable {
  return { id: uuid(), name, fields, rows: [], views: [] };
}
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

// Build the complete new schema and values before changing any live data.
export function changeField(table: MiniTable, field: MiniField, remove = false): MiniTable {
  const old = table.fields.find((f) => f.id === field.id);
  if (remove && !old) throw Error('字段已被移除');
  const next = { ...field, name: field.name.trim() };
  if (next.kind === '公式') {
    next.required = false;
    next.initial = '';
  } else if (next.kind !== '枚举') next.options = '';
  const fields = table.fields
    .filter((f) => !remove || f.id !== field.id)
    .map((f) => {
      if (f.id === field.id) return next;
      if (!old || f.kind !== '公式') return f;
      const expression = formulaCall(f.options);
      if (!expression || ![expression.left, expression.right].includes(old.name)) return f;
      if (remove || next.kind === '公式') throw Error('请先处理引用此列的公式「' + f.name + '」');
      const args = [expression.left, expression.right].map((v) => (v === old.name ? next.name : v));
      return { ...f, options: expression.op + '(' + args.join(',') + ')' };
    });
  if (!old) fields.push(next);
  if (!fields.length) throw Error('请至少保留一个字段');
  const rows = table.rows.map((row) => {
    const cells = { ...row.cells };
    if (remove || next.kind === '公式') delete cells[next.id];
    else if (!old || old.kind === '公式') cells[next.id] = next.initial;
    return { id: row.id, cells };
  });
  const views = table.views.map((v) =>
    !remove
      ? v
      : {
          ...v,
          group: v.group === field.id ? '' : v.group,
          sort: v.sort === field.id ? '' : v.sort,
        },
  );
  const updated = { ...table, fields, rows, views };
  const issue = miniTableIssue(updated);
  if (issue) throw Error(issue);
  return updated;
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

export function miniLinks(databases: Studio['databases'], links: { id: string; title: string }[]) {
  const map = new Map(links.map((link) => [link.id, link.title]));
  for (const d of databases)
    for (const t of d.tables) {
      const label = t.fields.find((f) => f.kind === '文本') || t.fields[0];
      for (const r of t.rows)
        map.set(
          'row:' + r.id,
          d.name + ' / ' + t.name + ' · ' + ((label && evaluate(t, r, label)) || r.id),
        );
    }
  return map;
}
export function displayCell(
  t: MiniTable,
  row: MiniRow,
  f: MiniField,
  links: Map<string, string>,
  files: Set<string>,
) {
  const v = evaluate(t, row, f);
  if (v && f.kind === '关联') return links.get(v) || '关联失效或未载入';
  if (v && f.kind === '附件' && !files.has(v)) return '附件失效 · ' + v;
  return v;
}

// Keep private view names and filters out of note text, exports and public snapshots.
export function viewKey(table: MiniTable, view: MiniView) {
  const bytes = new TextEncoder().encode(JSON.stringify([table.id, view.name]));
  return Array.from(sha256(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}
export function miniMarker(table: MiniTable, view?: MiniView) {
  return '{{数据库:' + table.id + (view ? '/视图:' + viewKey(table, view) : '') + '}}';
}
export function liveMarkers(content: string) {
  const markers = new Map<
    string,
    { key: string; kind: '数据库' | '项目'; id: string; view?: string }
  >();
  let fence = '';
  for (const line of content.split(/\r?\n/)) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close?.startsWith(fence)) fence = '';
      continue;
    }
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] || '';
    if (fence) continue;
    const token =
      /^ {0,3}\{\{(数据库|项目):([a-f0-9-]{36})(?:\/视图:([a-f0-9]{64}))?\}\}[ \t]*$/.exec(line);
    if (!token || (token[1] === '项目' && token[3])) continue;
    const key = line.trim();
    markers.set(key, {
      key,
      kind: token[1] === '数据库' ? '数据库' : '项目',
      id: token[2],
      view: token[3],
    });
  }
  return Array.from(markers.values());
}

export function savedViewRows(
  table: MiniTable,
  token: string | undefined,
  links: Map<string, string>,
  files: Set<string>,
) {
  const views = token ? table.views.filter((v) => viewKey(table, v) === token) : [defaultView()];
  if (views.length !== 1) return;
  const view = views[0];
  const field = table.fields.find((f) => f.id === view.group);
  if ((view.group && !field) || (view.sort && !table.fields.some((f) => f.id === view.sort)))
    return;
  const group =
    view.mode === '日历'
      ? field?.kind === '日期'
        ? field
        : table.fields.find((f) => f.kind === '日期')
      : field || (view.mode === '看板' ? table.fields.find((f) => f.kind === '枚举') : undefined);
  if (view.mode === '日历' && !group) return;
  const show = (row: MiniRow, f: MiniField) => displayCell(table, row, f, links, files);
  const rows = orderedRows(table, view, show);
  const groups = new Map<string, { key: string; label: string; rows: MiniRow[] }>();
  for (const row of rows) {
    const key = group ? evaluate(table, row, group) : '';
    if (!groups.has(key)) {
      const label = group
        ? show(row, group) || (view.mode === '日历' ? '未设置日期' : '未分组')
        : '';
      groups.set(key, { key, label, rows: [] });
    }
    groups.get(key)!.rows.push(row);
  }
  const sorted = Array.from(groups.values());
  if (view.mode === '日历') sorted.sort((a, b) => +!a.key - +!b.key || a.key.localeCompare(b.key));
  if (view.mode === '看板' && group?.kind === '枚举') {
    const order = new Map(enumValues(group).map((v, i) => [v, i]));
    sorted.sort((a, b) => (order.get(a.key) ?? Infinity) - (order.get(b.key) ?? Infinity));
  }
  return { view, total: rows.length, groups: sorted, show };
}
export const livePageSize = 50;
export function viewPage(saved: NonNullable<ReturnType<typeof savedViewRows>>, page: number) {
  const records = [];
  let skip = Math.max(0, page) * livePageSize,
    remain = livePageSize;
  for (const group of saved.groups) {
    if (skip >= group.rows.length) {
      skip -= group.rows.length;
      continue;
    }
    const rows = group.rows.slice(skip, skip + remain);
    records.push({ ...group, rows });
    skip = 0;
    remain -= rows.length;
    if (!remain) break;
  }
  return records;
}
export function currentMonth(date = new Date()) {
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0');
}
export function changeMonth(month: string, by: number) {
  if (!validDate(month + '-01')) return currentMonth();
  const start = new Date(month + '-01T00:00:00Z');
  start.setUTCMonth(start.getUTCMonth() + by);
  return start.getUTCFullYear() > 0 && start.getUTCFullYear() <= 9999
    ? start.toISOString().slice(0, 7)
    : month;
}
export function monthGrid(month: string) {
  if (!validDate(month + '-01')) return [];
  const start = new Date(month + '-01T00:00:00Z');
  start.setUTCDate(1 - ((start.getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, () => {
    const day = start.toISOString().slice(0, 10);
    start.setUTCDate(start.getUTCDate() + 1);
    return day;
  });
}
export function importRows(table: MiniTable, matrix: string[][]) {
  if (matrix.length < 2) throw Error('至少需要表头与一行数据');
  const [names, ...rows] = matrix;
  const headers = names.map((v) => v.trim());
  if (!headers.length || headers.some((h) => !h) || new Set(headers).size !== headers.length)
    throw Error('请检查空白或重复的表头');
  const unknown = headers.filter((name) => !table.fields.some((f) => f.name === name));
  if (unknown.length) throw Error('未匹配列名 · ' + unknown.slice(0, 5).join('、'));
  if (rows.length + table.rows.length > 10000) throw Error('单表最多 10000 条记录');
  const index = new Map(headers.map((name, i) => [name, i]));
  const errors: string[] = [];
  const result = rows.map((values, i) => {
    if (values.length > headers.length) throw Error('第 ' + (i + 2) + ' 行列数过多');
    const cells: Record<string, string> = {};
    for (const field of table.fields) {
      if (field.kind === '公式') continue;
      const column = index.get(field.name);
      const value = column === undefined ? field.initial : (values[column] ?? field.initial);
      const problem = validateCell(field, value);
      if (problem) {
        errors.push('第 ' + (i + 2) + ' 行 · ' + field.name + '（' + field.kind + '）' + problem);
        if (errors.length >= 8) throw Error(errors.join('\n') + '\n只列出前 8 处问题。');
      }
      cells[field.id] = value;
    }
    return { id: uuid(), cells };
  });
  if (errors.length) throw Error(errors.join('\n'));
  return result;
}
export function matrixFor(table: MiniTable) {
  return [
    table.fields.map((f) => f.name),
    ...table.rows.map((r) => table.fields.map((f) => evaluate(table, r, f))),
  ];
}

const transfer = z.strictObject({
  format: z.literal('DooKnow.MiniData'),
  version: z.literal(1),
  databases: studioSchema.shape.databases.min(1),
});
export function miniTransferJson(databases: Studio['databases']) {
  // This package intentionally excludes other studio data, app grants and file contents.
  return JSON.stringify({ format: 'DooKnow.MiniData', version: 1, databases });
}
export function miniReferences(
  tables: MiniTable[],
  links: Map<string, string>,
  files: Set<string>,
) {
  let external = 0,
    missing = 0;
  const examples: string[] = [];
  for (const table of tables) {
    for (const field of table.fields.filter((f) => f.kind === '附件' || f.kind === '关联')) {
      function check(value: string, label: string) {
        if (!value) return;
        if (field.kind === '附件' || !value.startsWith('row:')) external++;
        if (field.kind === '附件' ? files.has(value) : links.has(value)) return;
        missing++;
        if (examples.length < 5)
          examples.push(table.name + ' · ' + label + ' · ' + field.name + ' · ' + value);
      }
      check(field.initial, '默认值');
      table.rows.forEach((row, i) => check(row.cells[field.id], '第 ' + (i + 1) + ' 行'));
    }
  }
  return { external, missing, examples };
}
export function prepareMiniTransfer(
  input: unknown,
  existing: Studio['databases'],
  links: { id: string; title: string }[] = [],
  files = new Set<string>(),
) {
  const result = transfer.safeParse(input);
  if (!result.success)
    throw Error('请使用 DooKnow 导出的关联数据库 JSON 文件。请核对文件版本、库表结构和字段类型。');
  const { databases } = result.data;
  if (existing.length + databases.length > 100) throw Error('导入后会超过 100 个数据库');
  const issue = miniDataIssue(databases);
  if (issue) throw Error(issue);
  const names = new Set(existing.map((db) => db.name));
  const occupiedRows = new Set(
    existing.flatMap((db) => db.tables.flatMap((t) => t.rows.map((r) => r.id))),
  );
  const rowIds = new Map<string, string>();
  for (const db of databases)
    for (const t of db.tables) for (const row of t.rows) rowIds.set(row.id, uuid());

  // Allocate all row identities before copying any cell, including forward,
  // cyclic and cross-database references. Never bind a dangling ID by accident.
  function valueFor(field: MiniField, value: string) {
    if (field.kind !== '关联' || !value.startsWith('row:')) return value;
    const old = value.slice(4),
      next = rowIds.get(old);
    if (next) return 'row:' + next;
    if (occupiedRows.has(old))
      throw Error(
        '导入文件缺少被引用的记录，原标识与当前库冲突。请在来源工作台重新导出全部数据库。',
      );
    return value;
  }
  for (const db of databases) {
    const original = db.name;
    for (let n = 1; names.has(db.name); n++) {
      const suffix = '（导入 ' + n + '）';
      db.name = original.slice(0, 120 - suffix.length).replace(/[\ud800-\udbff]$/, '') + suffix;
    }
    names.add(db.name);
    db.id = uuid();
    for (const table of db.tables) {
      table.id = uuid();
      const ids = new Map(table.fields.map((f) => [f.id, uuid()]));
      for (const row of table.rows) {
        row.id = rowIds.get(row.id)!;
        const cells: MiniRow['cells'] = {};
        for (const field of table.fields) {
          if (Object.hasOwn(row.cells, field.id))
            cells[ids.get(field.id)!] = valueFor(field, row.cells[field.id]);
        }
        row.cells = cells;
      }
      for (const field of table.fields) {
        field.initial = valueFor(field, field.initial);
        field.id = ids.get(field.id)!;
      }
      for (const v of table.views) {
        if (v.group) v.group = ids.get(v.group)!;
        if (v.sort) v.sort = ids.get(v.sort)!;
      }
    }
  }
  const tables = databases.flatMap((db) => db.tables);
  const references = miniReferences(tables, miniLinks(databases, links), files);
  return { databases, tables: tables.length, records: rowIds.size, references };
}
export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}
// Keep leading formula operators inert for spreadsheet programs, including when
// the input started with whitespace. The inverse is opt-in for external CSVs.
function needsGuard(value: string) {
  return (
    value.startsWith("'") ||
    /^[\t\r\n]/.test(value) ||
    (/^\s*[=+@-]/.test(value) && !finiteDecimal(value))
  );
}
export function guardCsv(value: string) {
  return needsGuard(value) ? "'" + value : value;
}
export function restoreCsv(value: string) {
  return value.startsWith("'") && needsGuard(value.slice(1)) ? value.slice(1) : value;
}
export async function exportData(table: MiniTable, format: string) {
  const matrix = matrixFor(table);
  if (format === 'xlsx') {
    const { default: write } = await import('write-excel-file/browser');
    return write(matrix).toFile(table.name + '.xlsx');
  }
  if (format === 'json')
    return download(
      new Blob([JSON.stringify(matrix, null, 2)], { type: 'application/json' }),
      table.name + '.json',
    );
  const { default: csv } = await import('papaparse');
  download(
    new Blob(
      [
        '\ufeff',
        csv.unparse(
          matrix.map((row) => row.map(guardCsv)),
          { quotes: true },
        ),
      ],
      { type: 'text/csv;charset=utf-8' },
    ),
    table.name + '.csv',
  );
}
export function jsonMatrix(value: unknown): string[][] {
  if (!Array.isArray(value) || !value.length || value.length > 10001)
    throw Error('JSON 需要非空二维数组或记录数组');
  function str(v: unknown) {
    if (v === null) return '';
    if (['string', 'number', 'boolean'].includes(typeof v)) return String(v);
    throw Error('请将 JSON 的嵌套对象和数组转换成单元格文字');
  }
  if (value.every(Array.isArray)) return value.map((r) => r.map(str));
  if (!value.every((r) => !!r && typeof r === 'object' && !Array.isArray(r)))
    throw Error('JSON 各行格式不一致');
  const records = value as Record<string, unknown>[];
  const fields = Array.from(new Set(records.flatMap((o) => Object.keys(o))));
  if (fields.length > 100) throw Error('单表最多 100 个字段');
  return [
    fields,
    ...records.map((r) => fields.map((key) => (Object.hasOwn(r, key) ? str(r[key]) : ''))),
  ];
}
async function checkWorkbook(bytes: Uint8Array) {
  const { unzipSync, strFromU8 } = await import('fflate');
  let size = 0,
    entries = 0;
  const sheets = unzipSync(bytes, {
    filter(file) {
      size += file.originalSize;
      if (++entries > 1000 || !Number.isSafeInteger(size) || size > 24000000)
        throw Error('Excel 文件解压后过大');
      return /^xl\/worksheets\/[^/]+\.xml$/i.test(file.name);
    },
  });
  // Large gaps in row numbers can otherwise allocate millions of empty rows.
  for (const data of Object.values(sheets)) {
    const xml = strFromU8(data);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('不支持含外部声明的 Excel 文件');
    for (const match of xml.matchAll(/<(?:\w+:)?(?:row|c)\b[^>]*?\br\s*=\s*["']([^"']+)["']/gi)) {
      const address = /^([A-Z]*)([0-9]+)$/i.exec(match[1]);
      if (
        !address ||
        Number(address[2]) > 10001 ||
        address[1].length > 2 ||
        (address[1].length === 2 && address[1].toUpperCase() > 'CV')
      )
        throw Error('Excel 范围超过 100 列或 10001 行，请移除多余的空白行列');
    }
  }
}
export async function readMatrix(file: File, undoGuards = false): Promise<string[][]> {
  if (file.size > 2000000) throw Error('请选择 2 MB 以内的文件');
  if (/\.xlsx$/i.test(file.name)) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await checkWorkbook(bytes);
    const { readSheet } = await import('read-excel-file/browser');
    const data = await readSheet(bytes, 1, { trim: false, worker: false });
    return data.map((r) =>
      r.map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? ''))),
    );
  }
  const raw = (await file.text()).replace(/^\ufeff/, '');
  if (/\.json$/i.test(file.name)) return jsonMatrix(JSON.parse(raw));
  if (!/\.csv$/i.test(file.name)) throw Error('仅支持 CSV、XLSX 和 JSON');
  const { default: csv } = await import('papaparse');
  const result = csv.parse<string[]>(raw, {
    skipEmptyLines: false,
    delimiter: ',',
    preview: 10003,
  });
  if (result.errors.length) throw Error('CSV 格式有误，请核对引号和分隔符');
  const last = result.data.at(-1);
  if (/[\r\n]$/.test(raw) && last?.length === 1 && !last[0]) result.data.pop();
  if (result.meta.truncated || result.data.length > 10001) throw Error('单表最多 10000 条记录');
  return undoGuards ? result.data.map((row) => row.map(restoreCsv)) : result.data;
}
