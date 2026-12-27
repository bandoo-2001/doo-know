import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { openStudio } from '../support/studio-navigation';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function fixture(page: Page) {
  const token = await page.request.get('/api/security/csrf');
  const headers = {
    origin: new URL(token.url()).origin,
    'x-csrf-token': (await token.json()).token,
  };
  const state = await (await page.request.get('/api/to-doo/state')).json();
  const day = (offset: number) =>
    new Date(Date.parse(state.now) + offset * 86400000).toISOString().slice(0, 10);
  async function task(title: string, due?: string) {
    const res = await page.request.post('/api/to-doo/commands', {
      headers,
      data: {
        action: 'create_task',
        requestId: randomUUID(),
        payload: {
          title,
          estimateMinutes: 30,
          ...(due ? { due: { date: due, time: null, timeZone: state.settings.timeZone } } : {}),
        },
      },
    });
    expect(res.ok()).toBe(true);
    return (await res.json()).ids[0] as string;
  }
  return { task, headers, day };
}

test('排期批次核对并在回执丢失后安全重试撤销', async ({ page }) => {
  const f = await fixture(page);
  const title = '文稿校对' + randomUUID().slice(0, 6);
  const id = await f.task(title);
  const area = await openStudio(page, '排期与统计');
  await area.getByLabel('计划日期').fill(f.day(21));
  await area.getByLabel('筛选显示的任务').fill(title);
  await area.getByRole('button', { name: '预览智能排期' }).click();
  await area.getByRole('button', { name: '确认写入' }).click();
  await expect(area.getByText('已写入 1 项安排', { exact: false })).toBeVisible();
  await area.getByRole('button', { name: '排期批次', exact: true }).click();
  const history = area.getByRole('region', { name: '排期批次' });
  await expect(history.getByText(title, { exact: true })).toBeVisible();
  const calls: string[] = [];
  await page.route('**/api/studio/planning/undo', async (route) => {
    calls.push(route.request().postDataJSON().requestId);
    if (calls.length === 1) {
      expect((await route.fetch()).ok()).toBe(true);
      return route.abort();
    }
    await route.continue();
  });
  await history.getByRole('button', { name: '撤销此批' }).click();
  await history.getByRole('button', { name: '确认撤销', exact: true }).click();
  await history.getByRole('button', { name: '核对原撤销请求' }).click();
  await expect(history.getByRole('status')).toContainText('已核对原撤销结果');
  expect(calls[0]).toBe(calls[1]);
  const changed = await (await page.request.get('/api/to-doo/state?taskIds=' + id)).json();
  expect(changed.timeBlocks.filter((b: { deletedAt: string | null }) => !b.deletedAt)).toHaveLength(
    0,
  );
  await area.getByRole('button', { name: '返回排期' }).click();
  await expect(area.getByLabel('计划日期')).toBeVisible();
});

test('跨项目总览按停滞和逾期组合筛选，直达对应日志和任务', async ({ page }, info) => {
  await page.setViewportSize({ width: info.project.name === 'mobile' ? 390 : 768, height: 844 });
  const f = await fixture(page);
  const name = '示例项目' + randomUUID().slice(0, 6);
  const taskTitle = name + '·核对账单';
  const task = await f.task(taskTitle, f.day(-1));
  const data = await (await page.request.get('/api/studio')).json();
  const project = {
    id: randomUUID(),
    name,
    notes: [],
    files: [],
    tasks: [task],
    journal: [{ at: f.day(-14) + 'T10:00:00.000Z', text: '交付版本一' }],
  };
  data.data.projects.push(project, {
    ...project,
    id: randomUUID(),
    name: name + '新建',
    tasks: [],
    journal: [],
  });
  expect((await page.request.put('/api/studio', { headers: f.headers, data })).ok()).toBe(true);
  const area = await openStudio(page, '项目空间');
  await area.getByRole('button', { name: '跨项目总览' }).click();
  const panel = area.getByRole('region', { name: '跨项目总览' });
  await panel.getByLabel('搜索项目总览').fill(name);
  await expect(panel.locator('article')).toHaveCount(2);
  await panel.getByLabel('最近进展筛选').selectOption('none');
  await expect(panel.locator('article')).toContainText('新建');
  await panel.getByLabel('最近进展筛选').selectOption('30');
  await panel.getByLabel('最少停滞天数').fill('7');
  await panel.getByRole('checkbox', { name: '仅逾期' }).check();
  await expect(panel.locator('article')).toHaveCount(1);
  await expect(panel.getByText('逾期 1 项')).toBeVisible();
  await panel.getByRole('button', { name: '查看日志 ' + name }).click();
  await expect(area.locator('.project-log')).toContainText('交付版本一');
  await area.getByRole('button', { name: '跨项目总览' }).click();
  await panel
    .getByRole('button', { name: new RegExp(taskTitle) })
    .first()
    .click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('task') === task && !!url.searchParams.get('occurrence'),
  );
});
