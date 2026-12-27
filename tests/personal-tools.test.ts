import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import { presets, sampleTool } from '../apps/web/studio/tools/presets';
import { report } from '../apps/web/studio/tools/statistics';
import { readGeneratedPlan, type ToolData } from '../shared/personal-tools';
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
