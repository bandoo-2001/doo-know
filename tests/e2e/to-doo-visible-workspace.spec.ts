import { readFile, mkdir } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import {
  closeToDooDirectory,
  goToToDooSection,
  openToDooDirectory,
  returnFromToDoo,
} from '../support/to-doo-navigation';
import { expectToDooSelection, selectToDooOption } from '../support/to-doo-ant-controls';
import { openToDooDetailProperty, completeToDooDetailProperty } from '../support/to-doo-detail-controls';

async function command(
  page: import('@playwright/test').Page,
  action: string,
  payload: Record<string, unknown>,
) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const response = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
    data: { requestId: crypto.randomUUID(), action, payload },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('one app navigation exposes task destinations, lists and tools consistently', async ({
  page,
}, info) => {
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
  await expect(page.locator('.workspace-main-menu[data-menu-id="to-doo"]')).toHaveCount(0);
  const directory = await openToDooDirectory(page);
  for (const label of [
    '今天',
    '收集箱',
    '近七天',
    '所有任务',
    '已完成',
    '日历',
    '习惯',
    '专注',
    '通知',
    '设置',
  ])
    await expect(directory.getByRole('button', { name: label, exact: true })).toBeVisible();
  await expect(directory.getByRole('button', { name: '四象限', exact: true })).toHaveCount(0);
  await closeToDooDirectory(page);
  await page.getByRole('button', { name: '任务显示与管理', exact: true }).click();
  await expectToDooSelection(page, '任务展示方式', '列表');
  await page.keyboard.press('Escape');
  await goToToDooSection(page, 'habits');
  await expect(page).toHaveURL(/appSection=habits/);
  await expect(page.getByRole('heading', { name: '习惯', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: '功能导航', exact: true })).not.toBeVisible();
  await expect(page.locator('aside.todo-sidebar:not(.todo-drawer-sidebar)')).toHaveCount(1);
  await expect(page.locator('.todo-topbar').getByText('To Doo', { exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: '所有任务', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('tasks-navigation.png'), animations: 'disabled' });
});

test('matrix uses four distinguishable surfaces and explains each action without wasting the viewport', async ({
  page,
}, info) => {
  await page.goto('/?view=apps&app=to-doo&appSection=matrix');
  const quadrants = page.locator('.todo-quadrant');
  await expect(quadrants).toHaveCount(4);
  await expect(page.locator('aside.todo-sidebar:not(.todo-drawer-sidebar)')).toHaveCount(1);
  await expect(page.locator('.todo-topbar').getByText('To Doo', { exact: true })).toBeVisible();
  for (const heading of ['重要且紧急', '重要不紧急', '紧急不重要', '不紧急不重要']) {
    if (page.viewportSize()!.width <= 620) {
      const tab = page.getByRole('tab', { name: new RegExp('^' + heading + '\\s*\\d+$') });
      await expect(tab).toBeInViewport({ ratio: 1 });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
  }
  const colors = await quadrants.evaluateAll((elements) =>
    elements.map((element) => {
      const header = element.querySelector('.todo-panel-header')!;
      const style = getComputedStyle(header);
      return [style.backgroundColor, style.borderTopColor, style.color].join('|');
    }),
  );
  expect(new Set(colors).size).toBe(4);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  if (page.viewportSize()!.width > 1000) {
    const workspace = await page.locator('.to-doo-workspace').boundingBox();
    const main = await page.locator('.todo-main').boundingBox();
    const sidebar = await page
      .locator('aside.todo-sidebar:not(.todo-drawer-sidebar)')
      .boundingBox();
    expect(main!.x).toBeCloseTo(workspace!.x + sidebar!.width, 0);
    expect(main!.width).toBeCloseTo(workspace!.width - sidebar!.width, 0);
    const box = await page.locator('.todo-quadrants').boundingBox();
    expect(box!.y).toBeLessThan(300);
    expect(box!.width).toBeGreaterThan(650);
  }
  await page.screenshot({
    path: `.local/to-doo-visible-workspace/${info.project.name}-matrix.png`,
    animations: 'disabled',
  });
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
  await page.setViewportSize({ width: 320, height: 780 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: '任务显示与管理', exact: true }).click();
  await expectToDooSelection(page, '任务展示方式', '四象限');
  await page.keyboard.press('Escape');
  const nav = await openToDooDirectory(page);
  await expect(nav.getByRole('button', { name: '所有任务', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.screenshot({
    path: `.local/to-doo-visible-workspace/${info.project.name}-mobile-navigation-dark.png`,
    animations: 'disabled',
  });
});

test('mobile navigation keeps keyboard focus inside and restores the opener on Escape', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const taskState = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/to-doo/state' && url.searchParams.get('view') === 'tasks';
  });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks');
  expect((await taskState).ok()).toBe(true);
  const quickAdd = page.getByRole('textbox', { name: '快速添加任务', exact: true });
  await expect(quickAdd).toBeVisible();
  const trigger = page.getByRole('button', { name: '功能导航', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '功能导航', exact: true });
  await expect(dialog).toBeVisible();
  const close = dialog.getByRole('button', { name: '关闭功能导航', exact: true });
  await close.focus();
  await page.keyboard.press('q');
  await expect(close).toBeFocused();
  const last = dialog.getByRole('button').last();
  await last.focus();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('q');
  await expect(quickAdd).toBeFocused();
});

test('leaving from navigation keeps focus on the unsaved confirmation and retains a cancelled draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks');
  const input = page.getByRole('textbox', { name: '快速添加任务', exact: true });
  await input.fill('保留这份尚未提交的行动');
  const original = page.url();
  await returnFromToDoo(page);
  const confirmation = page.getByRole('dialog', { name: '尚有未保存内容', exact: true });
  await expect(confirmation).toBeVisible();
  const keepEditing = confirmation.getByRole('button', { name: '继续编辑', exact: true });
  await expect
    .poll(() => confirmation.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await keepEditing.click();
  await expect(confirmation).not.toBeVisible();
  await expect(page).toHaveURL(/app=to-doo/);
  await expect(page).toHaveURL(original);
  await expect(input).toHaveValue('保留这份尚未提交的行动');
});

test('priority edits persist independently from visible matrix classification and dates', async ({
  page,
}, info) => {
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1440, height: 900 });
  const list = await command(page, 'save_entity', {
    kind: 'list',
    entity: { name: '产品规划 · 体验演示', kind: 'list' },
  });
  const initial = await (await page.request.get('/api/to-doo/state')).json();
  const timeZone = initial.settings.timeZone;
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  for (const [title, priority, importance, urgentOverride] of [
    ['提交产品方案', 'high', 'important', true],
    ['梳理下周迭代计划', 'normal', 'important', false],
    ['确认会议时间', 'low', 'normal', true],
    ['整理灵感与阅读清单', 'none', 'normal', false],
  ] as const)
    await command(page, 'create_task', {
      title,
      listId: list.ids[0],
      priority,
      importance,
      urgentOverride,
      due: { date, time: '17:00', timeZone },
    });
  const url = '/?view=apps&app=to-doo&appSection=matrix&list=' + list.ids[0];
  await page.goto(url);
  const quadrants = page.locator('.todo-quadrant');
  const priorityColors: string[] = [];
  const tabs = page.getByRole('tablist', { name: '切换象限' }).getByRole('tab');
  if (info.project.name === 'mobile') await expect(tabs).toHaveCount(4);
  for (const [index, title] of [
    '提交产品方案',
    '梳理下周迭代计划',
    '确认会议时间',
    '整理灵感与阅读清单',
  ].entries()) {
    if (info.project.name === 'mobile') {
      await tabs.nth(index).click();
      await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
    }
    const row = quadrants.nth(index).locator('.todo-task-row').filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row.locator('.todo-task-deadline')).toBeVisible();
    const priority = ['high', 'normal', 'low', 'none'][index];
    await expect(row).toHaveClass(new RegExp('todo-priority-' + priority));
    const checkbox = row.getByRole('button', { name: '完成 ' + title, exact: true });
    await expect(checkbox).toBeVisible();
    priorityColors.push(await checkbox.locator('.todo-check-indicator').evaluate(element => getComputedStyle(element).borderColor));
  }
  expect(new Set(priorityColors).size).toBe(4);
  await page.screenshot({
    path: `.local/to-doo-visible-workspace/${info.project.name}-matrix-populated.png`,
    animations: 'disabled',
  });
  if (info.project.name === 'mobile') await tabs.first().click();
  await quadrants.first().getByRole('button', { name: '提交产品方案', exact: true }).click();
  const detail = page.getByRole('complementary', { name: '任务详情', exact: true });
  const classification = await openToDooDetailProperty(page, 'classification');
  await expectToDooSelection(classification, '重要程度', '重要');
  await expectToDooSelection(classification, '紧急程度', '设为紧急');
  await completeToDooDetailProperty(page);
  const priority = await openToDooDetailProperty(page, 'priority');
  await selectToDooOption(priority, '优先级', '低优先级');
  await completeToDooDetailProperty(page);
  await detail.getByRole('button', { name: '保存任务', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('任务已保存');
  await page.reload();
  await expect(detail.getByRole('button', { name: '编辑优先级', exact: true })).toContainText('低优先级');
  const snapshot = await (
    await page.request.get('/api/to-doo/state?listIds=' + list.ids[0])
  ).json();
  expect(snapshot.tasks.find((task: any) => task.title === '提交产品方案')).toMatchObject({
    priority: 'low',
    importance: 'important',
    urgentOverride: true,
  });
  await detail.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await expect(
    quadrants.first().getByRole('button', { name: '提交产品方案', exact: true }),
  ).toBeVisible();
});
