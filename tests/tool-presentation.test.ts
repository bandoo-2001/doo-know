import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { presets } from '../apps/web/studio/tools/presets';
import { createFixture, loginFixtureOwner } from './support/fixture';
import { restoreDisplay, type ToolHistory, type ToolViewConfig } from '../shared/tool-presentation';
import type { ToolData } from '../shared/personal-tools';
import { readWorkspaceRoute } from '../apps/web/navigation';

it('restores a display revision without reverting authorization or changing rows, validates view scope and membership', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const call = (
      url: string,
      payload?: unknown,
      method: 'GET' | 'POST' | 'PUT' = payload ? 'POST' : 'GET',
    ) =>
      f.app.inject({
        url,
        method,
        headers,
        payload: payload as Record<string, unknown> | undefined,
      });
    const studio = async () => (await call('/api/studio')).json();
    const initial = await studio(),
      id = randomUUID(),
      path = '/api/studio/tools/' + id;
    const plan = presets[0].make();
    const install = await call('/api/studio/tools', {
      id,
      scope: initial.scope,
      studioVersion: initial.version,
      plan,
    });
    expect(install.statusCode, install.body).toBe(200);
    const read = async () => (await call(path)).json<ToolData>();
    const base = await read();
    const values = Object.fromEntries(
      base.fields.map((f, i) => [
        f.id,
        ['测试账单', '18', '支出', '餐饮', '2026-12-11', '不应该出现在元数据里的原文'][i],
      ]),
    );
    expect(
      (
        await call(path + '/records', {
          scope: base.scope,
          id: randomUUID(),
          version: base.version,
          studioVersion: base.studioVersion,
          action: 'create',
          values,
        })
      ).statusCode,
    ).toBe(200);
    const getForm = async () => (await call('/api/studio/apps')).json().items[0];
    const form = await getForm();
    const secret = await call(
      '/api/studio/apps',
      {
        id,
        version: 1,
        spec: {
          ...form.spec,
          hook: true,
          published: true,
          sandboxAppend: true,
          html: '<em>原脚本</em>',
        },
      },
      'PUT',
    );
    expect(secret.statusCode, secret.body).toBe(200);
    const configured = await getForm();
    const alter = await call(
      '/api/studio/apps',
      {
        id,
        version: 2,
        spec: {
          ...configured.spec,
          published: false,
          hook: false,
          sandboxAppend: false,
          html: '',
          tool: { ...base.profile, theme: '玫瑰', charts: [] },
        },
      },
      'PUT',
    );
    expect(alter.statusCode, alter.body).toBe(200);
    const before = await studio();
    const history = await call(path + '/designs');
    expect(history.statusCode, history.body).toBe(200);
    expect(history.body).not.toContain(secret.json().secret);
    expect(history.body).not.toContain('原脚本');
    expect(history.body).not.toContain('不应该出现在元数据里的原文');
    const versions = history.json<ToolHistory>();
    expect(versions.items.length).toBe(2);
    const source = versions.items[0];
    const change = {
      scope: initial.scope,
      version: versions.version,
      revision: versions.revision,
      id: source.id,
      styleOnly: false,
    };
    const restore = (extra = {}) => call(path + '/designs/restore', { ...change, ...extra });
    expect((await restore({ scope: 'other' })).statusCode).toBe(409);
    expect((await restore({ id: randomUUID() })).statusCode).toBe(404);
    const restored = await restore();
    expect(restored.statusCode, restored.body).toBe(200);
    expect((await restore()).statusCode).toBe(409);
    const app = await getForm();
    expect(app).toMatchObject({
      version: 3,
      designVersion: 1,
      spec: { hook: false, published: false, sandboxAppend: false, html: '' },
    });
    expect((await read()).profile).toEqual(base.profile);
    expect(await studio()).toEqual(before);
    const mismatch = base.fields.map((f) => ({ ...f, id: randomUUID() }));
    expect(() => restoreDisplay(source.display, mismatch, base.profile)).toThrow(/原字段/);
    expect(restoreDisplay(source.display, mismatch, base.profile, true)).toMatchObject({
      theme: base.profile.theme,
    });
    const config: ToolViewConfig = {
      query: '绝不写进地址的搜索词',
      filters: { [base.fields[3].id]: '餐饮' },
      date: base.fields[4].id,
      start: '',
      end: '',
      relative: '本月',
      compare: true,
      sort: base.fields[1].id,
      desc: true,
      layout: '卡片',
      pane: 'stats',
    };
    const view = { id: randomUUID(), name: '本月餐饮', config };
    const mutate = (op: object, revision: number) =>
      call(path + '/views', { version: 3, scope: initial.scope, revision, ...op });
    const save = { action: 'save', view, overwrite: false };
    expect(
      (await mutate({ ...save, view: { ...view, config: { ...config, sort: randomUUID() } } }, 0))
        .statusCode,
    ).toBe(409);
    expect((await mutate(save, 0)).statusCode).toBe(200);
    expect((await mutate({ ...save, view: { ...view, id: randomUUID() } }, 1)).statusCode).toBe(
      409,
    );
    expect((await mutate({ action: 'default', id: view.id }, 0)).statusCode).toBe(409);
    expect((await mutate({ action: 'default', id: view.id }, 1)).statusCode).toBe(200);
    expect((await read()).views).toMatchObject({ defaultId: view.id, items: [view] });
    const catalog = await call('/api/studio/catalog');
    expect(catalog.statusCode).toBe(200);
    expect(catalog.body).toContain(view.id);
    expect(catalog.body).not.toContain(config.query);
    expect((await mutate({ action: 'delete', id: view.id }, 2)).statusCode).toBe(200);
    expect((await read()).views).toEqual({ version: 3, items: [] });
    expect(await studio()).toEqual(before);
  } finally {
    await f.close();
  }
});
it('keeps the view identifier on tool routes only', () => {
  const id = randomUUID(),
    view = randomUUID();
  const href = 'https://localhost/?view=apps&app=light-apps&run=' + id + '&toolView=' + view;
  expect(readWorkspaceRoute(href)).toMatchObject({ run: id, toolView: view });
  expect(readWorkspaceRoute(href.replace('light-apps', 'projects'))).not.toHaveProperty('toolView');
  expect(readWorkspaceRoute(href.replace(view, 'private-name'))).not.toHaveProperty('toolView');
});
