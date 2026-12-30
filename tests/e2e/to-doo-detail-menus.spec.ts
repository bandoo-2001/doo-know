import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { authenticateVisualContext } from '../support/to-doo-visual-fixture';
import {
  completeToDooDetailProperty,
  openToDooDetailProperty,
} from '../support/to-doo-detail-controls';

test.beforeEach(async ({ context }) => authenticateVisualContext(context));
const button = (el: Locator, name: string) => el.getByRole('button', { name, exact: true });
const properties = ['四象限归类', '任务附件', '完成标准与成果', '其他属性', '推进记录', '操作历史'];
const detailUrl = '/?view=apps&app=to-doo&appSection=tasks&taskFilter=all&task=';

async function create(page: Page, action: string, payload: Record<string, unknown>) {
  const { token } = await (await page.request.get('/api/security/csrf')).json();
  const result = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': token },
    data: { requestId: crypto.randomUUID(), action, payload },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).ids[0] as string;
}

async function expectEntries(menu: Locator, labels: string[]) {
  await expect(menu).toBeVisible();
  await expect(menu.locator(':scope > li')).toHaveText(labels);
  await expect(menu).toBeInViewport({ ratio: 1 });
}

test('task status stays in the heading without adding a row to the schedule', async ({
  page,
  isMobile,
}, info) => {
  const title = '操作系统概述、网络模型与子网划分（第 3、4 章） · 120 分钟';
  const listId = await create(page, 'save_entity', {
    kind: 'list',
    entity: { name: '计算机基础与网络复习计划', icon: '📚' },
  });
  await create(page, 'create_task', { title: '备考复盘', listId });
  const date = { date: new Date().toISOString().slice(0, 10), timeZone: 'UTC' };
  const id = await create(page, 'create_task', {
    title,
    listId,
    initialStatus: 'skipped',
    plan: date,
    due: date,
    description: '## 复习要点\n\n- 操作系统概述\n- 网络模型与子网划分',
  });
  await page.goto(detailUrl + id);
  const detail = page.getByRole('complementary', { name: '任务详情' });
  const header = detail.locator('.todo-reader-header');
  const status = header.locator('[data-kind="status"]');
  const schedule = detail.getByRole('group', { name: '任务安排' });
  const input = detail.getByLabel('任务标题', { exact: true });
  await expect(input).toHaveValue(title);
  await expect(status).toHaveText('已跳过');
  await expect(header.getByRole('group', { name: '按列表顺序浏览' })).toBeVisible();
  await expect(schedule.locator('[data-kind="status"]')).toHaveCount(0);
  for (const width of isMobile ? [390, 320] : [1880, 1280]) {
    await page.setViewportSize({ width, height: isMobile ? 844 : 960 });
    await expect(status).toBeInViewport({ ratio: 1 });
    await expect(header.locator('.todo-reader-title')).toBeVisible({ visible: width > 320 });
    const [list, priority, plan, due] = await schedule.getByRole('button').evaluateAll(
      (buttons) => buttons.map((button) => button.getBoundingClientRect()),
    );
    expect(list.top).toBeCloseTo(priority.top, 0);
    expect(plan.top).toBeCloseTo(due.top, 0);
    expect(plan.top - list.bottom).toBeLessThanOrEqual(6);
    const box = (await detail.boundingBox())!;
    await page.screenshot({
      path: info.outputPath('status-' + width + '.png'),
      animations: 'disabled',
      scale: 'css',
      clip: { ...box, height: Math.ceil(due.bottom - box.y + 16) },
    });
    await input.fill(title + '（修改）');
    await expect(header).toContainText('未保存的更改');
    await expect(status).toBeInViewport({ ratio: 1 });
    expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await input.fill(title);
    await input.blur();
    await expect(header).toContainText('已保存');
  }
});

test('a recurring task shows its status once in the selected record', async ({ page }) => {
  const anchorDate = new Date().toISOString().slice(0, 10);
  const id = await create(page, 'create_task', {
    title: '每日阅读',
    initialStatus: 'skipped',
    recurrence: { id: crypto.randomUUID(), frequency: 'daily', anchorDate, count: 2 },
  });
  const state = await (await page.request.get('/api/to-doo/state?taskIds=' + id)).json();
  const skipped = state.occurrences.find((row: { status: string }) => row.status === 'skipped');
  await page.goto(detailUrl + id + '&occurrence=' + skipped.id);
  const detail = page.getByRole('complementary', { name: '任务详情' });
  await expect(detail.locator('.ant-select-selection-item')).toContainText('已跳过');
  await expect(detail.locator('[data-kind="status"]')).toHaveCount(0);
});

test('task reader menus omit primary controls and preserve edit, status and safe cancellation', async ({
  page,
  isMobile,
}, info) => {
  await page.setViewportSize(
    isMobile ? { width: 390, height: 844 } : { width: 1920, height: 1000 },
  );
  const listId = await create(page, 'save_entity', {
    kind: 'list',
    entity: { name: '系统架构学习' },
  });
  const title = '操作系统概述';
  const id = await create(page, 'create_task', {
    title,
    listId,
    description: '## 复习要点\n\n- 文件管理与磁盘调度\n- 进程调度与同步',
  });
  await page.goto(detailUrl + id);
  const detail = page.getByRole('complementary', { name: '任务详情' });
  await expect(detail.getByLabel('任务标题', { exact: true })).toHaveValue(title);
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.url().endsWith('/api/to-doo/commands')) writes.push(req.method());
  });
  const shot = async (name: string) => {
    const box = (await detail.boundingBox())!;
    await page.screenshot({
      path: info.outputPath(name + '.png'),
      animations: 'disabled',
      scale: 'css',
      clip: box,
    });
  };
  for (const name of [
    '编辑优先级',
    '编辑截止日期',
    '编辑计划日期',
    '编辑任务提醒',
    '编辑重复规则',
    '编辑关联资料',
    '关闭任务详情',
    '专注',
  ])
    await expect(button(detail, name)).toBeVisible();
  await expect(detail.locator('.todo-detail-context button')).toContainText('系统架构学习');
  await expect(detail.getByRole('button', { name: /添加子任务/ })).toHaveCount(1);
  await expect(detail.locator('.todo-detail-footer button')).toHaveCount(3);
  const props = page.locator('.todo-task-properties-menu:visible .ant-dropdown-menu');
  await button(detail, '更多任务属性').click();
  await expectEntries(props, properties);
  await shot('properties');
  await page.keyboard.press('Escape');
  await expect(props).toBeHidden();
  await expect(detail).toBeVisible();
  await button(detail, '更多任务属性').click();
  await props.getByText('完成标准与成果', { exact: true }).click();
  const results = page.getByRole('dialog', { name: '完成标准与成果', exact: true });
  await results
    .getByRole('textbox', { name: '完成标准', exact: true })
    .fill('能解释不同调度策略的取舍');
  await completeToDooDetailProperty(page);
  await expect(button(detail, '编辑完成标准与成果')).toContainText('调度策略');
  await button(detail, '更多任务属性').click();
  await expectEntries(
    props,
    properties.filter((label) => label !== '完成标准与成果'),
  );
  await button(detail, '更多任务属性').click();
  await openToDooDetailProperty(page, 'results');
  await results.getByRole('textbox', { name: '完成标准', exact: true }).fill('');
  await completeToDooDetailProperty(page);
  await expect(button(detail, '编辑完成标准与成果')).toHaveCount(0);
  await expect(button(detail, '更多任务属性')).toBeFocused();
  await button(detail, '更多任务属性').click();
  await expectEntries(props, properties);
  await button(detail, '更多任务属性').click();
  const actions = page.locator('.todo-detail-actions-menu:visible > .ant-dropdown-menu');
  await button(detail, '更多操作').click();
  await expectEntries(actions, ['状态', '创建副本', '归档任务', '删除']);
  const pane = (await detail.boundingBox())!;
  expect((await actions.boundingBox())!.x).toBeGreaterThanOrEqual(pane.x - 1);
  await shot('actions');
  await actions.getByText('状态', { exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '进行中', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toBeHidden();
  await expect(page.getByRole('menuitem', { name: '进行中', exact: true })).toBeHidden();
  await expect(detail).toBeVisible();
  await button(detail, '更多操作').click();
  await actions.getByText('删除', { exact: true }).click();
  const confirm = page.getByRole('dialog').filter({ hasText: '将任务及其子任务移入回收站' });
  await expect(confirm).toBeVisible();
  await button(confirm, '取消').click();
  await expect(detail).toBeVisible();
  expect(writes).toEqual([]);
});

test('child tasks keep the explicit detach action and rows keep their full shortcuts', async ({
  page,
  isMobile,
}, info) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 568 } : { width: 1440, height: 900 });
  const parentTaskId = await create(page, 'create_task', { title: '学习计划' });
  const id = await create(page, 'create_task', { parentTaskId, title: '复习磁盘调度' });
  await page.goto(detailUrl + id);
  const detail = page.getByRole('complementary', { name: '任务详情' });
  await button(detail, '更多操作').click();
  const menu = page.locator('.todo-detail-actions-menu:visible > .ant-dropdown-menu');
  await expectEntries(menu, ['状态', '移出父任务', '创建副本', '归档任务', '删除']);
  await page.screenshot({
    path: info.outputPath('child.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await page.keyboard.press('Escape');
  await button(detail, '关闭任务详情').click();
  await expect(detail).toBeHidden();
  await page.getByRole('button', { name: '任务操作 学习计划', exact: true }).first().click();
  const row = page.locator('.todo-task-menu-popup:visible > .ant-dropdown-menu');
  for (const label of ['安排时间', '优先级', '打开任务详情', '添加子任务', '移动到', '转到专注'])
    await expect(row.getByText(label, { exact: true })).toBeVisible();
});
