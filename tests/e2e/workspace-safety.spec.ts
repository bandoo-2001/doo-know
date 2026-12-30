import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { openStudio } from '../support/studio-navigation';
import { studioChanges } from '../../shared/studio-changes';
import type { StudioSnapshot } from '../../shared/studio';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function auth(page: Page) {
  const csrf = await page.request.get('/api/security/csrf');
  return { origin: new URL(csrf.url()).origin, 'x-csrf-token': (await csrf.json()).token };
}
function button(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true });
}
test('两个长日志冲突可分别解决并保留尾部修改', async ({ page }) => {
  const headers = await auth(page);
  const get = async (): Promise<StudioSnapshot> => (await page.request.get('/api/studio')).json();
  const base = await get(),
    id = randomUUID(),
    prefix = '工作记录'.repeat(65);
  base.data.projects.push({
    id,
    name: '合并测试' + id.slice(0, 6),
    tasks: [],
    notes: [],
    files: [],
    journal: [
      { at: '2026-01-02T10:00:00.000Z', text: prefix + '开头' },
      { at: '2026-01-01T10:00:00.000Z', text: prefix + '原文' },
    ],
  });
  expect((await page.request.put('/api/studio', { headers, data: base })).ok()).toBe(true);
  const original = await get(),
    local = structuredClone(original),
    remote = structuredClone(original);
  local.data.projects.at(-1)!.journal.forEach((j) => (j.text = prefix + '本地调整'));
  remote.data.projects.at(-1)!.journal.forEach((j) => (j.text = prefix + '远端更新'));
  expect((await page.request.put('/api/studio', { headers, data: remote })).ok()).toBe(true);
  await page.addInitScript(
    ({ scope, draft }) => sessionStorage.setItem('dooknow.studio.pending.v1:' + scope, draft),
    {
      scope: original.scope,
      draft: JSON.stringify({
        version: original.version,
        baseline: original.data,
        changes: studioChanges(original.data, local.data),
      }),
    },
  );
  await page.goto('/?view=apps&app=projects&project=' + id);
  const items = page.locator('.conflict-records article');
  await expect(items).toHaveCount(2);
  await expect(items.first().locator('mark')).toHaveText(['本地调整', '远端更新']);
  await items.first().getByRole('button', { name: '此项用服务器' }).click();
  await items.last().getByRole('button', { name: '手动合并' }).click();
  await items
    .last()
    .getByLabel('合并预览')
    .fill(prefix + '手动编辑');
  await items.last().getByRole('button', { name: '此项用服务器' }).click();
  await items.first().getByRole('button', { name: '此项用本地' }).click();
  await items.first().getByRole('button', { name: '此项用服务器' }).click();
  await items.last().getByRole('button', { name: '手动合并' }).click();
  await expect(items.last().getByLabel('合并预览')).toHaveValue(prefix + '手动编辑');
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await items.first().getByRole('button', { name: '此项用服务器' }).click();
  await items.last().getByRole('button', { name: '手动合并' }).click();
  await expect(items.last().getByLabel('合并预览')).toHaveValue(prefix + '手动编辑');
  page.once('dialog', (d) => d.accept());
  await button(page, '提交选定结果').click();
  await expect(items).toHaveCount(0);
  await expect(page.locator('.studio-head .status')).toHaveText('已同步');
  expect((await get()).data.projects.at(-1)!.journal.map((j) => j.text)).toEqual([
    prefix + '远端更新',
    prefix + '手动编辑',
  ]);
});
test('未保存想法可恢复，跨页任务变化不打断输入，丢失回执沿用同一请求', async ({ page }) => {
  const headers = await auth(page),
    title = '待核对-' + randomUUID().slice(0, 6);
  const area = await openStudio(page, '统一收集箱');
  const body = area.getByLabel('想法正文');
  await body.fill('未提交文本');
  await area.getByLabel('想法标题').fill(title);
  const task = '另一窗口新增-' + title;
  const res = await page.request.post('/api/to-doo/commands', {
    headers,
    data: { requestId: randomUUID(), action: 'create_task', payload: { title: task } },
  });
  expect(res.ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(area.getByText(/其他页面有更新/)).toBeVisible();
  await expect(body).toHaveValue('未提交文本');
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await expect(area.getByText('已恢复本页草稿')).toBeVisible();
  await expect(body).toHaveValue('未提交文本');
  const requests: string[] = [];
  await page.route('**/api/web-capture/save', async (route) => {
    requests.push(route.request().postDataJSON().requestId);
    if (requests.length === 1) {
      const r = await route.fetch();
      expect(r.ok()).toBe(true);
      await route.abort();
    } else await route.continue();
  });
  await button(page, '保存想法').click();
  await expect(button(page, '核对原请求')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.reload();
  await button(page, '核对原请求').click();
  await expect(body).toHaveValue('');
  expect(requests).toEqual([requests[0], requests[0]]);
  await expect(area.locator('.inbox-title').filter({ hasText: title + '.md' })).toHaveCount(1);
  await button(page, '跨目录笔记').click();
  const follow = task + '-第二次';
  await page.request.post('/api/to-doo/commands', {
    headers,
    data: { requestId: randomUUID(), action: 'create_task', payload: { title: follow } },
  });
  await button(page, '统一收集箱').click();
  await expect(area.getByRole('button', { name: follow, exact: true })).toBeVisible();
});
test('离线笔记按段合并，原文再次变化时保持本机内容', async ({ page }) => {
  const headers = await auth(page);
  const r = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: randomUUID() + '.md',
      content: '原首行\n相同\n原尾行',
      requestId: randomUUID(),
    },
  });
  expect(r.ok()).toBe(true);
  const note = await r.json();
  const url = '/api/notes/' + note.id;
  async function edit(content: string) {
    const doc = await (await page.request.get(url)).json();
    const result = await page.request.put(url, {
      headers,
      data: { content, expectedModifiedAt: doc.modifiedAt, requestId: randomUUID() },
    });
    expect(result.ok()).toBe(true);
  }
  const area = await openStudio(page, '离线笔记');
  await area.getByPlaceholder(/独立离线口令/).fill('only-for-browser-test');
  await button(page, '创建离线笔记区').click();
  await area.getByLabel('选取离线笔记').selectOption(note.id);
  await button(page, '下载所选笔记').click();
  await expect(area.getByText('已加密保存到本机')).toBeVisible();
  await area.locator('.offline-row summary').click();
  const content = area.getByLabel(/^本机内容/);
  await content.fill('我写的首行\n相同\n原尾行');
  await edit('原首行\n相同\n服务器尾行');
  page.on('dialog', (d) => d.accept());
  await button(page, '核对并同步').click();
  await button(page, '对照服务器版本').click();
  await button(page, '采用本段服务器内容').last().click();
  await expect(content).toHaveValue('我写的首行\n相同\n服务器尾行');
  await edit('另一端的新版本');
  await button(page, '保留核对后的本机内容').click();
  await expect(area.getByText(/原文已再次变化/)).toBeVisible();
  await expect(content).toHaveValue('我写的首行\n相同\n服务器尾行');
  expect((await (await page.request.get(url)).json()).content).toBe('另一端的新版本');
});

test('更新提示不会在想法草稿未提交时重载，可以推迟到下次打开', async ({ page }) => {
  await page.route('**/healthz', (route) =>
    route.fulfill({
      json: { status: 'alive', phase: 'ready', maintenance: false, version: '2.0.0' },
    }),
  );
  await page.route('**/app-version.json', (route) =>
    route.fulfill({
      json: { build: 'b'.repeat(16), shell: 'c'.repeat(20), release: '2.0.0' },
    }),
  );
  await page.route('**/?view=apps&tool=inbox', async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      '</head>',
      '<meta name="dooknow-build" content="aaaaaaaaaaaaaaaa"></head>',
    );
    await route.fulfill({ response, body });
  });
  const area = await openStudio(page, '统一收集箱');
  const input = area.getByLabel('想法正文');
  await input.fill('未完成内容');
  await button(page, '刷新到新版本').click();
  await expect(page.getByText(/有未提交内容或打开的编辑窗口/)).toBeVisible();
  await expect(input).toHaveValue('未完成内容');
  await button(page, '稍后刷新').click();
  await expect(page.getByLabel('版本更新', { exact: true })).toHaveCount(0);
  await expect(input).toHaveValue('未完成内容');
});
