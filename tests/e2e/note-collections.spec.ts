import { test, expect } from '../support/browser-test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { showMainMenu, showSidebar, closeSidebar } from '../support/settings-navigation';
import { expandFolderPath } from '../support/notebook-tree';

test.use({ sourceEditorPreference: true });

test('recent edits update from external writes and favorite controls stay in sync after reload', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.goto('/');
  // App establishes its CSRF cookie before mounting. Seed only after that exchange settles.
  await expect(page.locator('.workspace')).toBeVisible();
  const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
  const headers = { origin: 'http://127.0.0.1:4179', 'x-csrf-token': csrf };
  const name = `collection-${crypto.randomUUID()}.md`;
  const response = await page.request.post('/api/notes', {
    headers,
    data: { folderPath: '00-Inbox', fileName: name, content: '# Collection test' },
  });
  expect(response.status()).toBe(201);
  const n = await response.json();
  await page.reload();
  async function recent() {
    await showMainMenu(page);
    await page.locator('.sidebar-footer').getByRole('button', { name: '最近', exact: true }).click();
  }
  const list = page.getByRole('list', { name: '最近笔记卡片' });
  const first = list.locator('.collection-card-open').first();
  const open = (file: string) => list.getByRole('button', { name: `打开 ${file}`, exact: true }).click();
  await recent();
  await expect(page.locator('#notebook-navigation .tree-level')).toBeAttached();
  await expect(page.locator('#notebook-navigation .note-collection')).toHaveCount(0);
  await expect(first).toHaveAttribute('aria-label', `打开 ${name}`);
  await open(name);
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.locator('.note-header').getByRole('button', { name: '收藏', exact: true }).click();
  await expect(
    page.locator('.note-header').getByRole('button', { name: '取消收藏', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await showMainMenu(page);
  await page
    .getByRole('navigation', { name: '工作区', exact: true })
    .getByRole('button', { name: '收藏', exact: true })
    .click();
  const favorites = page.getByRole('region', { name: '收藏笔记' });
  await expect(
    favorites.getByRole('button', { name: `打开 ${name}`, exact: true }),
  ).toBeVisible();
  await page.reload();
  await favorites.getByRole('button', { name: `打开 ${name}`, exact: true }).click();
  await expect(
    page.locator('.note-header').getByRole('button', { name: '取消收藏', exact: true }),
  ).toBeVisible();
  await showMainMenu(page);
  await page
    .getByRole('navigation', { name: '工作区', exact: true })
    .getByRole('button', { name: '笔记', exact: true })
    .click();
  await showSidebar(page);
  await expandFolderPath(page, '00-Inbox');
  const row = page
    .locator('.tree-row')
    .filter({ has: page.getByTitle(n.relativePath, { exact: true }) });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '取消收藏', exact: true }).click();
  await closeSidebar(page);
  await expect(
    page.locator('.note-header').getByRole('button', { name: '收藏', exact: true }),
  ).toHaveAttribute('aria-pressed', 'false');
  await recent();
  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const external = `external-${crypto.randomUUID()}.md`;
  await writeFile(join(config.knowledgeRoot, '00-Inbox', external), '# External edit');
  await expect(first).toHaveAttribute('aria-label', `打开 ${external}`, { timeout: 20000 });
  await open(external);
  await expect(page.locator('.cm-content')).toContainText('External edit');
  await recent();
  // Reading an older note must leave the newer external write at the top.
  await expect(first).toHaveAttribute('aria-label', `打开 ${external}`);
  await open(name);
  await recent();
  await expect(first).toHaveAttribute('aria-label', `打开 ${external}`);
  await writeFile(join(config.knowledgeRoot, n.relativePath), '# Updated existing note externally');
  await expect(first).toHaveAttribute('aria-label', `打开 ${name}`, {
    timeout: 20000,
  });
});

test('a late directory refresh cannot undo a successful favorite change', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.goto('/');
  await expect(page.locator('.workspace')).toBeVisible();
  const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
  const response = await page.request.post('/api/notes', {
    headers: { origin: 'http://127.0.0.1:4179', 'x-csrf-token': csrf },
    data: {
      folderPath: '00-Inbox',
      fileName: `late-refresh-${crypto.randomUUID()}.md`,
      content: '# Race',
    },
  });
  expect(response.status()).toBe(201);
  const n = await response.json();
  await page.goto('/?note=' + n.id);
  await expect(page.locator('.cm-content')).toBeVisible();
  let release!: () => void, captured!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    captured = resolve;
  });
  await page.route(
    '**/api/tree',
    async (route) => {
      const upstream = await route.fetch();
      captured();
      await hold;
      await route.fulfill({ response: upstream });
    },
    { times: 1 },
  );
  await showSidebar(page);
  await page.getByRole('button', { name: '刷新目录', exact: true }).click();
  await ready;
  await closeSidebar(page);
  const unfavorite = page
    .locator('.note-header')
    .getByRole('button', { name: '取消收藏', exact: true });
  await page.locator('.note-header').getByRole('button', { name: '收藏', exact: true }).click();
  await expect(unfavorite).toHaveAttribute('aria-pressed', 'true');
  const refreshed = page.waitForResponse('**/api/tree');
  release();
  await refreshed;
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await expect(unfavorite).toHaveAttribute('aria-pressed', 'true');
});
