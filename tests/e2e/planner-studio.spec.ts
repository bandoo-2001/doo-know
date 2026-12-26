import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test('planner previews a task after a conflicting event and writes its exact accepted time only once', async ({
  page,
  context,
  baseURL,
}, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const post = async (action: string, payload: Record<string, unknown>) => {
    const res = await page.request.post('/api/to-doo/commands', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf.token },
      data: { requestId: crypto.randomUUID(), action, payload },
    });
    expect(res.ok(), (await res.text()).slice(0, 200)).toBe(true);
    return (await res.json()).ids[0];
  };
  const title = '排期验收-' + info.project.name + '-' + crypto.randomUUID();
  const task = await post('create_task', { title, estimateMinutes: 30 });
  const snapshot = async () => (await page.request.get('/api/to-doo/state?taskIds=' + task)).json();
  const initial = await snapshot();
  const day = new Date(Date.parse(initial.now) + 40 * 86400000).toISOString().slice(0, 10);
  const timeZone = initial.settings.timeZone;
  await post('save_entity', {
    kind: 'calendarEvent',
    entity: {
      title: '排期占用',
      uid: crypto.randomUUID(),
      start: { date: day, time: '09:00', timeZone },
      end: { date: day, time: '09:30', timeZone },
    },
  });
  await page.goto('/?view=apps');
  await page.getByRole('button', { name: /个人工作台 · 项目空间/ }).click();
  const area = page.locator('.studio');
  await area.getByRole('button', { name: '排期与统计', exact: true }).click();
  const panel = area.locator('.studio-planning');
  await expect(panel.getByRole('heading', { name: '两周甘特图与工作量' })).toBeVisible();
  const more = panel.getByRole('button', { name: '载入其余记录' });
  if (await more.isVisible()) await more.click();
  await panel.getByLabel('计划日期', { exact: true }).fill(day);
  await panel.getByLabel('筛选显示的任务').fill(title);
  const choice = panel.getByRole('button', { name: new RegExp('^' + title + ' .*30 分钟') });
  await choice.click();
  const slot = panel.getByRole('button', { name: '09:00', exact: true });
  await expect(slot).toBeEnabled();
  if (info.project.name === 'desktop') await choice.dragTo(slot);
  else await slot.click();
  await expect(panel.getByText('待确认安排 · 1 项')).toBeVisible();
  await expect(panel.getByText(new RegExp(day + ' 09:30 .*' + title))).toBeVisible();
  expect((await snapshot()).timeBlocks).toHaveLength(0);
  await panel.getByRole('button', { name: '确认写入', exact: true }).click();
  await expect
    .poll(async () => (await snapshot()).timeBlocks)
    .toMatchObject([{ start: { date: day, time: '09:30', timeZone }, durationMinutes: 30 }]);
  await expect(panel.getByText('待确认安排 · 1 项')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('a habit page version change restarts from page one and never renders the abandoned partial read', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const requests: string[] = [];
  await page.route('**/api/to-doo/state?kind=habitEntry&**', async (route) => {
    const url = new URL(route.request().url());
    const cursor = url.searchParams.get('cursor') || 'first';
    requests.push(cursor);
    const fetchUrl = new URL(url);
    fetchUrl.searchParams.delete('cursor');
    const result = await route.fetch({ url: fetchUrl.href });
    const data = await result.json();
    data.page = { ...data.page, nextCursor: requests.length === 1 ? 'changed-under-reader' : null };
    data.version = requests.length === 1 ? 'r1' : 'r2';
    data.habitEntries = [];
    await route.fulfill({ response: result, json: data });
  });
  await page.goto('/?view=apps&app=to-doo&appSection=habits');
  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(3);
  expect(requests.slice(0, 3)).toEqual(['first', 'changed-under-reader', 'first']);
  await expect(page.getByRole('button', { name: '重试读取习惯记录' })).toHaveCount(0);
  await expect(page.getByText('读取期间记录有更新', { exact: false })).toHaveCount(0);
});

test('a newly paired watch can receive reminders only after a per-device grant and loses access on disable', async ({
  page,
  context,
  playwright,
  baseURL,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const watch = await playwright.request.newContext({ baseURL });
  try {
    const request = await watch.post('/api/to-doo/watch/v1/pair/start', { data: {} });
    const { userCode, deviceCode } = await request.json();
    await page.goto('/?view=apps&app=to-doo&appSection=settings');
    await page.getByRole('tab', { name: '提醒与连接' }).click();
    await page.getByRole('tab', { name: '手表', exact: true }).click();
    const panel = page.getByRole('region', { name: '手表配对', exact: true });
    await panel.getByLabel('手表配对码').fill(userCode);
    const approval = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/to-doo/watch/devices/approve' &&
        r.request().method() === 'POST',
    );
    await panel.getByRole('button', { name: '授权手表', exact: true }).click();
    const id = (await (await approval).json()).id as string;
    const token = (
      await (await watch.post('/api/to-doo/watch/v1/pair/claim', { data: { deviceCode } })).json()
    ).token;
    const read = async () =>
      (
        await (
          await watch.get('/api/to-doo/watch/v1/state', {
            headers: { authorization: 'Bearer ' + token },
          })
        ).json()
      ).reminders;
    expect(await read()).toBeUndefined();
    const device = panel.locator('.todo-setting-row').filter({ hasText: id.slice(-6) });
    await device.getByRole('button', { name: '开启手表提醒', exact: true }).click();
    await page
      .getByRole('dialog', { name: '开启手表提醒' })
      .getByRole('button', { name: '确认' })
      .click();
    await expect(device.getByRole('button', { name: '停用手表提醒' })).toBeVisible();
    expect(Array.isArray(await read())).toBe(true);
    await device.getByRole('button', { name: '停用手表提醒' }).click();
    await expect(device.getByRole('button', { name: '开启手表提醒' })).toBeVisible();
    expect(await read()).toBeUndefined();
    await device.getByRole('button', { name: '解除配对' }).click();
    await page
      .getByRole('dialog', { name: '解除手表配对' })
      .getByRole('button', { name: '确认' })
      .click();
    await expect(device).toHaveCount(0);
  } finally {
    await watch.dispose();
  }
});
