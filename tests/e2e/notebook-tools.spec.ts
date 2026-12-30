import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, expect } from '../support/browser-test';
import { showSidebar } from '../support/settings-navigation';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('首页按需显示今日待办，收集箱只加载未分配清单的任务', async ({ page }, info) => {
  const states: URL[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/to-doo/state') states.push(url);
  });
  await page.goto('/');
  const home = page.locator('.notebook-home');
  await expect(home).toBeVisible();
  await expect(home.getByText(/今日待办/)).toHaveCount(0);
  expect(states.filter((url) => url.searchParams.get('view') === 'overview')).toHaveLength(0);
  await showSidebar(page);
  await page.getByRole('button', { name: '笔记本视图' }).click();
  await page.getByRole('button', { name: '统一收集箱', exact: true }).click();
  await expect(page.locator('.studio-head .status')).toHaveText('已同步');
  expect(
    states.some(
      (url) =>
        url.searchParams.get('listIds') === 'inbox' && url.searchParams.get('kind') === 'task',
    ),
  ).toBe(true);
  await page.getByRole('button', { name: '返回笔记' }).click();
  await expect(home).toBeVisible();
  await page.goto('/?view=settings&section=editor');
  await page.getByRole('switch', { name: '首页显示今日待办' }).click();
  await page.getByRole('button', { name: '保存偏好' }).click();
  await page.goto('/');
  const today = home.getByRole('button', { name: /今日待办.*项/ });
  await expect(today).toBeVisible();
  const action = await today.boundingBox();
  const assistant = await home.locator('.ai-home-form').boundingBox();
  expect(action!.y + action!.height).toBeLessThanOrEqual(assistant!.y);
  await page.screenshot({
    path: info.outputPath('home.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await today.click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('app') === 'to-doo' && url.searchParams.get('taskFilter') === 'today',
  );
});

test('最近访问按打开顺序返回原笔记和任务', async ({ page, baseURL }) => {
  const token = (await (await page.request.get('/api/security/csrf')).json()).token;
  const headers = { origin: baseURL!, 'x-csrf-token': token };
  const title = '访问测试-' + randomUUID().slice(0, 6);
  const task = await page.request.post('/api/to-doo/commands', {
    headers,
    data: { requestId: randomUUID(), action: 'create_task', payload: { title } },
  });
  expect(task.ok()).toBe(true);
  const id = (await task.json()).ids[0];
  const note = await page.request.post('/api/notes', {
    headers,
    data: {
      requestId: randomUUID(),
      fileName: title + '.md',
      folderPath: '00-Inbox',
      content: '# 最近访问',
    },
  });
  expect(note.ok()).toBe(true);
  const source = (await note.json()).id;
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&task=' + id);
  await expect(page.locator('.todo-main')).toBeVisible();
  await page.goto('/?note=' + source);
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          Object.keys(localStorage).some(
            (key) =>
              key.startsWith('dooknow.visits:') &&
              localStorage.getItem(key)?.includes('note:' + id),
          ),
        source,
      ),
    )
    .toBe(true);
  await page.goto('/');
  const home = page.locator('.notebook-home');
  await home.getByRole('button', { name: '最近访问' }).click();
  await expect(home.locator('.home-note-row strong')).toHaveText([title + '.md', title]);
  expect(await home.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await home.getByRole('button', { name: /To Doo/ }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('task') === id);
});

test('旧入口已清除，文件检查和发布管理各有唯一归属', async ({ page }, info) => {
  await page.goto('/?view=apps');
  const catalog = page.locator('.navigation-tools');
  for (const name of ['知识图谱', '知识助手', '分享与发布'])
    await expect(catalog.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(catalog).not.toContainText(/工作台|资料中心/);
  await page.screenshot({
    path: info.outputPath('apps.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await page.goto('/?view=settings&section=library&libraryTab=audit');
  const tabs = page.getByRole('tablist', { name: '知识库管理选项' });
  await expect(tabs.getByRole('tab')).toHaveText(['资料管理', '存储与整理', '文件检查']);
  await expect(page.getByRole('button', { name: '检查引用、索引与附件' })).toBeVisible();
  await page.screenshot({
    path: info.outputPath('audit.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await tabs.getByRole('tab', { name: '存储与整理' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('libraryTab') === 'storage');
  await page.goBack();
  await expect(tabs.getByRole('tab', { name: '文件检查' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goto('/');
  await showSidebar(page);
  await page.getByRole('button', { name: '创建与导入', exact: true }).click();
  await expect(page.getByRole('button', { name: '已发布目录' })).toHaveCount(0);
});

test('文件检查可识别图片并返回，整理回执丢失时取消离开保留原请求', async ({ page }) => {
  const path = '资料/扫描件.png';
  const file = { path, size: 81, hash: 'a'.repeat(64), date: new Date().toISOString(), refs: [] };
  await page.route('**/api/library-files/audit', (route) =>
    route.fulfill({ json: { files: [file], issues: [], scanned: 1, partial: false } }),
  );
  await page.route('**/api/library-files/download?*', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    }),
  );
  await page.route('**/api/studio/ocr', (route) => route.fulfill({ json: { text: '图片内容' } }));
  await page.goto('/?view=settings&section=library&libraryTab=audit');
  const inspect = page.getByRole('button', { name: '检查引用、索引与附件' });
  await inspect.click();
  await page.getByRole('button', { name: '识别文字' }).click();
  await expect(page.locator('.media-room textarea')).toHaveValue('图片内容');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '返回文件检查' }).click();
  await expect(page.getByRole('tab', { name: '文件检查' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await inspect.click();
  const calls: string[] = [];
  await page.route('**/api/library-files/move', async (route) => {
    calls.push(route.request().postDataJSON().requestId);
    if (calls.length === 1) await route.abort();
    else await route.fulfill({ json: { path: '资料/已核对-扫描件.png' } });
  });
  await page.getByRole('checkbox', { name: path }).check();
  await page.getByPlaceholder('文件名前缀').fill('已核对-');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '批量移动或加前缀' }).click();
  const retry = page.getByRole('button', { name: '按原请求核对 1 项' });
  await expect(retry).toBeEnabled();
  page.once('dialog', (d) => d.dismiss());
  await page.locator('.settings-page-heading').getByRole('button', { name: '返回笔记' }).click();
  await expect(retry).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await retry.click();
  await expect(retry).toBeHidden();
  expect(calls).toHaveLength(2);
  expect(calls[1]).toBe(calls[0]);
});
