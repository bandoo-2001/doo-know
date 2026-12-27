import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { emptyStudio } from '../shared/studio';
import { studioChanges, applyChanges, rebaseStudio } from '../shared/studio-changes';
import { deletionIssue, removalImpact } from '../shared/studio-integrity';
import { newField, newTable } from '../apps/web/studio/mini';
function setup() {
  const data = emptyStudio();
  data.projects.push({
    id: randomUUID(),
    name: '甲',
    tasks: [],
    notes: [],
    files: [],
    journal: [],
  });
  data.reading.push({ id: randomUUID(), name: '书', progress: 0, source: 'x', quotes: [] });
  const field = newField('名称'),
    ref = newField('引用', '关联');
  const a = newTable('一', [field]),
    b = newTable('二', [ref]);
  a.rows.push({ id: randomUUID(), cells: { [field.id]: '内容' } });
  b.rows.push({ id: randomUUID(), cells: { [ref.id]: 'row:' + a.rows[0].id } });
  data.databases.push({ id: randomUUID(), name: '表', tables: [a, b] });
  return data;
}
it('merges edits across modules, preserves new changes and makes replay idempotent', () => {
  const base = setup(),
    draft = structuredClone(base),
    latest = structuredClone(base);
  draft.projects[0].journal.unshift({ at: new Date().toISOString(), text: '记录进展' });
  latest.reading[0].progress = 100;
  const delta = studioChanges(base, draft);
  expect(JSON.stringify(delta)).not.toContain('内容');
  expect(applyChanges(base, delta)).toEqual(draft);
  const first = rebaseStudio(base, draft, latest);
  expect(first.conflicts).toEqual([]);
  expect(first.data.reading[0].progress).toBe(100);
  expect(first.data.projects[0].journal).toHaveLength(1);
  expect(rebaseStudio(base, draft, first.data).data).toEqual(first.data);
});
it('keeps same-record conflicts explicit and does not discard remote edits in other rows', () => {
  const base = setup(),
    local = structuredClone(base),
    server = structuredClone(base);
  local.projects[0].name = '修改一';
  server.projects[0].name = '修改二';
  server.reading[0].progress = 34;
  const result = rebaseStudio(base, local, server);
  expect(result.conflicts.length).toBe(1);
  expect(result.data.projects[0].name).toBe('修改一');
  expect(result.data.reading[0].progress).toBe(34);
  expect(rebaseStudio(base, local, server, 'remote').data).toEqual(server);
});
it('blocks removal of linked records, pending flows and tool fields', () => {
  const base = setup(),
    next = structuredClone(base),
    [t, from] = next.databases[0].tables;
  const deps = { scope: 'x', pendingRows: [] as string[], tools: [] as any[] };
  const row = t.rows.pop()!;
  expect(removalImpact(base, { row: row.id }, deps).references[0].table).toBe(from.id);
  expect(deletionIssue(base, next, deps)).toContain('引用');
  from.rows.length = 0;
  expect(deletionIssue(base, next, deps)).toBe('');
  deps.pendingRows.push(row.id);
  expect(deletionIssue(base, next, deps)).toContain('流程');
  deps.tools.push({ id: 'tool', title: '工具', fields: [t.fields[0].id], table: t.id });
  t.fields.length = 0;
  expect(deletionIssue(base, next, deps)).toContain('工具');
});

it('applies table and row changes with the requested order and rejects unknown targets', () => {
  const base = setup(),
    newData = structuredClone(base);
  const table = newData.databases[0].tables[0];
  table.rows.unshift({ id: randomUUID(), cells: { [table.fields[0].id]: '新增' } });
  newData.databases[0].tables.push(newTable('空白'));
  const delta = studioChanges(base, newData);
  expect(applyChanges(base, delta)).toEqual(newData);
  expect(() =>
    applyChanges(base, [{ collection: 'rows', table: 'invalid', remove: [] }]),
  ).toThrow();
});
it('checks owner scope, handles a full-table summary and protects linked rows on both PUT paths', async () => {
  const { createFixture, loginFixtureOwner } = await import('./support/fixture');
  const fixture = await createFixture();
  try {
    const headers = await loginFixtureOwner(fixture),
      app = fixture.app;
    const { scope, version } = (await app.inject({ url: '/api/studio', headers })).json();
    const data = setup(),
      table = data.databases[0].tables[0];
    const f = newField('金额', '数字');
    table.fields.push(f);
    for (let index = 0; index < 300; index++)
      table.rows.push({
        id: randomUUID(),
        cells: { [f.id]: String(index), [table.fields[0].id]: '金额示例' },
      });
    const put = await app.inject({
      url: '/api/studio',
      headers,
      method: 'PUT',
      payload: { data, scope, version },
    });
    expect(put.statusCode, put.body).toBe(200);
    const rev = put.json().version;
    const input = {
      scope,
      version: rev,
      table: table.id,
      view: { name: 'test', mode: '表格', filter: '金额示例', sort: f.id, group: '', desc: true },
      limit: 50,
    };
    const result = await app.inject({
      url: '/api/studio/query',
      headers,
      method: 'POST',
      payload: input,
    });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json().total).toBe(300);
    expect(result.json().ids).toHaveLength(50);
    expect(result.json().ids[0]).toBe(table.rows.at(-1)!.id);
    expect(result.json().summary[f.id]).toContain('合计 44850');
    expect(
      (
        await app.inject({
          url: '/api/studio/query',
          headers,
          method: 'POST',
          payload: { ...input, scope: 'other' },
        })
      ).statusCode,
    ).toBe(409);
    const next = structuredClone(data);
    next.databases[0].tables[0].rows.shift();
    for (const change of [{ data: next }, { changes: studioChanges(data, next) }]) {
      const del = await app.inject({
        url: '/api/studio',
        method: 'PUT',
        headers,
        payload: { scope, version: rev, ...change },
      });
      expect(del.statusCode, del.body).toBe(409);
    }
    expect((await app.inject({ url: '/api/studio', headers })).json().version).toBe(rev);
  } finally {
    await fixture.close();
  }
});
