import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { selectToDooTaskView, selectToDooQuickView } from '../support/to-doo-navigation';
import {
  selectToDooOption,
  expandToDooGroup,
  expectToDooSelection,
} from '../support/to-doo-ant-controls';

async function command(page: any, action: string, payload: Record<string, unknown>) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const response = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
    data: { requestId: crypto.randomUUID(), action, payload },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}
const app = (page: any) => page.getByRole('region', { name: 'To Doo 行动工作空间', exact: true });
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('board scope remains visible and column creation saves initial status and creation fields together', async ({
  page,
}, info) => {
  const suffix = info.project.name + '-' + crypto.randomUUID();
  const list = await command(page, 'save_entity', {
    kind: 'list',
    entity: { name: '审查任务清单 ' + suffix },
  });
  await page.goto('/?view=apps&app=to-doo&appSection=board&list=' + list.ids[0]);
  const scope = app(page).locator('.todo-page-heading .todo-view-scope');
  await expect(app(page).getByRole('heading', { level: 1, name: '看板' })).toBeVisible();
  await expect(scope).toHaveAccessibleName('任务范围 · 审查任务清单 ' + suffix);
  await expect(scope).toBeInViewport({ ratio: 1 });
  await selectToDooQuickView(page, '今天');
  await expect.poll(() => new URL(page.url()).searchParams.get('appSection')).toBe('tasks');
  await selectToDooTaskView(page, '看板');
  await expect(scope).toHaveAccessibleName('任务范围 · 今天');
  await expect(scope).toBeInViewport({ ratio: 1 });
  const doing = app(page)
    .locator('.todo-board-column')
    .filter({ has: page.getByRole('heading', { name: '进行中', exact: true }) });
  await doing.getByRole('button', { name: '＋ 添加任务', exact: true }).click();
  const detail = page.getByRole('complementary', { name: '任务详情', exact: true });
  const title = '列内直接配置 ' + suffix;
  await detail.getByLabel('任务标题', { exact: true }).fill(title);
  await expect(detail.getByLabel('计划日期', { exact: true })).not.toHaveValue('');
  await selectToDooOption(detail, '优先级', '高优先级');
  await expandToDooGroup(detail, '更多选项');
  await expectToDooSelection(detail, '初始状态', '进行中');
  await expect(detail.getByLabel('计划时间', { exact: true })).toHaveValue('');
  await selectToDooOption(detail, '重复', '每天');
  await detail.getByRole('button', { name: '添加提醒', exact: true }).click();
  await selectToDooOption(detail, '提醒依据', '计划时间');
  await detail.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(detail.getByRole('button', { name: '创建任务', exact: true })).not.toBeVisible();
  const data = await (
    await page.request.get(
      '/api/to-doo/state?filter=' + encodeURIComponent(JSON.stringify({ query: title })),
    )
  ).json();
  const task = data.tasks.find((t: any) => t.title === title);
  expect(task).toMatchObject({ priority: 'high', recurrence: { frequency: 'daily' } });
  expect(task.reminders).toHaveLength(1);
  const first = data.occurrences
    .filter((o: any) => o.taskId === task.id)
    .sort((a: any, b: any) => a.scheduledDate.localeCompare(b.scheduledDate))[0];
  expect(first.status).toBe('doing');
  expect(data.timeBlocks.find((b: any) => b.occurrenceId === first.id).start.time).toBeNull();
});

test('matrix menu identifies the current classification and restores automatic urgency', async ({
  page,
}, info) => {
  const title = '象限直接配置 ' + info.project.name + '-' + crypto.randomUUID();
  const list = await command(page, 'save_entity', {
    kind: 'list',
    entity: { name: '象限范围 ' + crypto.randomUUID() },
  });
  await command(page, 'create_task', {
    title,
    listId: list.ids[0],
    priority: 'high',
    importance: 'important',
    urgentOverride: false,
  });
  await page.goto('/?view=apps&app=to-doo&appSection=matrix&list=' + list.ids[0]);
  const item = app(page)
    .locator('.todo-quadrant-item')
    .filter({ has: page.getByRole('button', { name: title, exact: true }) });
  await expect(item.locator('.todo-matrix-classification')).toHaveCount(0);
  await item.getByRole('button', { name: '任务操作 ' + title, exact: true }).click();
  await page.getByText('归类象限', { exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole('menuitem', { name: '重要不紧急 ✓', exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: '紧急不重要', exact: true }).click();
  await expect(app(page).locator('.todo-quadrant-delegate')).toContainText(title);
  await item.getByRole('button', { name: '任务操作 ' + title, exact: true }).click();
  await page.getByText('归类象限', { exact: true }).filter({ visible: true }).click();
  await page.getByRole('menuitem', { name: '恢复自动紧急判断 ' + title, exact: true }).click();
  await expect(app(page).locator('.todo-quadrant-later')).toContainText(title);
  const data = await (
    await page.request.get(
      '/api/to-doo/state?filter=' + encodeURIComponent(JSON.stringify({ query: title })),
    )
  ).json();
  expect(data.tasks[0]).toMatchObject({
    priority: 'high',
    importance: 'normal',
    urgentOverride: null,
  });
});

test('mobile task tools and dates stay readable with board jumps and four reachable quadrant tabs', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const list = await command(page, 'save_entity', {
    kind: 'list',
    entity: { name: '手机任务 ' + crypto.randomUUID() },
  });
  await command(page, 'create_task', {
    title: '手机双日期行动 ' + info.project.name,
    listId: list.ids[0],
    plan: { date: new Date().toISOString().slice(0, 10), time: '14:00', timeZone: 'UTC' },
    due: { date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), time: '08:30', timeZone: 'UTC' },
  });
  await page.goto('/?view=apps&app=to-doo&appSection=board&list=' + list.ids[0]);
  const tools = app(page).getByRole('button', { name: '搜索任务', exact: true });
  await expect(tools).toBeVisible();
  await expect(page.getByRole('textbox', { name: '搜索任务', exact: true })).not.toBeVisible();
  await tools.click();
  await expect(page.getByRole('textbox', { name: '搜索任务', exact: true })).toBeVisible();
  await tools.click();
  await expect(
    app(page).getByRole('navigation', { name: '看板列概览', exact: true }),
  ).toBeVisible();
  await app(page)
    .getByRole('navigation', { name: '看板列概览', exact: true })
    .getByRole('button', { name: /进行中/ })
    .click();
  await expect(
    app(page)
      .locator('#todo-board-status-doing')
      .getByRole('heading', { name: '进行中', exact: true }),
  ).toBeInViewport();
  await app(page)
    .getByRole('navigation', { name: '看板列概览', exact: true })
    .getByRole('button', { name: /待开始/ })
    .click();
  const dates = app(page).locator('.todo-task-dates').first();
  await expect(dates).toBeVisible();
  await expect(dates).toHaveAttribute('aria-label', /计划/);
  await expect(dates).toHaveAttribute('aria-label', /截止/);
  await page.screenshot({
    path: info.outputPath('mobile-board.png'),
    fullPage: true,
    animations: 'disabled',
  });
  await selectToDooTaskView(page, '四象限');
  await expect(app(page).getByRole('navigation', { name: '象限概览', exact: true })).not.toBeVisible();
  const quadrants = app(page).locator('.todo-quadrant');
  await expect(quadrants).toHaveCount(4);
  const tabs = app(page).getByRole('tablist', { name: '切换象限' }).getByRole('tab');
  await expect(tabs).toHaveCount(4);
  for (let index = 0; index < 4; index++) {
    const tab = tabs.nth(index);
    await expect(tab).toBeInViewport({ ratio: 1 });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toHaveAttribute('aria-controls', (await quadrants.nth(index).getAttribute('id'))!);
    await expect(quadrants.nth(index)).toBeInViewport({ ratio: 1 });
    await expect(app(page).getByRole('tabpanel')).toHaveCount(1);
  }
  await page.screenshot({
    path: info.outputPath('mobile-matrix.png'),
    fullPage: true,
    animations: 'disabled',
  });
});

test('completing a filtered parent discovers its hidden child and supports cancel before cascading', async ({
  page,
}, info) => {
  const title = '筛选父项 ' + info.project.name + '-' + crypto.randomUUID();
  const list = await command(page, 'save_entity', {
    kind: 'list',
    entity: { name: '父子范围 ' + crypto.randomUUID() },
  });
  const parent = await command(page, 'create_task', { title, listId: list.ids[0] });
  const child = await command(page, 'create_task', {
    title: '隐藏的子任务 ' + crypto.randomUUID(),
    parentTaskId: parent.ids[0],
    listId: list.ids[0],
  });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&list=' + list.ids[0]);
  await expect(app(page).locator('.todo-tree')).toBeVisible();
  const toggle = app(page).getByRole('button', { name: '搜索任务', exact: true });
  if (await toggle.isVisible()) await toggle.click();
  await page.getByRole('textbox', { name: '搜索任务', exact: true }).fill(title);
  await page.getByRole('button', { name: '执行搜索', exact: true }).click();
  await page.getByRole('textbox', { name: '搜索任务', exact: true }).press('Escape');
  await app(page).locator('.todo-main[aria-busy="false"]').waitFor({ state: 'visible' });
  await expect(app(page).locator('.todo-task-row')).toHaveCount(1);
  await app(page)
    .getByRole('button', { name: '完成 ' + title, exact: true })
    .click();
  const confirm = page.getByRole('dialog', { name: '确认操作', exact: true });
  await expect(confirm).toContainText('1 个子任务');
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  let data = await (
    await page.request.get('/api/to-doo/state?taskIds=' + parent.ids[0] + '&includeTree=true')
  ).json();
  expect(
    data.occurrences
      .filter((o: any) => [parent.ids[0], child.ids[0]].includes(o.taskId))
      .map((o: any) => o.status),
  ).toEqual(['todo', 'todo']);
  await app(page)
    .getByRole('button', { name: '完成 ' + title, exact: true })
    .click();
  await confirm.getByRole('button', { name: '确认', exact: true }).click();
  await expect(confirm).not.toBeVisible();
  await expect
    .poll(async () => {
      data = await (
        await page.request.get('/api/to-doo/state?taskIds=' + parent.ids[0] + '&includeTree=true')
      ).json();
      return data.occurrences
        .filter((o: any) => [parent.ids[0], child.ids[0]].includes(o.taskId))
        .map((o: any) => o.status);
    })
    .toEqual(['done', 'done']);
});
