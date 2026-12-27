import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { type Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { openStudio } from '../support/studio-navigation';
import type { StudioSnapshot } from '../../shared/studio';
import { newField, newTable } from '../../apps/web/studio/mini';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function auth(page: Page) {
  const token = await page.request.get('/api/security/csrf');
  return { origin: new URL(token.url()).origin, 'x-csrf-token': (await token.json()).token };
}
async function get(page: Page): Promise<StudioSnapshot> {
  return (await page.request.get('/api/studio')).json();
}

test('收集箱重新核对目录时保留搜索、输入和仍存在的选择', async ({ page }) => {
  const area = await openStudio(page, '统一收集箱'),
    headers = await auth(page),
    name = '跨页-' + randomUUID().slice(0, 6);
  async function external(suffix: string) {
    const response = await page.request.post('/api/notes', {
      headers,
      data: {
        folderPath: '00-Inbox',
        fileName: name + suffix + '.md',
        content: '外部内容',
        requestId: randomUUID(),
      },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).id as string;
  }
  const first = await external('甲');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const check = area.getByLabel('选择 ' + name + '甲.md', { exact: true });
  await check.check();
  await area.getByLabel('搜索收集箱').fill(name);
  await area.getByLabel('想法正文').fill('在编辑中');
  await external('乙');
  await area.locator('.studio-refresh').click();
  await expect(area.getByLabel('选择 ' + name + '乙.md', { exact: true })).toBeVisible();
  await expect(check).toBeChecked();
  await expect(area.getByLabel('搜索收集箱')).toHaveValue(name);
  await expect(area.getByLabel('想法正文')).toHaveValue('在编辑中');
  await page.route('**/api/tree', async (route) => {
    const r = await route.fetch({
      headers: { ...route.request().headers(), 'if-none-match': 'changed' },
    });
    const data = await r.json();
    const folder = data.find((item: { path: string }) => item.path === '00-Inbox');
    folder.children = folder.children.filter((item: { id: string }) => item.id !== first);
    await route.fulfill({ json: data });
  });
  await area.locator('.studio-refresh').click();
  await expect(area.getByText(/已移出收集箱/)).toBeVisible();
  await expect(check).toHaveCount(0);
  await expect(area.getByLabel('想法正文')).toHaveValue('在编辑中');
});
test('多来源摘录分类留存，筛选、引用与生成笔记', async ({ page }) => {
  const headers = await auth(page),
    id = randomUUID(),
    name = '摘录专题' + id.slice(0, 6);
  const first = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: name + '.md',
      content: '原文第一行\n本周变化',
      requestId: randomUUID(),
    },
  });
  const note = await first.json();
  const state = await get(page);
  state.data.projects.push({ id, name, notes: [note.id], files: [], tasks: [], journal: [] });
  state.data.reading.unshift(
    {
      id: randomUUID(),
      name: name + '笔记',
      source: note.id,
      progress: 0,
      quotes: [{ text: '本周变化', line: 2, comment: '需核对', sourceVersion: 'old' }],
    },
    {
      id: randomUUID(),
      name: name + '网页',
      source: 'https://example.invalid/' + id,
      progress: 0,
      quotes: [{ text: '网页摘录', line: 0, comment: '观点' }],
    },
  );
  expect((await page.request.put('/api/studio', { headers, data: state })).ok()).toBe(true);
  const area = await openStudio(page, '阅读中心');
  await button(page, '摘录库').click();
  const lib = area.getByLabel('跨资料摘录库');
  await lib.getByLabel('检索全部摘录').fill(name);
  await expect(lib.locator('.quote-entry')).toHaveCount(2);
  await expect(lib.getByText(/原文已变化/)).toBeVisible();
  await lib.locator('.quote-entry').last().getByRole('button', { name: '整理标签和项目' }).click();
  await lib.getByLabel('整理标签').fill('例子, 阅读');
  await lib.getByLabel('关联摘录项目').selectOption(id);
  await button(page, '保存分类').click();
  await expect(area.locator('.studio-head .status')).toHaveText('已同步');
  expect((await get(page)).data.reading[1].quotes[0].tags).toEqual(['例子', '阅读']);
  await lib.getByLabel('摘录项目', { exact: true }).selectOption(id);
  await lib.getByLabel('摘录标签', { exact: true }).selectOption('例子');
  await expect(lib.locator('.quote-entry')).toHaveCount(1);
  await lib.getByLabel('摘录标签', { exact: true }).selectOption('');
  await button(page, '仅选当前显示').click();
  await button(page, '生成摘录笔记').click();
  const dialog = page.getByRole('dialog', { name: '保存摘录笔记' });
  await expect(dialog).toContainText('网页摘录');
  const response = page.waitForResponse((r) => r.url().endsWith('/api/web-capture/save'));
  await dialog.getByRole('button', { name: '保存到收集箱' }).click();
  const created = await response;
  expect(created.ok()).toBe(true);
  const article = await (await page.request.get('/api/notes/' + (await created.json()).id)).json();
  expect(article.content).toContain('本周变化');
  expect(article.content).toContain('第 2 行');
  expect(article.content).toContain('https://example.invalid/' + id);
  expect(article.content).toContain('#例子');
});
test('已推迟的版本可以从关于页检查并重新显示', async ({ page }) => {
  await page.route('**/healthz', (r) =>
    r.fulfill({ json: { phase: 'ready', version: '2.0', maintenance: false } }),
  );
  await page.route('**/app-version.json', (r) =>
    r.fulfill({ json: { release: '2.0', build: 'b'.repeat(16), shell: 'c'.repeat(20) } }),
  );
  await page.route('**/?view=settings&section=about', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: (await response.text()).replace(
        '</head>',
        '<meta name="dooknow-build" content="aaaaaaaaaaaaaaaa"></head>',
      ),
    });
  });
  await page.goto('/?view=settings&section=about');
  await button(page, '稍后刷新').click();
  await button(page, '检查更新').click();
  await expect(page.getByText(/启动资源已就绪/)).toBeVisible();
  await expect(button(page, '刷新到新版本')).toHaveCount(0);
  await button(page, '重新显示更新提醒').click();
  await expect(button(page, '刷新到新版本')).toBeVisible();
});
test('大表修改断网后，只暂存增量并可刷新恢复', async ({ page }) => {
  const headers = await auth(page),
    prev = await get(page);
  const id = randomUUID(),
    n = newField('条目名'),
    memo = newField('备注'),
    t = newTable('压力样例', [n, memo]);
  t.rows = Array.from({ length: 500 }, (_, i) => ({
    id: randomUUID(),
    cells: { [n.id]: '条目' + i, [memo.id]: 'Z'.repeat(12000) },
  }));
  const payload = {
    ...prev,
    data: { ...prev.data, databases: [...prev.data.databases, { id, name: '大表', tables: [t] }] },
  };
  expect((await page.request.put('/api/studio', { headers, data: payload })).ok()).toBe(true);
  try {
    await page.goto('/?view=apps&app=database&database=' + id + '&table=' + t.id);
    await button(page, '录入记录').click();
    await page.getByLabel('条目名', { exact: true }).fill('未提交小修改');
    await page.route('**/api/studio', (r) =>
      r.request().method() === 'PUT' ? r.abort() : r.continue(),
    );
    await button(page, '保存记录').click();
    const problem = page.locator('.studio-recovery');
    await expect(problem).toContainText('本页已暂存');
    const raw = await page.evaluate(
      (scope) => sessionStorage.getItem('dooknow.studio.pending.v1:' + scope),
      prev.scope,
    );
    expect(raw).toContain('未提交小修改');
    expect(raw!.length).toBeLessThan(64000);
    page.once('dialog', (d) => d.accept());
    await page.reload();
    await expect(problem).toContainText('已恢复当前标签页');
    await page.unroute('**/api/studio');
    await button(page, '重试保存').click();
    await expect(problem).not.toBeVisible();
    const rows = (await get(page)).data.databases.find((x) => x.id === id)!.tables[0].rows;
    expect(rows).toHaveLength(501);
    expect(rows.filter((r) => r.cells[n.id] === '未提交小修改')).toHaveLength(1);
  } finally {
    const data = await get(page);
    data.data.databases = data.data.databases.filter((db) => db.id !== id);
    await page.request.put('/api/studio', { headers, data });
  }
});
