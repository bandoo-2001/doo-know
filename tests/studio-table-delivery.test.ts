import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import { emptyStudio, type MiniRow, type StudioSnapshot } from '../shared/studio';
import { studioChanges } from '../shared/studio-changes';
import { fillDeferred } from '../shared/studio-lazy';
import { studioUsage } from '../shared/studio-integrity';
import { countRowReferences, fillRows, matchingGroups } from '../shared/mini-batch';
import { newField, newTable } from '../apps/web/studio/mini';
import { presets, sampleTool } from '../apps/web/studio/tools/presets';
import { reconcileRecord } from '../apps/web/studio/tools/record-merge';
import type { ToolData } from '../shared/personal-tools';

let fixture: Fixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});
async function setup() {
  const app = (fixture = await createFixture()).app;
  const auth = await loginFixtureOwner(fixture);
  const get = (url = '/api/studio', projection?: string) =>
    app.inject({
      method: 'GET',
      url,
      headers: projection ? { ...auth, 'x-dooknow-studio-tables': projection } : auth,
    });
  const send = (url: string, payload: object) =>
    app.inject({ method: url === '/api/studio' ? 'PUT' : 'POST', headers: auth, url, payload });
  return { get, send };
}

it('hydrates a projected table without leaking other rows or clearing them during an incremental write', async () => {
  const { get, send } = await setup();
  const { scope } = (await get()).json<StudioSnapshot>();
  const data = emptyStudio();
  const name = newField('名称'),
    secret = newField('备注'),
    ref = newField('来源', '关联');
  const a = newTable('清单', [ref]),
    b = newTable('文档', [name, secret]);
  const db = { id: randomUUID(), name: '资料', tables: [a, b] };
  data.databases.push(db);
  b.rows = Array.from({ length: 1000 }, (_, i) => ({
    id: randomUUID(),
    cells: { [name.id]: '文件' + i, [secret.id]: '仅第二张表' + 'x'.repeat(2200) },
  }));
  a.rows.push({ id: randomUUID(), cells: { [ref.id]: 'row:' + b.rows[0].id } });
  expect(studioUsage(data).total).toBeGreaterThan(2 * 1024 * 1024);
  expect((await send('/api/studio', { scope, version: 0, data })).statusCode).toBe(200);
  expect((await get('/api/studio/revision')).json()).toEqual({ scope, version: 1 });
  const shell = (await get('/api/studio', 'none')).json<StudioSnapshot>();
  const initial = structuredClone(shell.data);
  const result = await get('/api/studio', a.id);
  expect(result.body).not.toContain('仅第二张表');
  expect(result.body.length).toBeLessThan(4096);
  const projection = result.json<StudioSnapshot>();
  expect(projection.deferred?.[b.id].labels).toEqual({ [b.rows[0].id]: '文件0' });
  expect(projection.deferred?.[b.id].count).toBe(1000);
  expect(studioUsage(projection.data, projection.deferred)).toEqual(studioUsage(data));
  fillDeferred(initial, shell, projection);
  expect(initial).toEqual(shell.data);
  expect(initial.databases[0].tables[0].rows).not.toBe(shell.data.databases[0].tables[0].rows);
  const edited = structuredClone(shell.data);
  edited.databases[0].tables[0].rows[0].cells[ref.id] = '';
  const put = (desired: typeof edited) =>
    send('/api/studio', {
      scope,
      version: 1,
      deferred: [b.id],
      changes: studioChanges(initial, desired),
    });
  const bad = structuredClone(initial);
  bad.databases[0].name = '意外覆盖';
  expect((await put(bad)).statusCode).toBe(409);
  bad.databases = [];
  expect((await put(bad)).statusCode).toBe(409);
  expect((await put(edited)).statusCode).toBe(200);
  expect((await put(initial)).statusCode).toBe(409);
  const stored = (await get()).json<StudioSnapshot>();
  expect(stored.data.databases[0].tables[1].rows).toEqual(b.rows);
  expect(stored.data.databases[0].tables[0].rows[0].cells[ref.id]).toBe('');
  expect(() => fillDeferred(initial, shell, { ...stored, scope: 'other' })).toThrow(/知识库/);
});

it('recognizes duplicates, counts referring rows once and never edits hidden or computed fields', () => {
  const name = newField('名称'),
    privateField = newField('备注'),
    link = newField('关联', '关联');
  const rows: MiniRow[] = [' ABC ', 'ａｂｃ', '', ' '].map((v) => ({
    id: randomUUID(),
    cells: { [name.id]: v, [privateField.id]: '保留' },
  }));
  const other = newTable('引用', [link]);
  other.rows.push({ id: randomUUID(), cells: { [link.id]: 'row:' + rows[0].id } });
  expect(countRowReferences([{ id: randomUUID(), name: '测试库', tables: [other] }], rows)).toEqual(
    { [rows[0].id]: 1 },
  );
  expect(matchingGroups(rows, name.id)).toEqual([rows.slice(0, 2)]);
  const change = { ids: rows.slice(0, 2).map((r) => r.id), field: name.id, value: '统一命名' };
  const result = fillRows(rows, [name], change, true);
  expect(result.count).toBe(2);
  expect(result.rows[0].cells[privateField.id]).toBe('保留');
  expect(result.rows[2]).toBe(rows[2]);
  expect(() => fillRows(rows, [name], { ...change, field: privateField.id })).toThrow();
  expect(() => fillRows(rows, [name, link], { ...change, field: link.id })).toThrow();
  expect(() => fillRows(rows, [name], { ...change, ids: [...change.ids, randomUUID()] })).toThrow();
  expect(() => fillRows(rows, [name], { ...change, value: '' }, true)).toThrow();
  expect(rows[0].cells[name.id]).toBe(' ABC ');
});

it('applies a tool batch once and rejects unknown fields, row IDs or outdated snapshots atomically', async () => {
  const { get, send } = await setup();
  const { scope } = (await get()).json<StudioSnapshot>();
  const plan = presets[0].make(),
    id = randomUUID(),
    url = '/api/studio/tools/' + id;
  expect((await send('/api/studio/tools', { scope, id, studioVersion: 0, plan })).statusCode).toBe(
    200,
  );
  const tool = (await get(url)).json<ToolData>();
  const values = Object.fromEntries(
    tool.fields.map((field, i) => [
      field.id,
      ['午餐', '12.5', '支出', '餐饮', '2026-12-01', ''][i],
    ]),
  );
  const ids = [randomUUID(), randomUUID()];
  let studioVersion = tool.studioVersion;
  for (const row of ids) {
    const result = await send(url + '/records', {
      scope,
      studioVersion,
      version: tool.version,
      action: 'create',
      id: row,
      values,
    });
    expect(result.statusCode).toBe(200);
    studioVersion = result.json().studioVersion;
  }
  const change = {
    ids,
    field: tool.fields[1].id,
    value: '30',
    scope,
    studioVersion,
    version: tool.version,
  };
  const set = (patch: object = {}) => send(url + '/batch', { ...change, ...patch });
  expect((await set({ field: randomUUID() })).statusCode).toBe(400);
  expect((await set({ ids: [ids[0], randomUUID()] })).statusCode).toBe(400);
  expect((await set({ value: '非法数字' })).statusCode).toBe(400);
  expect((await set({ scope: 'other' })).statusCode).toBe(409);
  expect((await set()).json()).toEqual({ count: 2, studioVersion: studioVersion + 1 });
  expect((await set()).statusCode).toBe(409);
  expect((await get(url)).json<ToolData>().rows.map((r) => r.cells[change.field])).toEqual([
    '30',
    '30',
  ]);
});

it('merges disjoint tool edits, isolates conflicting cells and fails closed when fields or authority change', () => {
  const original = sampleTool(presets[0].make()),
    fresh = structuredClone(original);
  const row = original.rows[0],
    [a, b, c] = original.fields;
  fresh.rows[0].cells[a.id] = '另一端';
  fresh.rows[0].cells[b.id] = '202';
  const draft = { ...row.cells, [a.id]: '本页', [c.id]: '自己填写' };
  const merge = () => reconcileRecord(original, fresh, 'update', row.id, row.cells, draft);
  const result = merge();
  expect(result.merged).toMatchObject({ [a.id]: '本页', [b.id]: '202', [c.id]: '自己填写' });
  expect(result.disputes.map((x) => x.id)).toEqual([a.id]);
  fresh.version++;
  expect(merge).toThrow(/授权/);
  fresh.version--;
  fresh.fields[0].kind = '数字';
  expect(merge).toThrow(/结构/);
  fresh.fields = original.fields;
  fresh.rows = [];
  expect(merge).toThrow(/移除/);
});
