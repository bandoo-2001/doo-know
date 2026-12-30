import { openToDooDirectory, closeToDooDirectory } from '../support/to-doo-navigation';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { selectToDooContext } from '../support/to-doo-navigation';
import { notificationPlans, reminderEventId } from '../../packages/core/to-doo/notifications';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function command(page: any, action: string, payload: unknown) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const response = await page.request.post('/api/to-doo/commands', {
    timeout: 60000,
    headers: {
      origin: `http://127.0.0.1:${process.env.DOOKNOW_E2E_WEB_PORT || 4179}`,
      'x-csrf-token': csrf.token,
    },
    data: { requestId: crypto.randomUUID(), action, payload },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

test('recent notifications and mark-all include unread records beyond the first 200', async ({
  page,
}) => {
  test.setTimeout(120000);
  const source = await command(page, 'create_task', { title: '历史通知来源' });
  const snapshot = source.snapshot,
    at = Date.parse(snapshot.now),
    prefix = 'notice-' + crypto.randomUUID().slice(0, 8);
  const unreadBefore = snapshot.reminderUnreadCount;
  expect(unreadBefore).toBeGreaterThanOrEqual(0);
  const record = (id: string, time: number, extra = {}) => ({
    id,
    sourceType: 'task',
    sourceId: source.ids[0],
    occurrenceKey: 'once',
    scheduleRevision: 'old-rule',
    ruleId: 'old-rule',
    scheduledAt: new Date(time).toISOString(),
    firstRaisedAt: new Date(time).toISOString(),
    userState: 'unread',
    title: id,
    ...extra,
  });
  const ids = Array.from({ length: 205 }, (_, index) => prefix + '-' + index);
  ids.push(prefix + '-latest', prefix + '-future');
  await command(page, 'import_entities', {
    entities: [
      ...ids.slice(0, 205).map((id, index) => ({
        kind: 'reminderEvent',
        entity: record(id, at - (206 - index) * 60000),
      })),
      { kind: 'reminderEvent', entity: record(prefix + '-latest', at) },
      {
        kind: 'reminderEvent',
        entity: record(prefix + '-future', at + 86400000, { firstRaisedAt: null }),
      },
    ],
  });
  await page.goto('/?view=apps&app=to-doo&appSection=notifications');
  const app = page.getByRole('region', { name: 'To Doo 行动工作空间', exact: true });
  await expect(app.locator('.todo-notification').first()).toContainText(prefix + '-latest');
  const directory = await openToDooDirectory(page);
  const badge = directory.getByRole('button', { name: '通知', exact: true }).locator('small, .todo-module-unread');
  await expect(badge).toBeVisible();
  const unreadCount = unreadBefore + 206;
  if ((await badge.getAttribute('class'))?.includes('todo-module-unread')) {
    await expect(badge).toHaveText(unreadCount > 99 ? '99+' : String(unreadCount));
    await expect(badge).toHaveAttribute('aria-label', unreadCount + ' 条未读');
  } else await expect(badge).toHaveText(String(unreadCount));
  await closeToDooDirectory(page);
  // The last six unread reminders share the same source but fall beyond the initial window.
  await app.getByRole('button', { name: '按来源合并' }).click();
  const merged = app.getByRole('button', { name: prefix + '-latest', exact: true });
  await expect(merged).toHaveAttribute('aria-description', '206 条提醒，206 条未读');
  await expect(merged).toHaveAttribute('aria-expanded', 'false');
  await app.getByRole('button', { name: '按日期查看' }).click();
  await app.getByRole('button', { name: '全部标为已读', exact: true }).click();
  await expect
    .poll(
      async () => {
        const data = await (
          await page.request.get(
            '/api/to-doo/state?kind=reminderEvent&limit=500&ids=' + ids.join(','),
          )
        ).json();
        return data.reminderEvents.filter(
          (row: any) => row.id !== prefix + '-future' && row.userState === 'unread',
        ).length;
      },
      { timeout: 45000 },
    )
    .toBe(0);
  const final = await (
    await page.request.get('/api/to-doo/state?kind=reminderEvent&ids=' + prefix + '-future')
  ).json();
  expect(final.reminderEvents[0].userState).toBe('unread');
  await selectToDooContext(page, '全部');
  const latest = app.locator('.todo-notification').filter({ hasText: prefix + '-latest' });
  await expect(latest.getByRole('button', { name: '更多提醒操作', exact: true })).toBeVisible();
  await latest.getByRole('button', { name: '更多提醒操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '忽略提醒', exact: true }).click();
  await app.getByRole('button', { name: '其他通知状态', exact: true }).click();
  await page.getByRole('menuitem', { name: '忽略', exact: true }).click();
  const ownedIgnored = app.locator('.todo-notification').filter({ hasText: prefix });
  await expect(ownedIgnored).toHaveCount(1);
  await expect(ownedIgnored).toContainText(prefix + '-latest');
  const ignored = await (
    await page.request.get('/api/to-doo/state?kind=reminderEvent&ids=' + prefix + '-latest')
  ).json();
  expect(ignored.reminderEvents[0].userState).toBe('dismissed');
  await selectToDooContext(page, '未读');
  await expect(app.locator('.todo-notification')).toHaveCount(0);
});

test('a recurring task notification opens its own execution rather than the first task execution', async ({
  page,
}) => {
  const state = await (await page.request.get('/api/to-doo/state')).json();
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: state.settings.timeZone }).format(
    new Date(state.now),
  );
  const shift = (days: number) =>
    new Date(Date.parse(today + 'T12:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  const created = await command(page, 'create_task', {
    title: '通知对应的重复任务',
    recurrence: {
      id: 'notice-series-' + crypto.randomUUID().slice(0, 8),
      frequency: 'daily',
      anchorDate: shift(-2),
      until: shift(-1),
      time: '10:00',
      timeZone: state.settings.timeZone,
    },
    reminders: [{ id: 'due-rule', anchor: 'due', offsetMinutes: 0 }],
  });
  const taskId = created.ids[0];
  const detail = await (
    await page.request.get('/api/to-doo/state?taskIds=' + taskId + '&includeTree=true')
  ).json();
  const target = detail.occurrences.find(
    (row: any) => row.taskId === taskId && row.scheduledDate === shift(-1),
  );
  expect(target).toBeTruthy();
  const plan = notificationPlans(detail, new Date(detail.now)).find(
    (row) =>
      row.sourceType === 'task' && row.sourceId === taskId && row.occurrenceKey === target.cycleKey,
  )!;
  expect(plan).toBeTruthy();
  const id = reminderEventId(plan),
    title = '对应第二次执行的通知';
  // The scheduler can materialize this past-due occurrence between the read and the write.
  await expect(async () => {
    const response = await page.request.get('/api/to-doo/state?kind=reminderEvent&ids=' + id);
    expect(response.ok()).toBe(true);
    const existing = (await response.json()).reminderEvents.find((row: { id: string }) => row.id === id);
    await command(page, 'save_entity', {
      kind: 'reminderEvent',
      entity: { ...plan, id, title, firstRaisedAt: detail.now, userState: 'acknowledged' },
      expectedRevision: existing?.revision,
    });
  }).toPass({ timeout: 5000 });
  await page.goto('/?view=apps&app=to-doo&appSection=notifications');
  const app = page.getByRole('region', { name: 'To Doo 行动工作空间', exact: true });
  await app
    .locator('.todo-notification')
    .filter({ hasText: title })
    .getByRole('button', { name: '查看任务', exact: true })
    .click();
  await expect.poll(() => new URL(page.url()).searchParams.get('occurrence')).toBe(target.id);
  await expect(
    app
      .getByRole('complementary', { name: '任务详情', exact: true })
      .getByLabel('任务标题', { exact: true }),
  ).toHaveValue('通知对应的重复任务');
});
