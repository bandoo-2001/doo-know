import type { MiniField, MiniTable, Studio } from './studio.js';

export const numericKinds = new Set<MiniField['kind']>(['数字', '评分', '进度']);
export const formulaNames = ['加', '减', '乘', '除', '间隔天数', '拼接', '如果为空'] as const;
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export function finiteDecimal(value: string) {
  return numeric.test(value.trim()) && Number.isFinite(Number(value));
}
export function enumValues(field: MiniField) {
  return field.options
    .split(/[,，]/)
    .map((x) => x.trim())
    .filter(Boolean);
}
export function validDate(value: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}
export function validateCell(field: MiniField, value: string) {
  if (typeof value !== 'string') return '需要文字形式的字段值';
  if (value.length > 16384) return '内容过长';
  if (!value.trim()) return field.required ? '必填' : '';
  switch (field.kind) {
    case '数字':
      return finiteDecimal(value) ? '' : '需要十进制数字';
    case '评分':
      return /^[1-5]$/.test(value) ? '' : '请填写 1 到 5 的整数';
    case '进度':
      return finiteDecimal(value) && Number(value) >= 0 && Number(value) <= 100
        ? ''
        : '范围为 0 至 100';
    case '日期':
      return validDate(value) ? '' : '日期格式应为 YYYY-MM-DD';
    case '网址': {
      try {
        const url = new URL(value);
        return /^https?:\/\//i.test(value) &&
          !url.username &&
          !url.password &&
          !/[\r\n\t]/.test(value)
          ? ''
          : '仅允许不含账号密码的 HTTP 或 HTTPS 网页地址';
      } catch {
        return '网址格式有误';
      }
    }
    case '枚举':
      return enumValues(field).includes(value) ? '' : '选项不存在';
    case '关联':
      return /^(?:note|file|task|row):[a-zA-Z0-9_-]{1,256}$/.test(value)
        ? ''
        : '需要有效的关联标识';
    case '附件':
      return value.length <= 2048 &&
        !value.split('/').some((s) => !s || s === '.' || s === '..' || /[\\\u0000-\u001f]/.test(s))
        ? ''
        : '请选择知识库内的附件';
    case '公式':
      return '公式值由系统计算';
    default:
      return '';
  }
}

// A deliberately small grammar makes changes to field names reversible. Expressions
// refer only to ordinary fields, so even indirect cycles cannot be introduced.
export function formulaCall(expression: string) {
  const match = /^([^()（）,，]+)[(（]([^()（）,，]+)[,，]([^()（）,，]+)[)）]$/.exec(
    expression.trim(),
  );
  if (!match) return;
  const op = formulaNames.find((n) => n === match[1].trim());
  const left = match[2].trim(),
    right = match[3].trim();
  if (op && left && right) return { op, left, right };
}
export function formulaIssue(fields: MiniField[], field: MiniField) {
  const expr = formulaCall(field.options);
  if (!expr) return '请按函数名和两个字段名填写公式';
  const operands = [expr.left, expr.right].map((name) => fields.find((f) => f.name === name));
  if (operands.some((f) => !f || f.kind === '公式'))
    return '公式需引用两个已有普通字段，不能引用自身或其他公式';
  return '';
}
export function validateField(fields: MiniField[], f: MiniField) {
  if (!f.name.trim() || f.name.length > 120 || /[\r\n\t]/.test(f.name))
    return '字段名需为 1 至 120 字符的单行文字';
  if (
    f.name !== f.name.trim() ||
    fields.some((other) => other.id !== f.id && other.name === f.name)
  )
    return '字段名称重复或首尾存在空格';
  if (f.options.length > 512) return '选项或公式总长不能超过 512 字符';
  if (f.kind === '公式') {
    if (f.initial || f.required) return '公式字段不能设为必填或设置默认值';
    return formulaIssue(fields, f);
  }
  if (f.kind === '枚举') {
    const list = enumValues(f);
    if (
      !list.length ||
      list.length > 100 ||
      new Set(list).size !== list.length ||
      list.some((v) => /[\r\n\t]/.test(v))
    )
      return '请选择 1 至 100 个不重复的单行选项';
  }
  if (f.initial) {
    const issue = validateCell(f, f.initial);
    if (issue) return '默认值 · ' + issue;
  }
  return '';
}
export function miniTableIssue(t: MiniTable, knownRows = new Set<string>()) {
  if (t.fields.length < 1 || t.fields.length > 100) return '每张表需要 1 至 100 个字段';
  if (t.rows.length > 10000) return '单表最多 10000 条记录';
  const ids = new Set(t.fields.map((f) => f.id));
  if (ids.size !== t.fields.length) return '字段标识重复';
  for (const f of t.fields) {
    const issue = validateField(t.fields, f);
    if (issue) return f.name + ' · ' + issue;
  }
  if (t.views.length > 60 || new Set(t.views.map((v) => v.name)).size !== t.views.length)
    return '视图过多或重名';
  if (t.views.some((v) => (v.group && !ids.has(v.group)) || (v.sort && !ids.has(v.sort))))
    return '视图所用字段已被删除';
  for (const [index, row] of t.rows.entries()) {
    if (knownRows.has(row.id)) return '记录标识重复';
    knownRows.add(row.id);
    if (Object.keys(row.cells).some((id) => !ids.has(id)))
      return '第 ' + (index + 1) + ' 条记录含已移除的字段';
    for (const f of t.fields) {
      const issue = validateCell(f, row.cells[f.id] ?? '');
      if (issue) return '第 ' + (index + 1) + ' 条 · ' + f.name + ' · ' + issue;
    }
  }
  return '';
}
export function miniDataIssue(databases: Studio['databases']): string {
  const dbs = new Set<string>(),
    tables = new Set<string>(),
    rows = new Set<string>();
  for (const db of databases) {
    if (dbs.has(db.id)) return '数据库标识重复';
    dbs.add(db.id);
    for (const t of db.tables) {
      if (tables.has(t.id)) return '表标识重复';
      tables.add(t.id);
      const issue = miniTableIssue(t, rows);
      if (issue) return db.name + ' / ' + t.name + ' · ' + issue;
    }
  }
  return '';
}
