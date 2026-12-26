import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { selectToDooQuickView } from '../support/to-doo-navigation';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('勾选先反馈，拒绝后还原，重试和撤销各只写一次', async ({ page }, info) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const title = '交互回归-' + crypto.randomUUID();
  const command = async (action: string, payload: object) => {
    const response = await page.request.post('/api/to-doo/commands', {
      headers: { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token },
      data: { action, payload, requestId: crypto.randomUUID() },
    });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const list = await command('save_entity', { kind: 'list', entity: { name: title } });
  await command('create_task', { title, listId: list.ids[0] });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&list=' + list.ids[0]);
  const check = page.getByRole('button', { name: '完成 ' + title, exact: true });
  await expect(check).toBeVisible();
  await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
  const calls: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/to-doo/commands' || path === '/api/to-doo/state')
      calls.push(request.method());
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    '**/api/to-doo/commands',
    async (route) => {
      await held;
      await route.fulfill({ status: 400, json: { error: '模拟保存失败' } });
    },
    { times: 1 },
  );
  try {
    await check.click();
    await expect(check).toHaveAttribute('aria-pressed', 'true');
    await expect(check).toHaveAttribute('aria-busy', 'true');
    await expect(check).toBeDisabled();
    await expect(page.locator('.todo-transient-feedback')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(check).toHaveAttribute('aria-pressed', 'false');
  await expect(check).toBeEnabled();
  await check.click();
  const feedback = page.getByRole('status').filter({ hasText: '已完成「' + title + '」' });
  await feedback.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(check).toBeEnabled();
  await expect(check).toHaveAttribute('aria-pressed', 'false');
  expect(calls).toEqual(['POST', 'POST', 'POST']);
});

test('在习惯和专注间切换时，历史和项目每次只读取一次', async ({ page }) => {
  await page.goto('/?view=apps&app=to-doo&appSection=habits');
  await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
  const reads: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/to-doo/focus/history') reads.push('history');
    if (url.pathname === '/api/to-doo/state' && url.searchParams.get('kind') === 'focusTopic')
      reads.push('topics');
  });
  for (let turn = 0; turn < 2; turn++) {
    await selectToDooQuickView(page, '专注');
    await expect(page.getByRole('region', { name: '专注计时器' })).toBeVisible();
    await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
    await expect.poll(() => reads.length).toBe(2);
    await selectToDooQuickView(page, '习惯');
    await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
    expect(reads.sort()).toEqual(['history', 'topics']);
    reads.length = 0;
  }
});

async function seedList(page: import('@playwright/test').Page, child = false) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const send = async (action: string, payload: object) => {
    const response = await page.request.post('/api/to-doo/commands', {
      headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
      data: { action, payload, requestId: crypto.randomUUID() },
    });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const prefix = crypto.randomUUID().slice(0, 8);
  const listId = (await send('save_entity', { kind: 'list', entity: { name: '验证-' + prefix } }))
    .ids[0];
  const due = { date: new Date().toISOString().slice(0, 10), time: null, timeZone: 'UTC' };
  const titles = ['第一项', '第二项', '第三项'].map((name) => name + prefix);
  const parent = await send('create_task', { title: titles[0], listId, due });
  const id = parent.ids[0];
  await send('create_task', {
    title: titles[1],
    listId,
    ...(child ? { parentTaskId: id } : { due }),
  });
  await send('create_task', { title: titles[2], listId, due });
  return { listId, titles, id };
}

test('前一条未保存时可连续勾选，切换今天后显示最终结果', async ({ page }) => {
  const { listId, titles } = await seedList(page);
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all&list=' + listId);
  const check = (i: number) => page.getByRole('button', { name: '完成 ' + titles[i], exact: true });
  await expect(check(0)).toBeVisible();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writes: string[] = [];
  await page.route('**/api/to-doo/commands', async (route) => {
    writes.push(route.request().postDataJSON().payload.id);
    await held;
    await route.continue();
  });
  try {
    await check(0).click();
    await expect.poll(() => writes.length).toBe(1);
    await check(1).click();
    for (const i of [0, 1]) {
      await expect(check(i)).toHaveAttribute('aria-pressed', 'true');
      await expect(check(i)).toBeDisabled();
    }
    await selectToDooQuickView(page, '今天');
    expect(writes).toHaveLength(1);
  } finally {
    release();
  }
  await expect.poll(() => writes.length).toBe(2);
  await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
  await expect(check(0)).toHaveCount(0);
  await expect(check(1)).toHaveCount(0);
  await expect(check(2)).toBeVisible();
  const data = await (await page.request.get('/api/to-doo/state?listIds=' + listId)).json();
  expect(
    data.occurrences
      .filter((row: { status: string }) => row.status === 'done')
      .map((row: { id: string }) => row.id)
      .sort(),
  ).toEqual([...writes].sort());
});

test('在今天里改父任务标题后，详情保留未排期的子任务，列表仍按日期筛选', async ({ page }) => {
  const { listId, titles, id } = await seedList(page, true);
  await page.goto(
    '/?view=apps&app=to-doo&appSection=tasks&taskFilter=today&list=' + listId + '&task=' + id,
  );
  const detail = page.getByRole('complementary', { name: '任务详情', exact: true });
  const child = detail.getByRole('button', { name: titles[1], exact: true });
  await expect(child).toBeVisible();
  const title = detail.getByLabel('任务标题', { exact: true });
  await title.fill(titles[0] + ' 修改');
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith('/api/to-doo/commands') &&
      r.request().postDataJSON().action === 'update_task',
  );
  await detail.getByRole('button', { name: '保存任务', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(detail.getByText('已保存', { exact: true })).toBeVisible();
  await expect(child).toBeVisible();
  await expect(
    page.locator('.todo-task-list-panel').getByRole('button', { name: titles[1], exact: true }),
  ).toHaveCount(0);
});
