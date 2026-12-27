import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { openStudio } from '../support/studio-navigation';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('工作台按通知来源标记已读，保留其他来源的未读状态', async ({ page }) => {
  let size = 12;
  await page.route('**/api/ai/conversations?offset=0', (route) =>
    route.fulfill({ json: [{ id: 'thread', updated: 1, title: '研究摘录' }] }),
  );
  await page.route('**/api/studio/apps?summary=1', (route) =>
    route.fulfill({
      json: {
        events: Array.from({ length: size }, (_, i) => ({
          id: 'entry-' + i,
          title: '待处理表单' + i,
          done: [],
          steps: ['写入'],
        })),
      },
    }),
  );
  const area = await openStudio(page, '今日工作台');
  const notices = area.locator('[data-widget="通知"]');
  const picker = notices.getByLabel('通知来源');
  await picker.selectOption({ label: '流程' });
  await expect(notices.locator('.notice-item')).toHaveCount(4);
  await notices.getByRole('button', { name: '仅标记可见 4 项已读' }).click();
  await expect(notices.getByRole('button', { name: '仅未读 · 8' })).toBeVisible();
  await notices.getByRole('button', { name: '查看全部 12 项' }).click();
  await expect(notices.locator('.notice-item')).toHaveCount(12);
  size=13;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(notices.getByText('有 1 条新消息')).toBeVisible();
  await expect(notices.locator('.notice-item')).toHaveCount(12);
  await notices.getByRole('button', { name: '显示最新' }).click();
  await expect(notices.locator('.notice-item')).toHaveCount(13);
  await notices.getByRole('button', { name: '仅未读 · 9' }).click();
  await notices.getByRole('button', { name: '本机标记该来源已读' }).click();
  await expect(notices.locator('.notice-item')).toHaveCount(0);
  await picker.selectOption({ label: '助手' });
  await expect(notices.locator('.notice-item')).toContainText('研究摘录');
  await area.getByRole('button', { name: '习惯打卡', exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('appSection') === 'habits');
});

test('发布管理的导航位置稳定，到期筛选可取消，查询为空也能回到全部链接', async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 1366, height: 840 });
  await page.route('**/api/studio/shares', (route) =>
    route.fulfill({
      json: [
        { id: 'first', path: '短期分享.md', permission: 'view', expires: Date.now() + 86400000 },
        { id: 'second', path: '永久分享.md', permission: 'view', expires: null },
      ],
    }),
  );
  await page.route('**/api/manage/shares**', (route) =>
    route.fulfill({ json: { items: [], nextCursor: null } }),
  );
  const area = await openStudio(page, '公开范围');
  const navigation = page.getByRole('navigation', { name: '发布中心功能' });
  const before = await navigation.boundingBox();
  await area.getByRole('button', { name: '7 天内到期 · 1' }).click();
  await expect(area.getByLabel('公开状态')).toHaveValue('7 天内到期');
  await expect(area.locator('.review-permission')).toHaveCount(1);
  await area.getByRole('button', { name: '清除筛选' }).click();
  await expect(area.getByText('永久分享.md', { exact: true })).toBeVisible();
  await navigation.getByRole('button', { name: '分享链接' }).click();
  const search = page.getByLabel('查找共享链接');
  await expect(search).toBeVisible();
  const after = await navigation.boundingBox();
  expect(Math.abs(before!.x - after!.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(before!.y - after!.y)).toBeLessThanOrEqual(1);
  await search.fill('未匹配的标题');
  await page.getByRole('button', { name: '查找链接' }).click();
  await expect(page.getByText('没有符合条件的共享链接')).toBeVisible();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(search).toHaveValue('');
  await expect(page.getByText('还没有共享链接')).toBeVisible();
  await page.route('**/api/resource-sites', (route) =>
    route.fulfill({
      json: {
        base: '/resources/',
        isolated: false,
        items: [
          { id: 'a', folder: '工程资料', slug: 'docs', entry: 'home', expiresAt: null },
          { id: 'b', folder: '历史资料', slug: 'old', entry: 'expired', expiresAt: 1 },
        ],
      },
    }),
  );
  await navigation.getByRole('button', { name: '已发布目录' }).click();
  const directories = page.locator('.resource-panel .publication');
  await page.getByLabel('目录发布状态').selectOption('inactive');
  await expect(directories).toHaveCount(1);
  await expect(directories).toContainText('历史资料');
  await page.getByLabel('搜索已发布目录').fill('/docs/');
  await expect(directories).toHaveCount(0);
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(directories).toHaveCount(2);
  await expect(page.locator('.resource-panel')).toBeInViewport();
});
