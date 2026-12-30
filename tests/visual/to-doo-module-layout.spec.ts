import { test, expect } from '../support/browser-test';
import {
  authenticateVisualContext,
  seedToDooVisual,
  VISUAL_NOW,
} from '../support/to-doo-visual-fixture';

const modules = [
  ['notifications', '.todo-notification-rows'],
  ['habits', '.todo-habit-workspace'],
  ['focus', '.todo-focus-timer'],
  ['overview', '.todo-goals'],
  ['stats', '.todo-review-statistics'],
  ['anniversaries', '.todo-anniversary'],
] as const;

for (const [device, width, height, theme] of [
  ['desktop', 1440, 940, 'light'],
  ['phone', 390, 844, 'dark'],
] as const) {
  test(
    'To Doo module headings, filters and notification groups on ' + device,
    async ({ page, context }, info) => {
      await authenticateVisualContext(context);
      await seedToDooVisual(page);
      const { user } = await (await page.request.get('/api/auth/get-session')).json();
      await page.addInitScript(
        ({ id, theme }) => {
          localStorage.setItem(
            'dooknow.preferences.v1:' + encodeURIComponent(id),
            JSON.stringify({ theme }),
          );
          localStorage.setItem(
            'to-doo.navigation-pins.v1',
            JSON.stringify(['calendar', 'habits', 'focus', 'overview', 'stats', 'anniversaries']),
          );
        },
        { id: user.id, theme },
      );
      await page.clock.install({ time: new Date(VISUAL_NOW) });
      await page.setViewportSize({ width, height });
      const sample = await (await page.request.get('/api/to-doo/state?view=notifications')).json();
      const rows = [
        ['habit', '阅读', '今天的阅读目标还差 10 页。', '2026-10-30T08:45:00Z'],
        ['anniversary', '家人的生日', '明天是家人的生日。', '2026-10-30T08:35:00Z'],
        ['task', '整理下周的项目计划', '', '2026-10-29T09:30:00Z'],
        [
          'habit',
          '阅读 · 错过提醒汇总',
          '上周有 2 天未达标，周六和周日的记录已计入本周目标。',
          '2026-10-28T02:10:00Z',
        ],
      ];
      const extras = rows.map(([sourceType, title, message, scheduledAt], i) => ({
        ...sample.reminderEvents[0],
        id: 'sample-' + i,
        sourceType,
        title,
        message,
        scheduledAt,
        firstRaisedAt: scheduledAt,
        userState: 'unread',
        ...(i === 3
          ? { occurrenceKey: 'history:2026-10-19:2026-10-25', ruleId: 'history_missed' }
          : {}),
      }));
      await page.route('**/api/to-doo/state?**', async (route) => {
        if (new URL(route.request().url()).searchParams.get('view') !== 'notifications')
          return route.continue();
        await route.fulfill({
          json: {
            ...sample,
            reminderEvents: [...extras, ...sample.reminderEvents],
            reminderUnreadCount: extras.length,
          },
        });
      });
      let first: { x: number; y: number; width: number } | undefined;
      for (const [section, ready] of modules) {
        await page.goto('/?view=apps&app=to-doo&appSection=' + section);
        await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false', {
          timeout: 20000,
        });
        await expect(page.locator(ready).first()).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(page.locator('.todo-topbar')).not.toContainText('返回笔记');
        await expect(page.getByRole('button', { name: '返回 DooKnow' })).toBeInViewport();
        const heading = page.locator('.todo-module-page > .todo-page-heading');
        const bounds = (await heading.boundingBox())!;
        first ??= bounds;
        expect(Math.abs(bounds.x - first.x), section).toBeLessThanOrEqual(6);
        expect(Math.abs(bounds.y - first.y), section).toBeLessThanOrEqual(1);
        expect(Math.abs(bounds.width - first.width), section).toBeLessThanOrEqual(12);
        expect(
          await page.locator('.todo-main').evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBeLessThanOrEqual(1);
        await page.screenshot({
          path: info.outputPath(device + '-' + section + '.png'),
          animations: 'disabled',
          scale: 'css',
        });
        if (section === 'notifications') {
          const firstRow = page.locator('.todo-notification').first();
          await expect(page.locator('.todo-notification-day time')).toHaveText([
            '今天',
            '昨天',
            '10月28日',
          ]);
          await expect(firstRow).toContainText('阅读');
          await expect(firstRow.locator('time')).toHaveText('08:45');
          await expect(firstRow).toHaveAttribute('data-state', 'unread');
          await expect(page.locator('[data-kind="history"]')).toHaveCount(1);
          for (const extraWidth of device === 'phone' ? [320, 600] : [1920, 1024]) {
            await page.setViewportSize({ width: extraWidth, height });
            await expect(firstRow.getByRole('button', { name: '确认提醒' })).toBeInViewport({
              ratio: 1,
            });
            await expect(page.getByRole('tab', { name: '全部', exact: true })).toBeInViewport({
              ratio: 1,
            });
            await expect(page.getByRole('button', { name: '打开通知筛选' })).toBeInViewport({
              ratio: 1,
            });
            await firstRow.locator('h3').evaluate((el) => (el.textContent = 'A'.repeat(120)));
            expect(
              await firstRow.evaluate((el) => el.scrollWidth - el.clientWidth),
            ).toBeLessThanOrEqual(1);
            await firstRow.locator('h3').evaluate((el) => (el.textContent = '阅读'));
            await page.screenshot({
              path: info.outputPath('notifications-' + extraWidth + '.png'),
              animations: 'disabled',
              scale: 'css',
            });
          }
          await page.setViewportSize({ width, height });
        }
      }
    },
  );
}

test('a linked scope opens in view and the shadow follows the remaining ranges', async ({
  context,
  page,
}, info) => {
  await authenticateVisualContext(context);
  await seedToDooVisual(page);
  await page.clock.install({ time: new Date(VISUAL_NOW) });
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.addInitScript(() => {
    localStorage.setItem(
      'to-doo.navigation-pins.v1',
      JSON.stringify([
        'calendar',
        'habits',
        'focus',
        'overview',
        'stats',
        'anniversaries',
        'overdue',
        'unscheduled',
        'blocked',
      ]),
    );
  });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=blocked');
  const pane = page.locator('.todo-scope-pane');
  await expect(pane.getByRole('button', { name: '受阻' })).toBeInViewport({ ratio: 1 });
  await expect(pane).toHaveClass(/has-above/);
  await expect(pane).not.toHaveClass(/has-below/);
  await page.locator('.todo-task-scope-items').evaluate((el) => (el.scrollTop = 0));
  await expect(pane).toHaveClass(/has-below/);
  await pane.getByRole('button', { name: '今天' }).click();
  await expect(page.locator('.todo-main h1')).toHaveText('今天');
  await expect(page.locator('.todo-task-directory .todo-nav-list-row').first()).toBeVisible();
  await page.mouse.move(1, 1);
  await page.screenshot({
    path: info.outputPath('desktop-split.png'),
    animations: 'disabled',
    scale: 'css',
  });
});

test('wide focus stays in the module column while the console remains beside projects', async ({
  context,
  page,
}, info) => {
  await authenticateVisualContext(context);
  await seedToDooVisual(page);
  await page.clock.install({ time: new Date(VISUAL_NOW) });
  await page.setViewportSize({ width: 1889, height: 993 });
  const heading = page.locator('.todo-page-heading');
  await page.goto('/?view=apps&app=to-doo&appSection=habits');
  await expect(page.locator('.todo-habit-workspace')).toBeVisible();
  const start = (await heading.boundingBox())!;
  await page.goto('/?view=apps&app=to-doo&appSection=focus');
  await expect(page.locator('.todo-focus-timer-caption')).toBeVisible();
  const now = (await heading.boundingBox())!;
  expect(Math.abs(now.x - start.x)).toBeLessThanOrEqual(6);
  expect(Math.abs(now.width - start.width)).toBeLessThanOrEqual(12);
  const timer = (await page.locator('.todo-focus-console').boundingBox())!;
  const projects = (await page.locator('.todo-focus-library').boundingBox())!;
  expect(timer.x).toBeCloseTo(now.x, 0);
  expect(timer.x + timer.width).toBeLessThan(projects.x);
  expect(projects.x + projects.width).toBeCloseTo(now.x + now.width, 0);
  await page.screenshot({
    path: info.outputPath('wide-focus.png'),
    animations: 'disabled',
    scale: 'css',
  });
});

test('density selection changes spacing across modules and notes without changing content', async ({
  page,
  context,
}, info) => {
  await authenticateVisualContext(context);
  await seedToDooVisual(page);
  await page.clock.install({ time: new Date(VISUAL_NOW) });
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
  const task = page.locator('.todo-task-row').first();
  await expect(task).toBeVisible();
  const original = await task.innerText();
  const height = (await task.boundingBox())!.height;
  await page.screenshot({ path: info.outputPath('comfortable.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '显示选项' }).click();
  await page.getByRole('button', { name: '紧凑', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
  await expect.poll(async () => (await task.boundingBox())!.height).toBeLessThan(height);
  expect(await task.innerText()).toBe(original);
  await page.screenshot({ path: info.outputPath('density-control.png'), animations: 'disabled' });
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.getByRole('button', { name: '紧凑', exact: true })).toBeHidden();
  await page.screenshot({ path: info.outputPath('compact.png'), animations: 'disabled' });
  await page.goto('/');
  await expect(page.locator('.tree-row').first()).toBeVisible();
  const row = page.locator('.tree-row').first();
  const compact = (await row.boundingBox())!.height;
  await page.getByRole('button', { name: '个人账户' }).click();
  await expect(page.getByRole('button', { name: '紧凑', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: '舒适', exact: true }).click();
  await expect.poll(async () => (await row.boundingBox())!.height).toBeGreaterThan(compact);
});
