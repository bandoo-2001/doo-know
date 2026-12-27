import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/browser-test';
import { openStudio } from '../support/studio-navigation';
import type { StudioSnapshot } from '../../shared/studio';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

async function write(page: Page, url: string, data: object) {
  const csrf = await page.request.get('/api/security/csrf');
  const res = await page.request.post(url, {
    headers: { origin: new URL(csrf.url()).origin, 'x-csrf-token': (await csrf.json()).token },
    data: { requestId: randomUUID(), ...data },
  });
  expect(res.ok()).toBe(true);
  return res.json();
}

test('智能排期按搜索或勾选的执行期预览，调整范围时作废旧方案', async ({ page }) => {
  const label = '待排' + randomUUID().slice(0, 5);
  for (const suffix of ['草图', '设计']) {
    await write(page, '/api/to-doo/commands', {
      action: 'create_task',
      payload: { title: label + suffix, estimateMinutes: 20 },
    });
  }
  const snapshot = await (await page.request.get('/api/to-doo/state')).json();
  const date = new Date(Date.parse(snapshot.now) + 35 * 86400000).toISOString().slice(0, 10);
  const area = await openStudio(page, '排期与统计');
  const query = area.getByLabel('筛选显示的任务');
  await area.getByLabel('计划日期').fill(date);
  await query.fill(label + '草图');
  const preview = area.getByRole('button', { name: '预览智能排期' });
  await preview.click();
  const panel = area.locator('.plan-preview');
  await expect(panel).toContainText('待确认安排 · 1 项');
  await expect(panel).toContainText(label + '草图');
  await query.fill(label);
  await expect(panel).toHaveCount(0);
  await area.getByRole('checkbox', { name: new RegExp('勾选 ' + label + '设计') }).check();
  await preview.click();
  await expect(panel).toContainText('已勾选 · 1 项');
  await expect(panel).toContainText(label + '设计');
  await expect(panel).not.toContainText(label + '草图');
  await area.getByRole('button', { name: /当前匹配/ }).click();
  await expect(panel).toHaveCount(0);
});

test('项目命名不重复，取消无副作用，关联任务丢失回执后只补写一次', async ({ page }) => {
  const area = await openStudio(page, '项目空间');
  const name = '旅行安排' + randomUUID().slice(0, 5);
  const studio = async (): Promise<StudioSnapshot> =>
    (await page.request.get('/api/studio')).json();
  const project = async () => (await studio()).data.projects.find((p) => p.name === name);
  const create = area.getByRole('button', { name: '新建项目', exact: true });
  const modal = page.getByRole('dialog', { name: '新建项目' });
  await create.click();
  await modal.getByLabel('项目名称').fill(name);
  await modal.getByLabel('项目名称').press('Enter');
  await expect.poll(async () => (await project())?.tasks).toEqual([]);
  await create.click();
  await modal.getByLabel('项目名称').fill(name);
  await expect(modal.getByRole('alert')).toContainText('已存在');
  await modal.getByLabel('项目名称').press('Escape');
  const action = area.getByRole('button', { name: '新建关联任务', exact: true });
  await expect(action).toBeInViewport();
  await action.click();
  const task = page.getByRole('dialog', { name: '新建关联任务' });
  await task.getByLabel('任务标题').fill('取消');
  await task.getByRole('button', { name: '取消' }).click();
  expect((await project())?.tasks).toEqual([]);
  const requests: string[] = [];
  await page.route('**/api/to-doo/commands', async (route) => {
    requests.push(route.request().postDataJSON().requestId);
    if (requests.length === 1) {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      return route.abort();
    }
    await route.continue();
  });
  await action.click();
  await task.getByLabel('任务标题').fill(name + '行李');
  await task.getByRole('button', { name: '创建并关联' }).click();
  await task.getByRole('button', { name: '核对原请求' }).click();
  await expect.poll(async () => (await project())?.tasks.length).toBe(1);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  await expect(area.locator('.project-lanes')).toContainText(name + '行李');
});

test('看板窄屏单列切换，日历短屏保留日期和预留入口', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=apps&app=to-doo&appSection=board');
  await expect(page.locator('.todo-board.is-single')).toBeVisible();
  const jumps = page.getByRole('navigation', { name: '看板列概览' });
  await jumps.getByRole('button', { name: /进行中/ }).click();
  await expect(page.locator('.todo-board-column.board-current h2')).toContainText('进行中');
  await expect(page.locator('.todo-board-column.board-current')).toBeInViewport();
  await page.setViewportSize({ width: 667, height: 375 });
  await page.goto('/?view=apps&app=to-doo&appSection=calendar&calendarView=month');
  await page.getByRole('button', { name: '显示内容', exact: true }).click();
  const tools = page.locator('.todo-calendar-display-panel:visible');
  await expect(tools.getByLabel('跳转日期', { exact: true })).toBeVisible();
  await expect(tools.getByRole('button', { name: '＋ 预留时间' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});

test('关系地图跨页保留笔记，博客预览返回编辑位置，横屏平板并排', async ({ page }) => {
  const name = '起点' + randomUUID().slice(0, 6);
  const note = await write(page, '/api/notes', {
    folderPath: '00-Inbox',
    fileName: name + '.md',
    content: '# ' + name,
  });
  const area = await openStudio(page, '关系地图');
  await area.getByLabel('关系起点').selectOption('note:' + note.id);
  await expect(page).toHaveURL((u) => u.searchParams.get('graphNote') === note.id);
  await area.getByRole('button', { name: '返回图谱' }).click();
  await expect(page.locator('.graph-workspace')).toBeVisible();
  await expect(page).toHaveURL(
    (u) => u.searchParams.get('graphNote') === note.id && !u.searchParams.has('tool'),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=apps&app=blog&appSection=design');
  const editor = page.locator('#blog-design-fields');
  await expect(editor.locator('form')).toBeVisible();
  await editor.evaluate((el) => (el.scrollTop = 96));
  const toggle = page.getByRole('group', { name: '装修工作区' });
  await toggle.getByRole('button', { name: '预览' }).click();
  await toggle.getByRole('button', { name: '编辑' }).click();
  await expect.poll(() => editor.evaluate((el) => el.scrollTop)).toBe(96);
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(toggle).toBeHidden();
  await expect(editor).toBeInViewport();
  await expect(page.locator('#blog-design-view')).toBeInViewport();
});
