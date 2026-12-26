import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { expectToDooSelection, selectToDooOption } from '../support/to-doo-ant-controls';
import { shiftToDooDate, toDooLocalDate } from '../../apps/web/to-doo-workbench';

const todayURL = '/?view=apps&app=to-doo&appSection=tasks&taskFilter=today';
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

async function fixture(page: Page) {
  const session = await page.request.get('/api/security/csrf');
  const headers = {
    origin: new URL(session.url()).origin,
    'x-csrf-token': (await session.json()).token,
  };
  const state = await (await page.request.get('/api/to-doo/state?kind=settings')).json();
  const zone = state.settings.timeZone;
  const today = toDooLocalDate(new Date(state.now), zone);
  const at = (date: string, time: string | null = null) => ({ date, time, timeZone: zone });
  async function task(title: string, attributes: object) {
    const response = await page.request.post('/api/to-doo/commands', {
      headers,
      data: {
        action: 'create_task',
        requestId: crypto.randomUUID(),
        payload: { title, ...attributes },
      },
    });
    expect(response.status()).toBe(200);
    return (await response.json()).ids[0] as string;
  }
  return { today, at, task };
}

test('Today filters use the active scope, and removing a condition retains the search', async ({
  page,
}) => {
  const { today, at, task } = await fixture(page);
  const keyword = '范围' + crypto.randomUUID().slice(0, 8);
  const late = keyword + '逾期';
  const later = keyword + '下周';
  const ongoing = keyword + '正在写';
  await task(late, { priority: 'high', plan: at(today), due: at(shiftToDooDate(today, -1)) });
  await task(later, { priority: 'high', plan: at(shiftToDooDate(today, 3)) });
  await task(ongoing, { initialStatus: 'doing', plan: at(today) });
  await page.goto(todayURL);
  const row = (name: string) =>
    page.locator('.todo-task-row').getByRole('button', { name, exact: true });
  const filters = page.getByRole('group', { name: '今天的待办速览' });
  await expect(row(ongoing)).toBeVisible();
  await filters.getByRole('button', { name: /筛选今天的已逾期/ }).click();
  await expect(row(ongoing)).toHaveCount(0);
  await expect(row(late)).toBeVisible();
  await page.getByRole('button', { name: '移除筛选 已逾期' }).click();
  await expect(row(ongoing)).toBeVisible();
  await filters.getByRole('button', { name: /筛选今天的进行中/ }).click();
  await expect(row(late)).toHaveCount(0);
  await expect(row(ongoing)).toBeVisible();
  await page.getByRole('button', { name: /移除筛选 状态/ }).click();
  await filters.getByRole('button', { name: /筛选今天的高优先级/ }).click();
  await expect(row(later)).toHaveCount(0);
  await expect(row(late)).toBeVisible();
  await page.getByRole('button', { name: '搜索任务', exact: true }).click();
  const search = page.getByRole('textbox', { name: '搜索任务' });
  await search.fill(keyword);
  await search.press('Enter');
  await search.press('Escape');
  await page.getByRole('button', { name: /移除筛选 优先级/ }).click();
  await expect(page.locator('.todo-active-filter')).toContainText(keyword);
  await expect(row(ongoing)).toBeVisible();
  await expect(row(later)).toHaveCount(0);
  await expect(page).toHaveURL(/taskFilter=today/);
});

test('quick priority preserves a parsed time and a focus handoff does not start the timer', async ({
  page,
}) => {
  const { today } = await fixture(page);
  const name = '优先记录' + crypto.randomUUID().slice(0, 8);
  await page.goto(todayURL);
  const input = page.getByRole('textbox', { name: '快速添加任务' });
  await input.fill('今天 13:30 ' + name);
  await selectToDooOption(page, '快速设置优先级', '高优先级');
  await expect(input).toHaveValue('今天 13:30 ' + name);
  const created = page.waitForRequest(
    (r) =>
      r.method() === 'POST' &&
      r.url().endsWith('/api/to-doo/commands') &&
      r.postDataJSON().action === 'create_task',
  );
  await input.press('Enter');
  expect((await created).postDataJSON().payload).toMatchObject({
    title: name,
    priority: 'high',
    plan: { date: today, time: '13:30' },
  });
  const row = page.locator('.todo-task-row').filter({ hasText: name });
  await expect(row).toContainText('高优先级');
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/to-doo/commands'))
      writes.push(r.postDataJSON().action);
  });
  await row.getByRole('button', { name: '任务操作 ' + name }).click();
  await page.getByRole('menuitem', { name: '转到专注' }).click();
  const timer = page.getByRole('region', { name: '专注计时器' });
  await expectToDooSelection(timer, '专注任务', name);
  await expect(timer.getByText('任务专注', { exact: true })).toBeVisible();
  await expect(timer.locator('.todo-focus-eta')).toHaveText(/预计 .*\d\d:\d\d 结束/);
  await expect(timer.getByRole('button', { name: '开始专注' })).toBeEnabled();
  expect(writes).toEqual([]);
});

test('a busy day opens in time order with distinct plan and deadline actions', async ({
  page,
}, info) => {
  const { at, task } = await fixture(page);
  const day = info.project.name === 'mobile' ? '2033-08-18' : '2033-08-17';
  const name = '日程' + crypto.randomUUID().slice(0, 8);
  const taskId = await task(name, { plan: at(day, '08:00'), due: at(day, '11:45') });
  await task(name + '下午', { plan: at(day, '14:00') });
  await page.goto('/?view=apps&app=to-doo&appSection=calendar&date=' + day);
  if (info.project.name === 'mobile') {
    await expect(page.locator('.todo-agenda-day[data-date="' + day + '"] .agenda-time')).toHaveText(
      ['08:00', '11:45', '14:00'],
    );
    await page.getByText('网格', { exact: true }).click();
  }
  const trigger = page.getByRole('button', { name: '查看 ' + day + ' 的 3 项日程', exact: true });
  await trigger.click();
  const schedule = page.locator('.todo-day-schedule');
  await expect(schedule.locator('.agenda-time')).toHaveText(['08:00', '11:45', '14:00']);
  await page.keyboard.press('Escape');
  await expect(schedule).toBeHidden();
  await trigger.click();
  await schedule.locator('.deadline').click();
  const detail = page.getByRole('complementary', { name: '任务详情' });
  await expect(detail.getByLabel('任务标题', { exact: true })).toHaveValue(name);
  await expect(page).toHaveURL(new RegExp('task=' + taskId));
  await expect(schedule).toBeHidden();
});

test('narrow task headings remain legible with a retained draft and the date opens the calendar', async ({
  page,
}) => {
  await page.goto(todayURL);
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const detail = page.getByRole('complementary', { name: '任务详情' });
  await detail.getByLabel('任务标题', { exact: true }).fill('保留草稿');
  await detail.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await expect(page.getByRole('button', { name: '任务草稿', exact: true })).toBeVisible();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 640 });
    const heading = page.locator('.todo-task-heading-name');
    await expect(heading).toHaveText('今天');
    expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(
      await page.locator('.todo-main').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
    await expect(page.getByRole('button', { name: '任务显示与管理' })).toBeInViewport();
  }
  await page.getByRole('button', { name: '查看今日日历' }).click();
  await expect(page.locator('.todo-mobile-agenda')).toBeVisible();
  await expect(page.locator('.todo-agenda-day.is-today')).toBeInViewport();
});
