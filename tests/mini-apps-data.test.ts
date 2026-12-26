import { describe, expect, it } from 'vitest';
import { miniDataIssue, miniTableIssue, validateCell } from '../shared/mini-fields';
import {
  changeField,
  changeMonth,
  defaultView,
  evaluate,
  guardCsv,
  importRows,
  jsonMatrix,
  liveMarkers,
  matrixFor,
  miniLinks,
  miniMarker,
  miniTransferJson,
  monthGrid,
  newField,
  newTable,
  orderedRows,
  prepareMiniTransfer,
  readMatrix,
  restoreCsv,
  savedViewRows,
  summary,
  uuid,
  viewPage,
} from '../apps/web/studio/mini';
import type { MiniField } from '../shared/studio';
import { zipSync, strToU8 } from 'fflate';

describe('Mini data models', () => {
  it.each([
    ['数字', '0x22', '-.32'],
    ['数字', '1e350', '1.25e4'],
    ['进度', '101', '98.1'],
    ['评分', '2.5', '4'],
    ['日期', '2025-02-29', '2024-02-29'],
    ['网址', 'https://user:pass@example.invalid/', 'https://example.invalid/'],
    ['附件', '../test.png', '项目/附件/示例.png'],
    ['关联', 'data:text', 'row:' + uuid()],
    ['枚举', '已结束', '计划'],
  ] as const)('validates %s, including optional and required cells', (kind, bad, ok) => {
    const f = newField('示例', kind, '计划,进行中');
    expect(validateCell(f, bad)).toBeTruthy();
    expect(validateCell(f, ok)).toBe('');
    expect(validateCell(f, '')).toBe('');
    expect(validateCell({ ...f, required: true }, '   ')).toBeTruthy();
  });
  it('rejects duplicate identifiers, unknown columns, stale views and forged formula cells', () => {
    const t = newTable('库存', [
      newField('数量', '数字'),
      newField('单价', '数字'),
      newField('金额', '公式', '乘(数量,单价)'),
    ]);
    t.rows = importRows(t, [
      ['数量', '单价'],
      ['3', '2.5'],
    ]);
    const database = { id: uuid(), name: '仓库', tables: [t] };
    expect(miniDataIssue([database])).toBe('');
    expect(miniDataIssue([database, { ...database, id: uuid() }])).toContain('表标识');
    expect(miniTableIssue({ ...t, fields: [...t.fields, t.fields[0]] })).toContain('标识');
    expect(miniTableIssue({ ...t, rows: [...t.rows, ...t.rows] })).toContain('记录标识');
    expect(miniTableIssue({ ...t, views: [{ ...defaultView(), sort: uuid() }] })).toContain('视图');
    expect(miniTableIssue({ ...t, rows: [{ id: uuid(), cells: { [uuid()]: 'x' } }] })).toContain(
      '移除',
    );
    t.rows[0].cells[t.fields[2].id] = '10000';
    expect(miniTableIssue(t)).toContain('公式');
    expect(evaluate(t, t.rows[0], t.fields[2])).toBe('7.5');
  });
  it('retains row identity and formula references across schema edits, with atomic rejection', () => {
    const [count, price, amount] = [
      newField('数量', '数字'),
      newField('单价', '数字'),
      newField('金额', '公式', '乘(数量,单价)'),
    ];
    const t = newTable('库存', [count, price, amount]);
    t.rows = importRows(t, [
      ['数量', '单价'],
      ['4', '1.4'],
    ]);
    const next = changeField(t, { ...count, name: '件数' });
    expect(next.fields[2].options).toBe('乘(件数,单价)');
    expect(evaluate(next, next.rows[0], next.fields[2])).toBe('5.6');
    expect(next.rows[0].id).toEqual(t.rows[0].id);
    expect(t.fields[2].options).toBe('乘(数量,单价)');
    expect(() => changeField(t, price, true)).toThrow('公式');
    expect(() => changeField(t, { ...price, kind: '评分' })).toThrow('请填写');
    expect(() => changeField(t, { ...amount, options: '加(金额,数量)' })).toThrow('公式');
    expect(() => changeField(t, { ...amount, options: 'alert(1)' })).toThrow('公式');
    const added = changeField(t, { ...newField('类别'), initial: '国内', required: true });
    expect(added.rows[0].cells[added.fields[3].id]).toBe('国内');
    added.views = [{ ...defaultView(), group: added.fields[3].id, sort: added.fields[3].id }];
    const removed = changeField(added, added.fields[3], true);
    expect(removed.rows[0].cells[added.fields[3].id]).toBeUndefined();
    expect(removed.views[0]).toMatchObject({ group: '', sort: '' });
  });
  it('supports dates, fallback, concatenation and summary without coercing blank cells to zero', () => {
    const start = newField('开始', '日期'),
      end = newField('结束', '日期'),
      days = newField('天数', '公式', '间隔天数（开始，结束）');
    const t = newTable('日志', [start, end, days]);
    const [row] = importRows(t, [
      ['开始', '结束'],
      ['2024-02-28', '2024-03-01'],
    ]);
    expect(evaluate(t, row, days)).toBe('2');
    expect(evaluate(t, row, { ...days, options: '拼接(开始,结束)' })).toBe('2024-02-282024-03-01');
    row.cells[start.id] = '';
    expect(evaluate(t, row, { ...days, options: '如果为空(开始,结束)' })).toBe('2024-03-01');
    expect(summary(['', '', '0.1', '0.2', '0', '字', '   '])).toBe(
      '计数 3 · 合计 0.3 · 平均 0.1 · 最小 0 · 最大 0.2',
    );
  });
  it('orders signed decimals numerically and combines words from multiple columns', () => {
    const t = newTable('进度', [newField('用途'), newField('成本', '数字')]);
    t.rows = importRows(t, [
      ['用途', '成本'],
      ['A', '2.5'],
      ['A', '-3'],
      ['B', ''],
      ['A', '2.12'],
    ]);
    const show = (r: (typeof t.rows)[number], f: MiniField) => evaluate(t, r, f);
    const view = { ...defaultView(), sort: t.fields[1].id };
    expect(orderedRows(t, view, show).map((r) => r.cells[view.sort])).toEqual([
      '-3',
      '2.12',
      '2.5',
      '',
    ]);
    expect(
      orderedRows(t, { ...view, filter: 'a 2.', desc: true }, show).map((r) => r.cells[view.sort]),
    ).toEqual(['2.5', '2.12']);
    expect(t.rows[0].cells[view.sort]).toBe('2.5');
  });
  it('lays out six complete weeks beginning on Monday, including leap days and year transitions', () => {
    const dates = monthGrid('2024-02');
    expect(dates).toHaveLength(42);
    expect(dates[0]).toBe('2024-01-29');
    expect(dates).toContain('2024-02-29');
    expect(changeMonth('2026-12', 1)).toBe('2027-01');
    expect(changeMonth('2026-01', -1)).toBe('2025-12');
  });
});

describe('Mini data exchange', () => {
  it('rejects ambiguous headers and invalid rows without partial writes', () => {
    const t = newTable('项目', [
      newField('名称'),
      newField('截止', '日期'),
      { ...newField('状态'), initial: '新建', required: true },
    ]);
    expect(() =>
      importRows(t, [
        ['名称', ' 名称 '],
        ['a', 'b'],
      ]),
    ).toThrow('重复');
    expect(() =>
      importRows(t, [
        ['名称', '未知'],
        ['a', 'b'],
      ]),
    ).toThrow('未知');
    expect(() =>
      importRows(t, [
        ['名称', '截止'],
        ['a', '2026-05-01'],
        ['b', '2026-02-29'],
      ]),
    ).toThrow('第 3 行 · 截止（日期）');
    expect(t.rows).toHaveLength(0);
    const [newRow] = importRows(t, [['名称'], ['新事项']]);
    expect(newRow.cells[t.fields[2].id]).toBe('新建');
  });
  it('round-trips string matrices and JSON objects with numeric and null cells', async () => {
    const t = newTable('预算', [newField('类别'), newField('支出', '数字')]);
    t.rows = importRows(
      t,
      jsonMatrix([
        { 类别: '零食', 支出: 5.5 },
        { 类别: '待定', 支出: null },
      ]),
    );
    const matrix = matrixFor(t);
    expect(matrix).toEqual([
      ['类别', '支出'],
      ['零食', '5.5'],
      ['待定', ''],
    ]);
    expect(await readMatrix(new File([JSON.stringify(matrix)], 'export.json'))).toEqual(matrix);
    expect(() => jsonMatrix([{ 类别: { label: 'a' } }])).toThrow('嵌套');
  });
  it('protects formulas in CSV but preserves decimal cells and explicit literal quotes', async () => {
    const values = [
      '=1+2',
      '+cmd',
      '@function()',
      '  =formula',
      '\t=2',
      '-3.5',
      "'literal",
      "'=literal",
    ];
    const csv = await import('papaparse');
    const text = csv.default.unparse([['内容'], ...values.map((s) => [guardCsv(s)])], {
      quotes: true,
    });
    const result = await readMatrix(new File([text], 'test.csv'), true);
    expect(result.slice(1).map((r) => r[0])).toEqual(values);
    expect(guardCsv('=1+1')).toBe("'=1+1");
    expect(guardCsv('-10.25')).toBe('-10.25');
    expect(restoreCsv('hello')).toBe('hello');
  });
  it('rejects oversized spreadsheets before sparse cells can allocate millions of objects', async () => {
    const zip = zipSync({
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1048575"/></sheetData></worksheet>',
      ),
    });
    await expect(readMatrix(new File([new Uint8Array(zip)], 'huge.xlsx'))).rejects.toThrow('范围');
  });
  it('preserves an explicitly empty CSV row and accepts the final delimiter after 10000 records', async () => {
    expect(await readMatrix(new File(['"名称"\r\n""\r\n"示例"\r\n'], 'empty.csv'))).toEqual([
      ['名称'],
      [''],
      ['示例'],
    ]);
    const atLimit =
      '序号\n' + Array.from({ length: 10000 }, (_, i) => String(i + 1)).join('\n') + '\n';
    expect(await readMatrix(new File([atLimit], 'limit.csv'))).toHaveLength(10001);
    await expect(readMatrix(new File([atLimit + '10001\n'], 'over.csv'))).rejects.toThrow('10000');
  });
  it('reads an Excel sheet made from Unicode strings and formulas exported as plain text', async () => {
    const { default: write } = await import('write-excel-file/node');
    const bytes = await write([
      ['名称', '金额'],
      ['中文，逗号', '-1.2'],
      ['=1+2', '0'],
    ]).toArrayBuffer();
    expect(await readMatrix(new File([bytes], 'report.xlsx'))).toEqual([
      ['名称', '金额'],
      ['中文，逗号', '-1.2'],
      ['=1+2', '0'],
    ]);
  });
});

describe('linked Mini data packages', () => {
  function linked() {
    const amount = newField('金额', '数字'),
      link = newField('供应商', '关联');
    const orders = newTable('订单', [amount, link, newField('翻倍', '公式', '加(金额,金额)')]);
    const supplier = newTable('供应商', [newField('名称'), newField('订单', '关联')]);
    orders.rows = importRows(orders, [['金额'], ['4']]);
    supplier.rows = importRows(supplier, [
      ['名称', '订单'],
      ['商家', 'row:' + orders.rows[0].id],
    ]);
    link.initial = orders.rows[0].cells[link.id] = 'row:' + supplier.rows[0].id;
    orders.views.push({
      ...defaultView(),
      name: '按供应商',
      sort: amount.id,
      group: link.id,
      desc: true,
    });
    return [
      { id: uuid(), name: '订单库', tables: [orders] },
      { id: uuid(), name: '商家库', tables: [supplier] },
    ];
  }
  it('rebuilds cross-database cycles, relation defaults, field keys, formulas and saved views in an independent copy', () => {
    const originals = linked();
    const json = miniTransferJson(originals);
    const source = JSON.parse(json);
    const result = prepareMiniTransfer(source, originals);
    expect(JSON.stringify(source)).toEqual(json);
    expect(result).toMatchObject({
      tables: 2,
      records: 2,
      references: { missing: 0, external: 0 },
    });
    const [orders, supplier] = result.databases.map((db) => db.tables[0]);
    expect(result.databases[0].name).not.toEqual(originals[0].name);
    expect(orders.rows[0].id).not.toEqual(originals[0].tables[0].rows[0].id);
    expect(orders.rows[0].cells[orders.fields[1].id]).toEqual('row:' + supplier.rows[0].id);
    expect(orders.fields[1].initial).toBe('row:' + supplier.rows[0].id);
    expect(supplier.rows[0].cells[supplier.fields[1].id]).toEqual('row:' + orders.rows[0].id);
    expect(orders.views[0]).toMatchObject({
      group: orders.fields[1].id,
      sort: orders.fields[0].id,
      desc: true,
    });
    expect(evaluate(orders, orders.rows[0], orders.fields[2])).toBe('8');
    expect(miniDataIssue([...originals, ...result.databases])).toBe('');
  });
  it('flags unresolved references before committing and refuses ambiguous or invalid packages', () => {
    const data = linked(),
      partial = JSON.parse(miniTransferJson([data[0]]));
    expect(prepareMiniTransfer(partial, []).references.missing).toBe(2);
    expect(() => prepareMiniTransfer(partial, data)).toThrow('冲突');
    expect(() => prepareMiniTransfer({ ...partial, secret: 'not-applicable' }, [])).toThrow(
      '文件版本',
    );
    expect(() => prepareMiniTransfer({ ...partial, version: 2 }, [])).toThrow('文件版本');
    const db = data[0],
      t = db.tables[0];
    t.fields[1].initial = 'note:catalog';
    t.rows[0].cells[t.fields[1].id] = 'task:123';
    const external = prepareMiniTransfer(
      JSON.parse(miniTransferJson([db])),
      [],
      [{ id: 'note:catalog', title: '通知' }],
    );
    expect(external.references).toMatchObject({ external: 2, missing: 1 });
    t.rows.push(t.rows[0]);
    expect(() => prepareMiniTransfer(JSON.parse(miniTransferJson(data)), [])).toThrow(
      '记录标识重复',
    );
  });
});

describe('private dynamic views', () => {
  it('supports legacy and named view markers without disclosing their names or accepting code examples', () => {
    const table = newTable('例子');
    const view = { ...defaultView(), name: '某个私人筛选', filter: '不写入分享标记' };
    table.views.push(view);
    const marker = miniMarker(table, view),
      legacy = miniMarker(table);
    expect(marker).not.toContain(view.name);
    expect(marker).not.toContain(view.filter);
    const project = '{{项目:' + table.id + '}}';
    expect(
      liveMarkers(['~~~md', legacy, marker, '~~~', '    ' + legacy, '句中' + marker].join('\n')),
    ).toEqual([]);
    const marks = liveMarkers([marker, legacy, marker, project].join('\n'));
    expect(marks.map((m) => m.key)).toEqual([marker, legacy, project]);
    table.views = [];
    expect(savedViewRows(table, marks[0].view, new Map(), new Set())).toBeUndefined();
    expect(savedViewRows(table, marks[1].view, new Map(), new Set())?.total).toBe(0);
  });
  it('filters by linked record labels, orders numeric cells, and pages grouped values without leaking unfiltered rows', () => {
    const table = newTable('项目', [
      newField('状态', '枚举', '在办,完成'),
      newField('金额', '数字'),
      newField('负责人', '关联'),
    ]);
    const view = {
      ...defaultView(),
      name: '我的项目',
      mode: '看板' as const,
      filter: '示例 负责人',
      sort: table.fields[1].id,
      desc: true,
    };
    table.views.push(view);
    table.rows = importRows(table, [
      ['状态', '金额', '负责人'],
      ['完成', '999', 'note:private'],
      ...Array.from({ length: 54 }, (_, i) => [i < 2 ? '完成' : '在办', String(i), 'note:public']),
    ]);
    const links = miniLinks(
      [],
      [
        { id: 'note:public', title: '负责人/示例.md' },
        { id: 'note:private', title: '无关笔记' },
      ],
    );
    const token = liveMarkers(miniMarker(table, view))[0].view;
    const saved = savedViewRows(table, token, links, new Set())!;
    expect(saved.total).toBe(54);
    expect(viewPage(saved, 0)[0].rows).toHaveLength(50);
    const allRows = [0, 1].flatMap((page) => viewPage(saved, page).flatMap((g) => g.rows));
    expect(allRows.map((r) => Number(r.cells[view.sort]))).toEqual(
      Array.from({ length: 54 }, (_, i) => 53 - i),
    );
    expect(viewPage(saved, 1).map((g) => g.label)).toEqual(['在办', '完成']);
    view.filter = '无关';
    expect(savedViewRows(table, token, links, new Set())?.total).toBe(1);
  });
  it('groups dated and undated calendar items consistently', () => {
    const t = newTable('日程', [newField('日期', '日期')]);
    t.rows = importRows(t, [['日期'], [''], ['2026-01-02'], ['2026-01-01']]);
    t.views = [{ ...defaultView(), mode: '日历' }];
    const saved = savedViewRows(
      t,
      liveMarkers(miniMarker(t, t.views[0]))[0].view,
      new Map(),
      new Set(),
    );
    expect(saved?.groups.map((g) => g.label)).toEqual(['2026-01-01', '2026-01-02', '未设置日期']);
  });
});
