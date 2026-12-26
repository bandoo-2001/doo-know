import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { selectToDooContext, selectToDooQuickView } from '../support/to-doo-navigation';

test.use({ sourceEditorPreference: true });
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

function workspace(page: Page) {
  return page.getByRole('region', { name: 'To Doo 行动工作空间', exact: true });
}
async function post(page: Page, path: string, data: object) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const response = await page.request.post(path, {
    headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
    data,
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
function command(page: Page, action: string, payload: object) {
  return post(page, '/api/to-doo/commands', { requestId: crypto.randomUUID(), action, payload });
}
function entity(page: Page, kind: string, record: object) {
  return command(page, 'save_entity', { kind, entity: record });
}

test('a lost note-capture response can be replayed after reload without creating a second task', async ({ page }) => {
  test.setTimeout(90000);
  const note = await post(page, '/api/notes', { folderPath: '00-Inbox', fileName: 'capture-retry.md',
    content: '# 从资料跟进\n', requestId: crypto.randomUUID() });
  const url = '/?note=' + encodeURIComponent(note.id);
  const dialog = page.getByRole('dialog', { name: '从资料创建任务', exact: true });
  const title = dialog.getByRole('textbox', { name: '任务标题', exact: true });
  async function openCapture() {
    const more = page.getByRole('button', { name: '更多操作', exact: true });
    await expect(more).toBeVisible({ timeout: 30000 });
    await more.click();
    await page.getByRole('button', { name: '创建关联任务', exact: true }).click();
    await expect(dialog).toBeVisible();
  }
  await page.goto(url);
  await openCapture();
  await title.fill('从同一笔记继续');
  let taskId = '', submitted: unknown;
  await page.route('**/api/to-doo/commands', async route => {
    submitted = route.request().postDataJSON();
    const saved = await route.fetch();
    expect(saved.status()).toBe(200);
    taskId = (await saved.json()).ids[0];
    await route.fulfill({ status: 502, json: { error: '测试中的回执丢失' } });
  }, { times: 1 });
  await dialog.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect(dialog).toContainText('测试中的回执丢失');
  await expect(title).toBeDisabled();
  await dialog.getByRole('button', { name: '稍后处理', exact: true }).click();
  await page.reload();
  await openCapture();
  await expect(title).toHaveValue('从同一笔记继续');
  const retry = page.waitForRequest(request =>
    request.method() === 'POST' && request.url().endsWith('/api/to-doo/commands'));
  await dialog.getByRole('button', { name: '重试原提交', exact: true }).click();
  expect((await retry).postDataJSON()).toEqual(submitted);
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(taskId);
  const query = new URLSearchParams({ kind: 'task', filter: JSON.stringify({ query: '从同一笔记继续' }) });
  const result = await (await page.request.get('/api/to-doo/state?' + query)).json();
  expect(result.tasks.map((task: { id: string }) => task.id)).toEqual([taskId]);
});

test('habit and anniversary notifications open the exact item and date', async ({ page }) => {
  test.setTimeout(90000);
  const state = await (await page.request.get('/api/to-doo/state?kind=settings')).json();
  const yesterday = new Date(Date.parse(state.now) - 86400000);
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: state.settings.timeZone }).format(yesterday);
  const habit = await entity(page, 'habit', { name: '收到提醒的跑步', timeZone: state.settings.timeZone, startDate: '2025-01-01' });
  const anniversary = await entity(page, 'anniversary', { name: '收到提醒的里程碑', date, calendar: 'gregorian' });
  for (const [sourceType, sourceId, title] of [
    ['habit', habit.ids[0], '核对昨天的跑步提醒'],
    ['anniversary', anniversary.ids[0], '核对昨天的里程碑提醒'],
  ]) await entity(page, 'reminderEvent', {
    sourceType, sourceId, title, occurrenceKey: date, scheduleRevision: 'regression', ruleId: 'regression',
    scheduledAt: yesterday.toISOString(), firstRaisedAt: yesterday.toISOString(), userState: 'acknowledged',
  });
  const app = workspace(page);
  const notifications = '/?view=apps&app=to-doo&appSection=notifications';
  await page.goto(notifications);
  await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  await app.locator('.todo-notification').filter({ hasText: '核对昨天的跑步提醒' })
    .getByRole('button', { name: '查看习惯', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('habit')).toBe(habit.ids[0]);
  await expect(app.locator('.todo-habit-detail-slot')).toContainText('收到提醒的跑步');
  await expect(app.getByRole('button', { name: '回到今天', exact: true })).toBeVisible();
  await page.reload();
  await expect(app.locator('.todo-habit-detail-slot')).toContainText('收到提醒的跑步', { timeout: 30000 });
  expect(new URL(page.url()).searchParams.get('date')).toBe(date);

  await page.goto(notifications);
  await app.locator('.todo-notification').filter({ hasText: '核对昨天的里程碑提醒' })
    .getByRole('button', { name: '查看纪念日', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('anniversary')).toBe(anniversary.ids[0]);
  const card = app.getByRole('article', { name: '纪念日 收到提醒的里程碑', exact: true });
  await expect(card.locator('details[open]')).toContainText('提醒日期 ' + date);
});

test('today advances at midnight and completed history includes older scheduled tasks', async ({ page }) => {
  test.setTimeout(90000);
  const state = await (await page.request.get('/api/to-doo/state?kind=settings')).json();
  await command(page, 'save_entity', { kind: 'settings', entity: { ...state.settings, timeZone: 'UTC' }, expectedRevision: state.settings.revision });
  const date = state.now.slice(0, 10);
  const next = new Date(Date.parse(date + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
  const due = (day: string) => ({ date: day, time: null, timeZone: 'UTC' });
  await command(page, 'create_task', { title: '午夜前的任务', due: due(date) });
  await command(page, 'create_task', { title: '午夜后的任务', due: due(next) });
  const old = await command(page, 'create_task', { title: '今天才完成的旧任务', due: due('2024-01-01') });
  const rows = await (await page.request.get('/api/to-doo/state?kind=occurrence&taskIds=' + old.ids[0])).json();
  const occurrence = rows.occurrences[0];
  await command(page, 'set_occurrence_status', { id: occurrence.id, expectedRevision: occurrence.revision, status: 'done' });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks');
  const app = workspace(page);
  await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  async function setDate(instant: string) {
    await page.clock.setFixedTime(new Date(instant));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  }
  await setDate(date + 'T23:58:00Z');
  await selectToDooQuickView(page, '今天');
  await expect(app.getByRole('button', { name: '午夜前的任务', exact: true })).toBeVisible();
  await setDate(next + 'T00:03:00Z');
  await expect(app.getByRole('button', { name: '午夜后的任务', exact: true })).toBeVisible();
  await expect(app.getByRole('button', { name: '午夜前的任务', exact: true })).toHaveCount(0);
  await selectToDooQuickView(page, '已完成');
  await expect(app.getByRole('button', { name: '今天才完成的旧任务', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const menu = app.getByRole('button', { name: '功能导航', exact: true });
  await expect(menu).toHaveCount(1);
  await expect(app.getByRole('navigation', { name: 'To Doo 快捷导航' }).getByRole('button', { name: '功能导航' })).toBeVisible();
  await menu.click();
  await expect(app.getByRole('dialog', { name: '功能导航', exact: true })).toBeVisible();
});

test('the JSON file picker uploads an export and opens the normal preview', async ({ page }) => {
  await command(page, 'create_task', { title: '迁移回归任务' });
  const exported = await page.request.get('/api/to-doo/export?format=json');
  expect(exported.ok()).toBe(true);
  const content = (await exported.json()).content;
  await page.goto('/?view=apps&app=to-doo&appSection=settings');
  const app = workspace(page);
  await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false', { timeout: 30000 });
  await selectToDooContext(page, '数据与恢复');
  await app.getByRole('tab', { name: '导入', exact: true }).click();
  await app.getByLabel('选择导入文件', { exact: true }).setInputFiles({
    name: 'to-doo.json', mimeType: 'application/json', buffer: Buffer.from(content),
  });
  const chunk = page.waitForResponse(response => /\/import\/json-upload\/[^/]+\/chunk\?/.test(response.url()));
  await app.getByRole('button', { name: '预览导入', exact: true }).click();
  expect((await chunk).status()).toBe(200);
  await expect(app.locator('.todo-import-preview')).toContainText('项重复');
});
