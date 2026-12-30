import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { showSidebar } from '../support/settings-navigation';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

async function features(page: Page, git: boolean, mcp: boolean) {
  await page.route('**/api/platform/features', (route) =>
    route.fulfill({
      json: Object.fromEntries(
        Object.entries({ git, mcp }).map(([id, enabled]) => [
          id,
          {
            id,
            state: enabled ? 'enabled' : 'disabled',
            desiredEnabled: enabled,
            configVersion: 0,
            config: {},
          },
        ]),
      ),
    }),
  );
}
async function expectTools(tools: Locator) {
  await expect(tools).toBeInViewport({ ratio: 1 });
  expect((await tools.boundingBox())!.height).toBeLessThanOrEqual(50);
  const entry = tools.getByRole('button');
  await expect(entry).toHaveCount(1);
  await expect(entry).toHaveAccessibleName('同步与提交');
  await expect(entry).toBeInViewport({ ratio: 1 });
  expect(await entry.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await tools.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
}

test('the notebook tools occupy one row across sidebar widths and short phone rotation', async ({
  page,
  isMobile,
}, info) => {
  await features(page, true, true);
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  await page.addInitScript((id) => {
    localStorage.setItem(
      'dooknow.app-shortcuts.v1:' + encodeURIComponent(id),
      JSON.stringify(['to-doo']),
    );
  }, user.id);
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1440, height: 876 });
  await page.goto('/');
  await showSidebar(page);
  const tools = page.locator('.sidebar-tools');
  await expect(page.locator('#notebook-navigation')).not.toContainText('MCP');
  await expectTools(tools);
  const nav = page.locator('.rail-notes-navigation');
  if (!isMobile) {
    await expect(nav.locator('button')).toHaveText([
      '笔记', '阅读', '项目', 'To Doo', '更多',
    ]);
    await expect(nav.getByRole('button', { name: '笔记', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const sidebar = page.getByRole('separator', { name: '调整侧栏宽度' });
    await sidebar.press('Home');
    await expectTools(tools);
    await sidebar.blur();
    await page.mouse.move(1, 1);
    await page.screenshot({
      path: info.outputPath('desktop.png'),
      animations: 'disabled',
      scale: 'css',
    });
    await sidebar.press('End');
    await expectTools(tools);
    await sidebar.press('Home');
    await nav.getByRole('button', { name: '更多', exact: true }).click();
    await page.locator('.navigation-tools').getByRole('button', {name:'我的收藏',exact:true}).click();
    await expect(page).toHaveURL(/view=favorites/);
  } else {
    await expect(page.locator('.workspace-tabbar > button')).toHaveText([
      '笔记',
      '阅读', '项目', 'To Doo',
      '更多',
    ]);
    await page.screenshot({
      path: info.outputPath('phone.png'),
      animations: 'disabled',
      scale: 'css',
    });
    await page.setViewportSize({ width: 568, height: 320 });
    await showSidebar(page);
    await expectTools(tools);
    expect(await page.locator('.tree-scroll').evaluate((el) => el.clientHeight)).toBeGreaterThan(
      32,
    );
    await page.screenshot({
      path: info.outputPath('landscape.png'),
      animations: 'disabled',
      scale: 'css',
    });
  }
});
test('without Git there is no tool row, including when MCP is enabled', async ({ page }) => {
  for (const mcp of [true, false]) {
    await page.unroute('**/api/platform/features');
    await features(page, false, mcp);
    const loaded = page.waitForResponse('**/api/platform/features');
    await page.goto('/');
    await loaded;
    await showSidebar(page);
    await expect(page.locator('.sidebar-tools')).toHaveCount(0);
    await expect(page.locator('#notebook-navigation')).not.toContainText('MCP');
  }
});

test('one Git entry preserves the local draft between tabs and never submits on navigation', async ({
  page,
  isMobile,
}, info) => {
  await features(page, true, false);
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1440, height: 876 });
  await page.route('**/api/platform/git/status', (route) =>
    route.fulfill({
      json: {
        repository: 'ready',
        branch: 'main',
        changes: 2,
        connection: null,
        discoveredRemotes: [],
        jobs: [],
      },
    }),
  );
  await page.route('**/api/platform/git/credentials', (route) =>
    route.fulfill({ json: { items: [] } }),
  );
  const writes: string[] = [];
  await page.route('**/api/platform/git/actions', (route) => {
    const action = route.request().postDataJSON().id;
    if (action !== 'git.status') writes.push(action);
    return route.fulfill({
      json: {
        repository: 'ready',
        branch: 'main',
        changes: [
          { path: '笔记.md', code: 'M' },
          { path: '资料.md', code: 'A' },
        ],
        pending: [],
      },
    });
  });
  await page.goto('/');
  await showSidebar(page);
  const trigger = page.getByRole('button', { name: '同步与提交' });
  await expect(trigger).toContainText('2 项变更');
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '同步与提交', exact: true });
  const sync = dialog.getByRole('tab', { name: '云端同步', exact: true });
  const local = dialog.getByRole('tab', { name: '提交全部变更', exact: true });
  await expect(sync).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.getByRole('region', { name: '云端同步面板' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '关联云端仓库' })).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  if (isMobile) {
    expect(
      (await dialog.locator('.settings-overlay-header').boundingBox())!.height,
    ).toBeLessThanOrEqual(56);
    expect((await dialog.locator('.remote-heading').boundingBox())!.height).toBeLessThanOrEqual(44);
    const title = dialog.getByRole('heading', { name: '云端仓库与认证' });
    expect(
      await title.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length;
      }),
    ).toBe(1);
  }
  await page.screenshot({
    path: info.outputPath('sync.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await sync.press('ArrowRight');
  const message = dialog.getByRole('textbox', { name: 'Git 提交说明', exact: true });
  await message.fill('补充项目说明');
  await sync.click();
  await expect(message).toBeHidden();
  await local.click();
  await expect(message).toHaveValue('补充项目说明');
  expect(
    await dialog
      .locator('.settings-overlay-body')
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await expect(dialog.getByRole('tablist')).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: '预览全部变更', exact: true })).toBeVisible();
  await page.screenshot({
    path: info.outputPath('commit.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await dialog.getByRole('button', { name: '关闭同步与提交' }).click();
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(message).toHaveValue('补充项目说明');
  await dialog.getByRole('button', { name: '关闭同步与提交' }).click();
  await dialog.getByRole('button', { name: '放弃更改' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);
});
test('desktop respects the saved pin order and keeps utilities reachable at reduced height', async ({
  page,
}, info) => {
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  await page.addInitScript((id) => {
    const key = 'dooknow.app-shortcuts.v1:' + encodeURIComponent(id);
    localStorage.setItem(
      key,
      JSON.stringify(['graph', 'to-doo', 'reading', 'database', 'library', 'light-apps', 'projects']),
    );
    localStorage.setItem(key + ':mobile', 'reading');
    localStorage.setItem(
      'dooknow.preferences.v1:' + encodeURIComponent(id),
      JSON.stringify({ theme: 'dark' }),
    );
  }, user.id);
  await page.setViewportSize({ width: 1280, height: 470 });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const nav = page.locator('.rail-notes-navigation');
  await expect(nav.locator('button')).toHaveText([
    '笔记',
    '阅读', '项目', 'To Doo', '知识图谱', '更多',
  ]);
  await expect(nav.getByRole('button', { name: /Mini 数据库|轻应用|资料中心|工作台/ })).toHaveCount(0);
  await nav.locator('button').last().focus();
  await expect(nav.locator('button').last()).toBeInViewport({ ratio: 1 });
  for (const label of ['设置', '回收站', '个人账户']) {
    await expect(
      page.locator('.workspace-main-menu').getByRole('button', { name: label, exact: true }),
    ).toBeInViewport({ ratio: 1 });
  }
  await nav.locator('button').last().blur();
  await page.setViewportSize({ width: 1440, height: 844 });
  await page.screenshot({
    path: info.outputPath('dark-pins.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.workspace-tabbar > button')).toHaveText([
    '笔记',
    '项目', '阅读', 'To Doo',
    '更多',
  ]);
});
