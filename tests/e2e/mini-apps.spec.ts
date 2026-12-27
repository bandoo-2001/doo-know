import { openStudio, expectStudio } from '../support/studio-navigation';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import type { StudioSnapshot } from '../../shared/studio';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function state(page: Page) {
  const response = await page.request.get('/api/studio');
  expect(response.status()).toBe(200);
  return response.json() as Promise<StudioSnapshot>;
}
test('Mini 数据库保留小数、公式和日期，视图可跨刷新使用', async ({ page }) => {
  const app = await openStudio(page, 'Mini 数据库');
  const name = '数据录入-' + randomUUID().slice(0, 8);
  const click = async (title: string) =>
    app.getByRole('button', { name: title, exact: true }).click();
  const synced = () => expect(app.getByText('已同步', { exact: true })).toBeVisible();
  await click('新建数据库');
  await page.getByRole('dialog', { name: '数据库名称' }).getByLabel('名称', {exact:true}).fill(name);
  await page.getByRole('dialog', { name: '数据库名称' }).getByRole('button', {name:'确定'}).click();
  await synced();
  await app.locator('summary', { hasText: '字段与导入导出' }).click();
  async function field(title: string, kind: string, options?: string) {
    await app.getByLabel('字段名', { exact: true }).fill(title);
    await app.getByLabel('字段类型', { exact: true }).selectOption({ label: kind });
    if (options)
      await app
        .getByLabel(kind === '枚举' ? '枚举选项' : '计算公式', { exact: true })
        .fill(options);
    await click('添加字段');
    await synced();
    await expect(app.getByRole('button', { name: '编辑字段 ' + title, exact: true })).toBeVisible();
  }
  await field('数量', '数字');
  await field('单价', '数字');
  await field('金额', '公式', '乘(数量,单价)');
  await field('交付日', '日期');
  await field('阶段', '枚举', '准备,完成');
  await click('录入记录');
  for (const [key, value] of Object.entries({
    名称: '传感器',
    数量: '2',
    单价: '3.35',
    交付日: '2028-02-29',
  })) {
    await app.getByLabel(key, { exact: true }).fill(value);
  }
  await app.getByLabel('阶段', { exact: true }).selectOption({ label: '准备' });
  await click('保存记录');
  await synced();
  await app.getByLabel('展示形式').selectOption({ label: '表格' });
  await expect(app.locator('.mini-grid tbody').getByText('6.7', { exact: true })).toBeVisible();
  const readDb = async () =>
    (await state(page)).data.databases.find((d) => d.name === name)!.tables[0];
  const stored = await readDb();
  expect(stored.rows[0].cells[stored.fields[1].id]).toBe('2');
  expect(stored.rows[0].cells[stored.fields[2].id]).toBe('3.35');
  await app.getByLabel('展示形式').selectOption({ label: '日历' });
  await app.getByRole('button', { name: '2028-02-29 · 1 条' }).click();
  await expect(app.getByRole('heading', { name: '传感器' })).toBeVisible();
  await app.getByLabel('展示形式').selectOption({ label: '看板' });
  await expect(app.getByRole('heading', { name: '准备 · 1' })).toBeVisible();
  await expect(app.getByRole('heading', { name: '完成 · 0' })).toBeVisible();
  await click('保存当前视图');
  await page.getByRole('dialog', { name: '保存视图名称' }).getByLabel('名称', {exact:true}).fill('交付进度');
  await page.getByRole('dialog', { name: '保存视图名称' }).getByRole('button', {name:'确定'}).click();
  await synced();
  await expect(page).toHaveURL((url) =>
    /^[a-f0-9]{64}$/.test(url.searchParams.get('savedView') || ''),
  );
  const bookmark = new URL(page.url()).searchParams;
  expect(bookmark.get('table')).toBe(stored.id);
  expect(bookmark.get('database')).toBeTruthy();
  await page.reload();
  await expectStudio(page, 'Mini 数据库');
  await expect(app.getByLabel('选择数据库', { exact: true })).toHaveValue(
    bookmark.get('database')!,
  );
  await expect(app.getByLabel('选择数据表', { exact: true })).toHaveValue(stored.id);
  await expect(app.getByRole('button', { name: '交付进度', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(new URL(page.url()).searchParams.get('savedView')).toBe(bookmark.get('savedView'));
  await expect(app.getByLabel('展示形式')).toHaveValue('看板');
  await expect(app.getByRole('heading', { name: '传感器' })).toBeVisible();
});
test('沙箱只能提交候选数据，主页面确认前不入表，流程先试运行再批准', async ({ page }) => {
  const app = await openStudio(page, '轻应用');
  const title = '试填-' + randomUUID().slice(0, 8);
  const click = async (label: string) =>
    app.getByRole('button', { name: label, exact: true }).click();
  const rows = async () =>
    (await state(page)).data.databases.find((d) => d.name === title)?.tables[0].rows;
  const html = `<button onclick="parent.postMessage({type:'dooknow-form',values:{'事项':'审核记录'}},'*')">提交提案</button>`;
  await app.locator('summary', { hasText: 'AI 设计轻应用' }).click();
  await app.getByPlaceholder('粘贴 JSON').fill(
    JSON.stringify({
      title,
      fields: ['事项'],
      html,
      rule: { field: '事项', operator: '非空', contains: '', steps: ['通知'] },
    }),
  );
  await click('预览生成方案');
  await expect(app.getByText('确认创建私有草稿')).toBeVisible();
  expect(await rows()).toBeUndefined();
  await click('确认创建私有草稿');
  await expect(app.getByText('已同步', { exact: true })).toBeVisible();
  await expect(app.getByLabel('公开标准表单')).not.toBeChecked();
  await expect(app.getByLabel('允许 Webhook 新增记录')).not.toBeChecked();
  await expect(app.getByLabel('允许沙箱提交待确认草稿')).not.toBeChecked();
  await app.locator('summary', { hasText: '预览表单与试运行' }).click();
  await app.getByRole('textbox', { name: /事项/ }).fill('只试填');
  await click('试运行');
  await expect(app.getByText('试运行通过 · 入表 → 通知')).toBeVisible();
  expect(await rows()).toHaveLength(0);
  await app.getByLabel('允许沙箱提交待确认草稿').check();
  page.once('dialog', (d) => d.accept());
  await click('保存应用与授权');
  await expect(app.getByText('应用已保存', { exact: true })).toBeVisible();
  await app.locator('summary', { hasText: '自定义页面' }).click();
  page.once('dialog', (d) => d.accept());
  await click('运行预览');
  const frame = page.frameLocator('iframe[title="轻应用预览"]');
  await expect(frame.getByRole('button', { name: '提交提案' })).toBeVisible();
  await page.evaluate(() =>
    window.postMessage({ type: 'dooknow-form', values: { 事项: '未授权来源' } }, '*'),
  );
  await expect(app.getByText('核对页面提交的草稿')).toHaveCount(0);
  await frame.getByRole('button', { name: '提交提案' }).click();
  await expect(app.getByText('事项 · 审核记录')).toBeVisible();
  expect(await rows()).toHaveLength(0);
  page.once('dialog', (d) => d.accept());
  await click('核对并新增此记录');
  await expect.poll(async () => (await rows())?.length).toBe(1);
  await expect(app.getByText('已同步', { exact: true })).toBeVisible();
  const event = app
    .locator('div.line', { has: page.getByText(title, { exact: true }) })
    .filter({ hasText: '处理 通知' })
    .first();
  await expect(event).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await event.getByRole('button', { name: '处理 通知' }).click();
  await expect(app.getByText('已处理「通知」')).toBeVisible();
  expect(await rows()).toHaveLength(1);
});

test('导入逐行校验，CSV 预览、确认追加和 Excel 往返都保持标题与小数', async ({ page }) => {
  const app = await openStudio(page, 'Mini 数据库');
  const title = '数据交换-' + randomUUID().slice(0, 8);
  const click = (label: string) => app.getByRole('button', { name: label, exact: true }).click();
  const currentRows = async () =>
    (await state(page)).data.databases.find((d) => d.name === title)!.tables[0].rows;
  await click('新建数据库');
  await page.getByRole('dialog', { name: '数据库名称' }).getByLabel('名称', {exact:true}).fill(title);
  await page.getByRole('dialog', { name: '数据库名称' }).getByRole('button', {name:'确定'}).click();
  await expect(app.getByText('已同步', { exact: true })).toBeVisible();
  await app.locator('summary', { hasText: '字段与导入导出' }).click();
  await app.getByLabel('字段名', { exact: true }).fill('成本');
  await app.getByLabel('字段类型').selectOption({ label: '数字' });
  await click('添加字段');
  await expect(app.getByText('已同步', { exact: true })).toBeVisible();
  const uploader = app.locator('input[type="file"]');
  const csv = (rows: string) =>
    uploader.setInputFiles({
      name: '数据.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('名称,成本\r\n' + rows),
    });
  await csv('开会,3.5\r\n出差,格式错误');
  await expect(app.getByText(/第 3 行 · 成本/)).toBeVisible();
  expect(await currentRows()).toHaveLength(0);
  await csv('开会,3.5\r\n出差,-2');
  await expect(app.getByText('成本 · 数字', { exact: true }).last()).toBeVisible();
  await expect(app.getByText(/即将追加 2 条/)).toBeVisible();
  expect(await currentRows()).toHaveLength(0);
  await click('追加 2 行');
  await expect.poll(async () => (await currentRows()).length).toBe(2);
  const pending = page.waitForEvent('download');
  await click('导出 xlsx');
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
  const bytes = await readFile((await download.path())!);
  await uploader.setInputFiles({
    name: '成本.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: bytes,
  });
  await expect(app.getByText(/即将追加 2 条/)).toBeVisible();
  await click('追加 2 行');
  await expect.poll(async () => (await currentRows()).length).toBe(4);
  const rows = await currentRows();
  expect(rows[2].cells).toEqual(rows[0].cells);
  expect(rows[3].cells).toEqual(rows[1].cells);
  expect(rows[2].id).not.toBe(rows[0].id);
});
