import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { authenticateVisualContext } from '../support/to-doo-visual-fixture';
import { toDooEntitySchemas as schemas, type ToDooSnapshot } from '../../shared/to-doo-contracts';
import { addDays, localDate } from '../../packages/core/to-doo/recurrence';

const names = ['整理项目的下一步', '整理一份读书笔记'] as const;
const url = (section: string) => '/?view=apps&app=to-doo&taskFilter=all&appSection=' + section;

test.beforeEach(async ({ context }) => authenticateVisualContext(context));

// Use real page and layout code. The examples exist only in intercepted reads.
async function examples(page: Page, count = 1) {
  const state = (await (await page.request.get('/api/to-doo/state')).json()) as ToDooSnapshot;
  const timeZone = state.settings.timeZone;
  const date = localDate(new Date(state.now), timeZone);
  const stamp = { revision: 'responsive-v1', createdAt: state.now, updatedAt: state.now };
  const lists = Array.from({ length: count }, (_, i) =>
    schemas.list.parse({
      ...stamp,
      id: 'goal-' + i,
      name: '阅读与学习 ' + (i + 1),
      kind: 'goal',
      goalDate: addDays(date, 30 + i),
    }),
  );
  const anniversaries = lists.map((list, i) =>
    schemas.anniversary.parse({
      ...stamp,
      id: 'date-' + i,
      name: list.name + ' 周年',
      date: addDays(date, i + 1),
      repeatYearly: false,
      category: '纪念日',
      description: '保留这一年的成长记录',
    }),
  );
  const tasks = names.map((title, i) =>
    schemas.task.parse({
      ...stamp,
      id: 'task-' + i,
      title,
      listId: 'goal-0',
      importance: 'important',
      urgentOverride: true,
      priority: 'high',
    }),
  );
  const occurrences = tasks.map((task, i) =>
    schemas.occurrence.parse({
      ...stamp,
      id: 'occ-' + i,
      taskId: task.id,
      cycleKey: 'once',
      scheduleRevision: 'v1',
      due: { date: addDays(date, 1), time: '17:00', timeZone },
    }),
  );
  const timeBlocks = occurrences.map((occurrence, i) =>
    schemas.timeBlock.parse({
      ...stamp,
      id: 'block-' + i,
      occurrenceId: occurrence.id,
      start: { date, time: '09:00', timeZone },
      durationMinutes: 45,
    }),
  );
  await page.route('**/api/to-doo/state?**', async (route) => {
    const response = await route.fetch();
    const data = (await response.json()) as ToDooSnapshot;
    const statistics = { ...data.statistics, byList: { 'goal-0': { completed: 1, total: 3 } } };
    await route.fulfill({
      response,
      json: { ...data, lists, anniversaries, tasks, occurrences, timeBlocks, statistics },
    });
  });
  return date;
}

async function noPageOverflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
}

test('matrix tabs keep shared prefixes, dates and actions readable at 320 and 390 pixels', async ({
  page,
}) => {
  await examples(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(url('matrix'));
  const tabs = page.getByRole('tablist', { name: '切换象限' }).getByRole('tab');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(tabs).toHaveCount(4);
    await expect(tabs.first()).toHaveAccessibleName(/重要且紧急\s*2/);
    await tabs.first().click();
    const active = page.getByRole('tabpanel');
    for (const name of names) {
      const task = active.getByRole('button', { name, exact: true });
      await expect(task).toBeVisible();
      const label = task.locator('.todo-task-name');
      expect(await label.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(
        1,
      );
      const row = active
        .locator('.todo-task-row')
        .filter({ has: page.getByRole('button', { name, exact: true }) });
      await expect(row.locator('.todo-task-dates')).toHaveAttribute(
        'aria-label',
        /计划.*09:00.*截止.*17:00/,
      );
      await expect(
        row.getByRole('button', { name: '任务操作 ' + name, exact: true }),
      ).toBeInViewport();
    }
    await tabs.first().press('End');
    await expect(tabs.last()).toBeFocused();
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
    await expect(active.getByRole('heading', { name: '不紧急不重要' })).toBeVisible();
    await noPageOverflow(page);
  }
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(tabs).toHaveCount(0);
  await expect(page.locator('.todo-quadrant:visible')).toHaveCount(4);
});

test('board follows directory width and keeps card metadata separate from its title', async ({
  page,
}) => {
  await examples(page);
  await page.setViewportSize({ width: 1536, height: 900 });
  await page.goto(url('board'));
  const handle = page.getByRole('separator', { name: '调整清单导航宽度' });
  for (const key of ['Home', 'End']) {
    await handle.press(key);
    await expect(handle).toHaveAttribute('aria-valuenow', key === 'Home' ? '176' : '480');
    const board = page.getByRole('region', { name: '任务看板' });
    const card = board.getByRole('article', { name: '任务 ' + names[0], exact: true });
    const title = card.locator('.todo-task-name');
    await expect(title).toBeVisible();
    const titleBox = (await title.boundingBox())!;
    expect(titleBox.width).toBeGreaterThan(92);
    const meta = card.locator('.todo-task-meta');
    expect((await meta.boundingBox())!.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 1);
    await expect(meta.locator('.todo-priority-label')).toHaveText('高优先级');
    for (const text of [title, meta, card.locator('.todo-task-dates')])
      expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (key === 'End')
      expect(await board.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await noPageOverflow(page);
  }
});

test('timeline keeps dates pinned, changes span and resets horizontal position today', async ({
  page,
}) => {
  const date = await examples(page);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(url('timeline') + '&date=' + date);
  const region = page.getByRole('region', { name: '任务时间线，可横向滚动' });
  await expect(region.locator('.todo-timeline-header .todo-timeline-track > span')).toHaveCount(7);
  await expect(page.getByText('左右滑动查看日期')).toBeVisible();
  const task = region.getByRole('button', { name: names[0], exact: true });
  await expect(task.locator('.todo-timeline-date')).toContainText(addDays(date, 1).slice(5));
  const before = (await task.boundingBox())!;
  await region.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  expect(await region.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  // Sticky header can cover the one-pixel table border when scrolled.
  expect(Math.abs((await task.boundingBox())!.x - before.x)).toBeLessThanOrEqual(1);
  await page
    .locator('.todo-calendar-toolbar')
    .getByRole('button', { name: '今天', exact: true })
    .click();
  await expect.poll(() => region.evaluate((el) => el.scrollLeft)).toBe(0);
  await page
    .getByRole('radio', { name: '四周', exact: true })
    .locator('xpath=ancestor::label[1]')
    .click();
  await expect(region.locator('.todo-timeline-header .todo-timeline-track > span')).toHaveCount(28);
  await noPageOverflow(page);
});

for (const count of [1, 3, 10]) {
  test('layout for ' + count + ' goals and anniversaries', async ({ page }, info) => {
    await examples(page, count);
    const phone = info.project.name === 'mobile';
    await page.setViewportSize({ width: phone ? 320 : 1536, height: phone ? 844 : 900 });
    await page.goto(url('anniversaries') + '&appPage=all');
    const dates = page.locator('.todo-anniversaries > .todo-anniversary');
    await expect(dates).toHaveCount(count);
    const first = (await dates.first().boundingBox())!;
    if (count === 1) {
      expect(first.height).toBeLessThan(320);
      if (!phone) expect(first.width).toBeGreaterThan(650);
    } else if (!phone) expect((await dates.nth(1).boundingBox())!.x).toBeGreaterThan(first.x);
    await dates.last().locator('summary').click();
    await expect(dates.last().getByText('保留这一年的成长记录')).toBeVisible();
    await noPageOverflow(page);
    await page.goto(url('overview'));
    const goals = page.locator('.todo-goals .todo-goal');
    await expect(goals).toHaveCount(count);
    await expect(goals.first().locator('.todo-goal-percentage')).toContainText('33%');
    if (count === 1) await expect(goals.first().locator('.todo-goal-next button')).toBeVisible();
    if (!phone && count >= 3)
      expect((await goals.nth(1).boundingBox())!.x).toBeGreaterThan(
        (await goals.first().boundingBox())!.x,
      );
    await noPageOverflow(page);
  });
}
