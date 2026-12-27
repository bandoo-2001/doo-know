import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import { presets, sampleTool } from '../apps/web/studio/tools/presets';
import {
  report,
  contributors,
  monthRange,
  previousRange,
} from '../apps/web/studio/tools/statistics';
import {
  readGeneratedPlan,
  readToolDelta,
  extendTool,
  type ToolData,
} from '../shared/personal-tools';
import { readWorkspaceRoute } from '../apps/web/navigation';

let fixture: Fixture | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await fixture?.close();
  fixture = undefined;
});
async function setup() {
  const f = (fixture = await createFixture());
  const headers = await loginFixtureOwner(f);
  const call = (
    url: string,
    payload?: unknown,
    method: 'GET' | 'POST' | 'PUT' = payload ? 'POST' : 'GET',
  ) =>
    f.app.inject({ url, method, headers, payload: payload as Record<string, unknown> | undefined });
  return { call, f };
}
it('uses the configured model for a plan, excludes unrelated content and rejects model-supplied grants', async () => {
  const { call } = await setup();
  const answer = presets[1].make();
  const fetch = vi
    .fn()
    .mockImplementation(
      async () =>
        new Response(
          'data: ' +
            JSON.stringify({ choices: [{ delta: { content: JSON.stringify(answer) } }] }) +
            '\n\ndata: [DONE]\n\n',
        ),
    );
  vi.stubGlobal('fetch', fetch);
  const connection = await call(
    '/api/ai/connections',
    {
      version: 0,
      name: '测试',
      provider: 'compatible',
      baseUrl: 'https://model.invalid/v1',
      apiKey: 'only-for-test',
      remoteAllowed: true,
      models: [{ name: 'demo', label: 'Demo', inputPrice: 1, outputPrice: 1 }],
    },
    'PUT',
  );
  expect(connection.statusCode).toBe(200);
  const request = {
    request: '创建家庭资产清单',
    model: connection.json().preferences.roles.chat,
    local: false,
  };
  expect((await call('/api/ai/light-app', { ...request, local: true })).statusCode).toBe(409);
  expect(fetch).not.toHaveBeenCalled();
  const result = await call('/api/ai/light-app', request);
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toEqual(answer);
  expect(fetch).toHaveBeenCalledTimes(1);
  const { messages } = JSON.parse(fetch.mock.calls[0][1].body);
  expect(messages).toHaveLength(2);
  expect(messages[1].content).toBe(request.request);
  expect((await call('/api/studio')).json().data.databases).toHaveLength(0);
  Object.assign(answer, { published: true, html: '<script>invalid</script>' });
  expect((await call('/api/ai/light-app', request)).statusCode).toBe(422);
});
it('creates a private tool and table together, writes through, guards stale and foreign requests, and checks record removal', async () => {
  const { call, f } = await setup();
  const plan = presets[0].make();
  const snapshot = async () => (await call('/api/studio')).json();
  const { scope, version: studioVersion } = await snapshot();
  const id = randomUUID(),
    path = '/api/studio/tools/' + id;
  const create = { plan, scope, id, studioVersion };
  expect((await call('/api/studio/tools', create)).statusCode).toBe(200);
  expect(
    (await call('/api/studio/tools', { ...create, studioVersion: studioVersion + 1 })).statusCode,
  ).toBe(409);
  expect((await snapshot()).data.databases).toHaveLength(1);
  expect((await f.app.inject({ url: path })).statusCode).not.toBe(200);
  expect((await call('/blog/forms/' + id)).statusCode).toBe(404);
  const tool = (await call(path)).json<ToolData>();
  expect(tool.rows).toHaveLength(0);
  expect(tool.profile.charts).toEqual(plan.charts);
  const values = Object.fromEntries(
    tool.fields.map((field, i) => [
      field.id,
      ['午餐', '12.5', '支出', '餐饮', '2026-12-01', ''][i],
    ]),
  );
  const rowId = randomUUID(),
    write = (body: object) => call(path + '/records', body);
  const input = {
    id: rowId,
    action: 'create',
    scope,
    studioVersion: tool.studioVersion,
    version: tool.version,
    values,
  };
  expect((await write({ ...input, scope: 'wrong' })).statusCode).toBe(409);
  expect(
    (await write({ ...input, values: { ...values, [randomUUID()]: 'other' } })).statusCode,
  ).toBe(400);
  expect(
    (await write({ ...input, values: { ...values, [tool.fields[1].id]: '非数值' } })).statusCode,
  ).toBe(400);
  const saved = await write(input);
  expect(saved.statusCode, saved.body).toBe(200);
  expect((await write(input)).statusCode).toBe(409);
  expect((await call(path)).json().rows[0].cells).toEqual(values);
  const money = tool.fields[1].id;
  const updated = await write({
    ...input,
    action: 'update',
    studioVersion: saved.json().studioVersion,
    values: { [money]: '38' },
  });
  expect(updated.json().row.cells).toEqual({ ...values, [money]: '38' });
  const row = (await snapshot()).data.databases[0].tables[0].rows[0];
  expect(row.cells[money]).toBe('38');
  expect(
    (
      await write({
        scope,
        action: 'delete',
        id: rowId,
        studioVersion: updated.json().studioVersion,
        version: tool.version,
      })
    ).statusCode,
  ).toBe(200);
  expect((await call(path)).json().rows).toHaveLength(0);
});
it('groups dates chronologically, respects conditional metrics and never treats empty numeric cells as zero', () => {
  for (const preset of presets) expect(preset.make().charts.length).toBeGreaterThan(0);
  const { profile, fields, rows } = sampleTool(presets[0].make());
  expect(report(fields, rows, profile.metrics[0]).total).toBe(448);
  expect(report(fields, rows, profile.metrics[1]).total).toBe(650);
  const monthly = profile.charts[1];
  expect(report(fields, [...rows].reverse(), monthly, monthly).points.map((p) => p.label)).toEqual([
    '2026-01',
    '2026-02',
    '2026-03',
    '2026-04',
    '2026-06',
  ]);
  rows[0].cells[fields[1].id] = '';
  expect(report(fields, rows, { ...profile.metrics[0], operation: '平均' }).total).toBe(105);
  const plan = presets[0].make();
  expect(() => readGeneratedPlan(JSON.stringify({ ...plan, html: 'untrusted' }))).toThrow();
  expect(() =>
    readGeneratedPlan(JSON.stringify({ ...plan, charts: [{ ...monthly, group: '未知' }] })),
  ).toThrow();
  expect(() =>
    readGeneratedPlan(JSON.stringify({ ...plan, fields: [plan.fields[0], plan.fields[0]] })),
  ).toThrow();
  expect(
    readWorkspaceRoute('https://example.test/?view=apps&app=light-apps&run=demo&form=other'),
  ).toEqual({ view: 'apps', app: 'light-apps', run: 'demo' });
  expect(
    readWorkspaceRoute('https://example.test/?view=apps&app=database&run=demo'),
  ).not.toHaveProperty('run');
});

it('retains form grants, data and hidden columns when updating a tool and binding a second tool', async () => {
  const { call } = await setup();
  const plan = presets[0].make();
  const studio = async () => (await call('/api/studio')).json();
  const id = randomUUID(),
    path = '/api/studio/tools/' + id;
  const init = await studio();
  const create = await call('/api/studio/tools', {
    scope: init.scope,
    studioVersion: init.version,
    id,
    plan,
  });
  expect(create.statusCode).toBe(200);
  const first = (await call(path)).json<ToolData>();
  const rowId = randomUUID();
  const values = Object.fromEntries(
    first.fields.map((f, i) => [f.id, ['午餐', '16', '支出', '餐饮', '2026-03-01', '已记账'][i]]),
  );
  expect(
    (
      await call(path + '/records', {
        scope: first.scope,
        id: rowId,
        studioVersion: first.studioVersion,
        version: 1,
        action: 'create',
        values,
      })
    ).statusCode,
  ).toBe(200);
  const app = (await call('/api/studio/apps')).json().items[0];
  const enable = await call(
    '/api/studio/apps',
    { id, version: 1, spec: { ...app.spec, published: true, sandboxAppend: true } },
    'PUT',
  );
  expect(enable.statusCode).toBe(200);
  const before = await studio();
  const context = {
    mode: 'adjust' as const,
    fields: [
      { name: '金额', kind: '数字' as const },
      { name: '日期', kind: '日期' as const },
    ],
  };
  const delta = readToolDelta(
    JSON.stringify({
      fields: [{ name: '私人备注' }],
      charts: [
        {
          title: '全年金额',
          type: '柱状图',
          group: '日期',
          period: '年',
          operation: '合计',
          value: '金额',
        },
      ],
    }),
    context,
  );
  const adjusted = extendTool(plan, delta, true);
  expect(adjusted.charts).toHaveLength(3);
  expect(adjusted.metrics).toEqual(plan.metrics);
  const input = {
    id,
    scope: first.scope,
    studioVersion: before.version,
    source: {
      table: first.table,
      fields: first.fields.map((f) => f.id),
      app: { version: 2, designVersion: 0 },
    },
    plan: adjusted,
  };
  expect(
    (
      await call('/api/studio/tools', {
        ...input,
        source: { ...input.source, fields: input.source.fields.slice(-1) },
      })
    ).statusCode,
  ).toBe(409);
  expect(
    (
      await call('/api/studio/tools', {
        ...input,
        plan: { ...adjusted, fields: [...adjusted.fields, { name: '需补数据', required: true }] },
      })
    ).statusCode,
  ).toBe(400);
  const res = await call('/api/studio/tools', input);
  expect(res.statusCode, res.body).toBe(200);
  expect((await call('/api/studio/tools', input)).statusCode).toBe(409);
  const after = await studio();
  expect(after.data.databases).toHaveLength(1);
  expect(after.data.databases[0].tables[0].rows).toEqual(before.data.databases[0].tables[0].rows);
  const tool = (await call(path)).json<ToolData>();
  expect(tool.fields.at(-1)?.name).toBe('私人备注');
  expect(tool.version).toBe(2);
  expect(tool.profile.charts).toHaveLength(3);
  const surface = await call('/blog/forms/' + id);
  expect(surface.statusCode).toBe(200);
  expect(surface.body).not.toContain('私人备注');
  const privateId = tool.fields.at(-1)!.id;
  expect(
    (
      await call('/api/studio/apps/' + id + '/append', {
        version: 2,
        requestId: randomUUID(),
        values: { ...values, [privateId]: '无权提交' },
      })
    ).statusCode,
  ).toBe(400);
  expect(
    (
      await call(path + '/records', {
        scope: first.scope,
        version: tool.version,
        studioVersion: after.version,
        id: rowId,
        action: 'update',
        values: { [privateId]: '保留原件' },
      })
    ).statusCode,
  ).toBe(200);
  const latest = await studio();
  const sibling = randomUUID();
  const result = await call('/api/studio/tools', {
    ...input,
    id: sibling,
    plan,
    studioVersion: latest.version,
    source: { table: first.table, fields: input.source.fields },
  });
  expect(result.statusCode, result.body).toBe(200);
  const other = (await call('/api/studio/tools/' + sibling)).json<ToolData>();
  expect(other.table).toBe(tool.table);
  expect(other.rows[0].cells).toEqual(values);
  expect(other.partial).toBe(true);
  expect((await studio()).data.databases).toHaveLength(1);
  expect(() => readToolDelta(JSON.stringify({ hook: true }), context)).toThrow();
  expect(() =>
    readToolDelta(
      JSON.stringify({ charts: [{ ...delta.charts![0], group: '未选中字段' }] }),
      context,
    ),
  ).toThrow();
});

it('reconciles chart details and grouped totals with the selected date range', () => {
  const { profile, fields, rows } = sampleTool(presets[0].make());
  const chart = profile.charts[0];
  const first = report(fields, rows, chart, chart).points[0];
  const matching = contributors(fields, rows, chart, first.keys);
  expect(report(fields, matching, chart).total).toEqual(first.value);
  expect(matching.length).toBe(first.count);
  const older = { ...chart, group: '事项' };
  const many = Array.from({ length: 13 }, (_, i) => ({
    ...rows[0],
    cells: { ...rows[0].cells, [fields[0].id]: String(i) },
  }));
  const rest = report(fields, many, older, older).points.at(-1)!;
  expect(rest.label).toBe('其余分组');
  expect(contributors(fields, many, older, rest.keys)).toHaveLength(7);
  expect(monthRange(-1, new Date(2024, 2, 7))).toEqual(['2024-02-01', '2024-02-29']);
  expect(previousRange('2024-03-01', '2024-03-31')).toEqual(['2024-02-01', '2024-02-29']);
  expect(previousRange('2026-01-01', '2026-01-05')).toEqual(['2025-12-27', '2025-12-31']);
});
