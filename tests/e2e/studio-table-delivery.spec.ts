import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { newField, newTable } from '../../apps/web/studio/mini';
import { presets } from '../../apps/web/studio/tools/presets';
import type { StudioSnapshot } from '../../shared/studio';
import type { ToolData } from '../../shared/personal-tools';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function setup(page: Page) {
  const csrf = await page.request.get('/api/security/csrf');
  const headers = { origin: new URL(csrf.url()).origin, 'x-csrf-token': (await csrf.json()).token };
  const snapshot = async (): Promise<StudioSnapshot> =>
    (await page.request.get('/api/studio')).json();
  const send = async (url: string, data: object) => {
    const resp = await page.request.fetch(url, {
      method: url === '/api/studio' ? 'PUT' : 'POST',
      headers,
      data,
    });
    expect(resp.ok(), url).toBeTruthy();
    return resp.json();
  };
  return { snapshot, send };
}

test('Mini 按需打开表，取消操作保留输入，按重复组预览批量编辑', async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 768, height: 860 });
  const { snapshot, send } = await setup(page);
  const state = await snapshot(),
    id = randomUUID();
  const name = newField('物品'),
    tag = newField('用途');
  const a = newTable('清单', [name, tag]),
    b = newTable('记录簿');
  a.rows = ['同一条', '同一条', '其余'].map((x) => ({
    id: randomUUID(),
    cells: { [name.id]: x, [tag.id]: '原内容' },
  }));
  b.rows = [{ id: randomUUID(), cells: { [b.fields[0].id]: '切换后才可读取' } }];
  state.data.databases.push({ id, name: '样例' + id.slice(0, 6), tables: [a, b] });
  await send('/api/studio', state);
  const initial = page.waitForResponse(
    (resp) =>
      resp.url().endsWith('/api/studio') &&
      resp.request().headers()['x-dooknow-studio-tables'] === a.id,
  );
  await page.goto('/?view=apps&app=database&database=' + id + '&table=' + a.id);
  expect(await (await initial).text()).not.toContain('切换后才可读取');
  const area = page.locator('.mini-data');
  const click = (label: string) => area.getByRole('button', { name: label, exact: true }).click();
  const picker = area.getByLabel('选择数据表');
  await click('新建数据库');
  const dialog = page.getByRole('dialog', { name: '数据库名称' });
  const existing = state.data.databases.at(-1)!.name;
  await dialog.getByLabel('名称').fill(existing);
  await dialog.getByRole('button', { name: '确定' }).click();
  await expect(dialog.getByRole('alert')).toContainText('名称已使用');
  await expect(dialog.getByLabel('名称')).toHaveValue(existing);
  await dialog.getByRole('button', { name: '取消' }).click();
  await click('录入记录');
  await area.getByLabel('物品', { exact: true }).fill('草稿');
  page.once('dialog', (d) => d.dismiss());
  await picker.selectOption(b.id);
  await expect(picker).toHaveValue(a.id);
  await expect(area.getByLabel('物品', { exact: true })).toHaveValue('草稿');
  await click('取消录入');
  await picker.selectOption(b.id);
  await expect(area).toContainText('切换后才可读取');
  await picker.selectOption(a.id);
  await click('批量编辑与查重');
  const batch = page.getByRole('dialog', { name: '批量编辑与查重' });
  await batch.getByRole('button', { name: /只看重复项/ }).click();
  await batch.getByLabel('填写字段').selectOption(tag.id);
  await batch.getByLabel('统一填写为').fill('复查');
  await click('全选当前结果');
  await click('预览修改');
  await expect(batch).toContainText('修改 2 条');
  expect(await batch.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await click('确认修改 2 条');
  await expect
    .poll(async () => {
      const selected = (await snapshot()).data.databases.find((d) => d.id === id)!;
      return selected.tables[0].rows.map((r) => r.cells[tag.id]);
    })
    .toEqual(['复查', '复查', '原内容']);
});

test('个人工具核对最新字段，显式保存、批量填写，授权结构变化不丢草稿', async ({ page }) => {
  const { snapshot, send } = await setup(page);
  const state = await snapshot(),
    id = randomUUID(),
    path = '/api/studio/tools/' + id;
  await send('/api/studio/tools', {
    scope: state.scope,
    id,
    studioVersion: state.version,
    plan: presets[0].make(),
  });
  const read = async (): Promise<ToolData> => (await page.request.get(path)).json();
  const tool = await read(),
    row = randomUUID();
  const values = Object.fromEntries(
    tool.fields.map((f, i) => [f.id, ['午餐', '12.5', '支出', '餐饮', '2026-12-01', ''][i]]),
  );
  const money = tool.fields[1].id;
  const identity = { id: row, scope: tool.scope, version: tool.version };
  await send(path + '/records', {
    ...identity,
    action: 'create',
    studioVersion: tool.studioVersion,
    values,
  });
  await page.goto('/?view=apps&app=light-apps&run=' + id);
  const click = (label: string) => page.getByRole('button', { name: label, exact: true }).click();
  await click('编辑');
  const dialog = page.getByRole('dialog', { name: '编辑记录' });
  await dialog.getByLabel('金额').fill('18');
  const live = await read();
  await send(path + '/records', {
    ...identity,
    action: 'update',
    studioVersion: live.studioVersion,
    values: { [money]: '32', [tool.fields[0].id]: '晚餐' },
  });
  await click('保存记录');
  await click('核对最新记录');
  await expect(dialog.getByLabel('事项')).toHaveValue('晚餐');
  await expect(dialog.getByLabel('金额')).toHaveValue('18');
  await expect(dialog.getByRole('button', { name: '保存记录' })).toBeDisabled();
  await click('保留本页');
  expect((await read()).rows[0].cells[money]).toBe('32');
  await click('保存记录');
  await expect(dialog).toHaveCount(0);
  expect((await read()).rows[0].cells[money]).toBe('18');
  await click('批量编辑与查重');
  const batch = page.getByRole('dialog', { name: '批量编辑与查重' });
  await batch.getByLabel('填写字段').selectOption(money);
  await batch.getByLabel('统一填写为').fill('25');
  await click('全选当前结果');
  await click('预览修改');
  await click('确认修改 1 条');
  await expect(batch).toHaveCount(0);
  expect((await read()).rows[0].cells[money]).toBe('25');
  await click('编辑');
  await dialog.getByLabel('金额').fill('33');
  const changed = await snapshot();
  changed.data.databases.find((d) => d.id === tool.database)!.tables[0].fields[0].name = '用途说明';
  await send('/api/studio', changed);
  await click('保存记录');
  await click('核对最新记录');
  await expect(dialog.getByRole('alert')).toContainText('保留');
  await expect(dialog.getByLabel('金额')).toHaveValue('33');
  await expect(dialog.getByRole('button', { name: '保存记录' })).toHaveCount(0);
  page.once('dialog', (d) => d.accept());
  await dialog.getByRole('button', { name: '取消' }).click();
});
