import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import { emptyStudio, type MiniTable, type StudioSnapshot } from '../shared/studio';
import type { BatchReceipt } from '../shared/mini-batch';
import { studioUsage } from '../shared/studio-integrity';
import { defaultView, newTable, newField } from '../apps/web/studio/mini';
import { presets } from '../apps/web/studio/tools/presets';
import type { ToolData } from '../shared/personal-tools';

let fixture: Fixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});
async function init() {
  const app = (fixture = await createFixture()).app;
  const headers = await loginFixtureOwner(fixture);
  const get = (url = '/api/studio', table?: string) =>
    app.inject({
      method: 'GET',
      url,
      headers: table
        ? { ...headers, 'x-dooknow-studio-tables': table, 'x-dooknow-studio-window': '1' }
        : headers,
    });
  const send = (url: string, payload: object) =>
    app.inject({ method: url === '/api/studio' ? 'PUT' : 'POST', url, headers, payload });
  const snapshot = async () => (await get()).json<StudioSnapshot>();
  const put = async (s: StudioSnapshot) => {
    const result = await send('/api/studio', s);
    expect(result.statusCode).toBe(200);
    return result.json<{ version: number }>().version;
  };
  const { scope } = await snapshot();
  return { app, scope, get, send, snapshot, put };
}
function sample() {
  const table = newTable('大表', [newField('名称'), newField('金额', '数字'), newField('长备注')]);
  const [title, num, desc] = table.fields;
  table.rows = Array.from({ length: 500 }, (_, i) => ({
    id: randomUUID(),
    cells: {
      [title.id]: '项目' + i,
      [num.id]: String(i),
      [desc.id]: 'x'.repeat(12000) + (i === 488 ? '末尾命中' : '一般'),
    },
  }));
  return table;
}

it('uses a metadata shell and disjoint row windows, preserving all-row filtering and aggregates', async () => {
  const { scope, get, send, put } = await init();
  const data = emptyStudio(),
    table = sample(),
    second = newTable('小表');
  second.rows = [{ id: randomUUID(), cells: { [second.fields[0].id]: '其他表的内容' } }];
  data.databases = [
    { id: randomUUID(), name: '库', tables: [table, second] },
    { id: randomUUID(), name: '空库', tables: [] },
  ];
  const version = await put({ data, scope, version: 0 });
  const header = await get('/api/studio', table.id);
  expect(header.statusCode).toBe(200);
  expect(header.body.length).toBeLessThan(4096);
  const shell = header.json<StudioSnapshot>();
  expect(shell.data.databases[1].tables).toEqual([]);
  expect(shell.deferred?.[table.id].count).toBe(500);
  expect(studioUsage(shell.data, shell.deferred)).toEqual(studioUsage(data));
  const small = (await get('/api/studio', second.id)).json<StudioSnapshot>();
  expect(small.data.databases[0].tables[1].rows).toHaveLength(1);
  expect(small.data.databases[0].tables[0].rows).toHaveLength(0);
  const query = (offset: number, filter = '', extra: object = {}) =>
    send('/api/studio/query', {
      scope,
      version,
      table: table.id,
      limit: 50,
      offset,
      view: { ...defaultView(), mode: '卡片', sort: table.fields[1].id, desc: true, filter },
      ...extra,
    });
  const first = (await query(0)).json(),
    secondPage = (await query(50)).json();
  expect(first.total).toBe(500);
  expect(first.rows).toHaveLength(50);
  expect(first.rows[0].id).toBe(table.rows.at(-1)!.id);
  expect(new Set([...first.ids, ...secondPage.ids]).size).toBe(100);
  expect(first.summary[table.fields[1].id]).toContain('合计 124750');
  expect((await query(0, '末尾命中')).json().rows).toEqual([table.rows[488]]);
  expect((await query(0, '', { limit: 51 })).statusCode).toBe(400);
  expect((await query(0, '', { version: 0 })).statusCode).toBe(409);
  expect((await query(0, '', { scope: 'other' })).statusCode).toBe(409);
});

for (const tool of [false, true])
  it(
    (tool ? 'tool' : 'mini') +
      ' reverses only matching rows, never replays, and checks entry identity',
    async () => {
      const { scope, get, send, put, snapshot } = await init();
      const app = randomUUID(),
        toolURL = '/api/studio/tools/' + app;
      let fields: MiniTable['fields'], tableId: string, version: number | undefined;
      if (tool) {
        expect(
          (
            await send('/api/studio/tools', {
              scope,
              studioVersion: 0,
              id: app,
              plan: presets[0].make(),
            })
          ).statusCode,
        ).toBe(200);
        const meta = (await get(toolURL)).json<ToolData>();
        fields = meta.fields;
        tableId = meta.table;
        version = meta.version;
      } else {
        const table = newTable('记录', [newField('名称'), newField('金额', '数字')]);
        const s = await snapshot();
        fields = table.fields;
        tableId = table.id;
        s.data.databases.push({ id: randomUUID(), name: '验收', tables: [table] });
        await put(s);
      }
      const path = (tool ? toolURL : '/api/studio/tables/' + tableId) + '/batch';
      const state = await snapshot();
      const rows = state.data.databases[0].tables[0].rows;
      for (let i = 0; i < 4; i++)
        rows.push({
          id: randomUUID(),
          cells: Object.fromEntries(
            fields.map((f, j) => [
              f.id,
              ['午餐', String(i + 1), '支出', '餐饮', '2026-12-01', ''][j],
            ]),
          ),
        });
      const studioVersion = await put(state);
      const field = fields[1].id;
      expect(
        (
          await send(path, {
            scope,
            studioVersion,
            version,
            ids: rows.map((r) => r.id),
            field,
            value: '99',
          })
        ).statusCode,
      ).toBe(200);
      const receipt = (await get(path)).json<{ receipt: BatchReceipt }>().receipt;
      expect(receipt.version).toBe(studioVersion + 1);
      expect(receipt).not.toHaveProperty('changed');
      const next = await snapshot();
      const current = next.data.databases[0].tables[0].rows;
      current[1].cells[field] = '88';
      current[2].cells[fields[0].id] = '其他修改';
      current.pop();
      const afterEdits = await put(next);
      const undo = (patch: object = {}) =>
        send(path + '/undo', { scope, receipt: receipt.id, version, ...patch });
      expect((await undo({ scope: 'other' })).statusCode).toBe(409);
      expect((await undo({ receipt: randomUUID() })).statusCode).toBe(409);
      if (tool) expect((await undo({ version: version! + 1 })).statusCode).toBe(409);
      const result = (await undo()).json<BatchReceipt>();
      expect(result.result?.restored).toBe(1);
      expect(result.result?.skipped.map((s) => s.id)).toEqual(rows.slice(1).map((r) => r.id));
      expect((await undo()).json()).toEqual(result);
      const final = await snapshot();
      expect(final.version).toBe(afterEdits + 1);
      expect(final.data.databases[0].tables[0].rows.map((r) => r.cells[field])).toEqual([
        '1',
        '88',
        '99',
      ]);
    },
  );
