import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { authenticateVisualContext } from '../support/to-doo-visual-fixture';
import { showSidebar } from '../support/settings-navigation';
import { openToDooDirectory, closeToDooDirectory } from '../support/to-doo-navigation';

test.beforeEach(async ({ context }) => authenticateVisualContext(context));
test.setTimeout(60000);

const button = (root: Locator | Page, name: string) =>
  root.getByRole('button', { name, exact: true });
const section = '/?view=apps&app=to-doo&appSection=';
const options = { animations: 'disabled', scale: 'css' } as const;

async function command(page: Page, action: string, payload: unknown) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const result = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
    data: { requestId: crypto.randomUUID(), action, payload },
  });
  expect(result.ok(), await result.text()).toBeTruthy();
  return result.json();
}

test('another tab keeps new pins, custom groups, undo, reset and density in sync', async ({
  page,
  context,
}, info) => {
  const other = await context.newPage();
  for (const tab of [page, other]) {
    await tab.setViewportSize({ width: 1440, height: 880 });
    await tab.goto('/?view=apps');
    await expect(button(tab, '自定义侧栏')).toBeVisible();
  }
  const rail = (tab: Page) => tab.locator('.rail-notes-navigation');
  const order = (tab: Page) =>
    rail(tab)
      .locator('[data-rail-entry]')
      .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-rail-entry')));
  await button(page, '固定知识助手').click();
  await page.keyboard.press('Escape');
  await other.keyboard.press('Escape');
  await expect(button(rail(other), '知识助手')).toBeVisible();
  const pinned = await order(page);
  await button(rail(other), '知识助手').press('Alt+ArrowUp');
  await expect.poll(() => order(page)).not.toEqual(pinned);
  await page.reload();
  await expect(button(rail(page), 'To Doo')).toBeVisible();
  await button(other.locator('.rail-undo'), '撤销').click();
  await expect.poll(() => order(page)).toEqual(pinned);
  await button(rail(page), '更多').click();
  await button(page, '自定义侧栏').click();
  const dialog = page.getByRole('dialog', { name: '自定义侧栏' });
  await button(dialog, '＋ 新建分组').click();
  const input = dialog.getByPlaceholder('分隔线').last();
  await input.fill('常用');
  await button(dialog, '上移常用').click();
  await button(dialog, '添加分隔线').click();
  await page.screenshot({ ...options, path: info.outputPath('editor.png') });
  await button(dialog, '保存').click();
  await expect(rail(other).locator('.rail-divider')).toHaveCount(3);
  await expect(rail(other).getByText('常用', { exact: true })).toBeVisible();
  await other.reload();
  await expect(rail(other).getByText('常用', { exact: true })).toBeVisible();
  await button(rail(other), '更多').click();
  await button(other, '自定义侧栏').click();
  await button(rail(page), '更多').click();
  await button(page, '固定知识图谱').click();
  await page.keyboard.press('Escape');
  await expect(button(other, '载入最新布局')).toBeVisible();
  await button(other, '载入最新布局').click();
  await button(other, '恢复默认').click();
  await expect(rail(page).locator('.rail-divider')).toHaveCount(1);
  await expect(button(rail(page), 'To Doo')).toBeVisible();
  await expect(button(rail(page), '知识图谱')).toBeVisible();
  await button(page, '个人账户').click();
  await button(page, '紧凑').click();
  await expect(other.locator('html')).toHaveAttribute('data-density', 'compact');
  await other.goto(section + 'tasks');
  await expect(other.locator('.to-doo-workspace')).toHaveClass(/todo-compact/);
  await button(other, '显示选项').click();
  await button(other, '舒适').click();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'comfortable');
  await other.close();
});

test('long rails reveal their active button and leave manual scroll alone', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 480 });
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  await page.addInitScript(
    (id) =>
      localStorage.setItem(
        'dooknow.app-shortcuts.v1:' + encodeURIComponent(id),
        JSON.stringify(['to-doo', 'graph', 'assistant', 'projects', 'reading', 'blog']),
      ),
    user.id,
  );
  await page.goto('/?view=apps&app=blog&tool=public');
  const nav = page.locator('.rail-notes-navigation');
  await expect(button(nav, '分享与发布')).toBeInViewport({ ratio: 1 });
  await expect(nav).toHaveClass(/has-above/);
  await page.screenshot({ ...options, path: info.outputPath('rail.png') });
  await nav.evaluate((el) => (el.scrollTop = 0));
  await expect(nav).not.toHaveClass(/has-above/);
  await expect(nav).toHaveClass(/has-below/);
  await page.setViewportSize({ width: 1280, height: 410 });
  await expect(button(nav, '分享与发布')).toBeInViewport({ ratio: 1 });
  await expect(button(page, '设置')).toBeInViewport();
});

test('the notebook heading remains a usable refresh handle with a full tree', async ({
  page,
  isMobile,
}, info) => {
  await page.route('**/api/tree', (r) =>
    r.fulfill({
      json: Array.from({ length: 40 }, (_, i) => ({
        type: 'folder',
        path: '目录' + i,
        name: '目录' + i,
        children: [],
      })),
    }),
  );
  await page.goto('/');
  await showSidebar(page);
  const handle = page.locator('.tree-pull-handle');
  await expect(page.locator('.tree-row')).toHaveCount(40);
  await handle.click({ trial: true });
  const box = (await handle.boundingBox())!;
  expect(box.width).toBeGreaterThan(20);
  let reads = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/api/tree')) reads++;
  });
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const client = await page.context().newCDPSession(page);
  if (isMobile) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: y + 102 }],
    });
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 102, { steps: 8 });
  }
  await expect(page.locator('.tree-pull')).toContainText('松开刷新');
  await page.screenshot({ ...options, path: info.outputPath('pull-header.png') });
  if (isMobile)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  await expect.poll(() => reads).toBe(1);
  await expect(page.locator('.tree-pull')).toBeEmpty();
  await client.detach();
});

test('a selected task range remains visible after resizing the split or a short window', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'to-doo.navigation-pins.v1',
      JSON.stringify(['calendar', 'habits', 'focus', 'overdue', 'unscheduled', 'blocked']),
    ),
  );
  await page.goto(section + 'tasks&taskFilter=blocked');
  const selected = button(page.locator('.todo-scope-pane'), '受阻');
  await expect(selected).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 455 });
  await expect(selected).toBeInViewport({ ratio: 1 });
  await page.getByRole('separator', { name: '调整任务范围高度' }).press('Home');
  await expect(selected).toBeInViewport({ ratio: 1 });
  await page.screenshot({ ...options, path: info.outputPath('short-scope.png') });
  await page.locator('.todo-task-scope-items').evaluate((el) => (el.scrollTop = 0));
  await expect(button(page.locator('.todo-scope-pane'), '今天')).toBeInViewport({ ratio: 1 });
});

test('unread filters, source groups and day disclosure keep the correct operation scope', async ({
  page,
}, info) => {
  const a = await command(page, 'create_task', { title: '阅读计划' });
  const b = await command(page, 'create_task', { title: '会议纪要' });
  const stamp = Date.parse(a.snapshot.now);
  const prefix = crypto.randomUUID().slice(0, 8);
  const ids = [0, 1, 2].map((n) => 'rem-' + prefix + '-' + n);
  await command(page, 'import_entities', {
    entities: ids.map((id, i) => {
      const at = new Date(stamp - i * 86400000 - 60000).toISOString();
      return {
        kind: 'reminderEvent',
        entity: {
          id,
          sourceType: 'task',
          sourceId: (i < 2 ? a : b).ids[0],
          occurrenceKey: 'once',
          scheduleRevision: 'old-' + i,
          ruleId: 'old-' + i,
          scheduledAt: at,
          firstRaisedAt: at,
          userState: 'unread',
          title: i < 2 ? '阅读计划' : '会议纪要',
          message: i === 0 ? '今天阅读第三章' : '上周记录',
        },
      };
    }),
  });
  const states = async () =>
    Object.fromEntries(
      (
        await (
          await page.request.get('/api/to-doo/state?kind=reminderEvent&ids=' + ids.join(','))
        ).json()
      ).reminderEvents.map((r: any) => [r.id, r.userState]),
    );
  await page.goto(section + 'notifications');
  const rows = page.locator('.todo-notification');
  const row = page.locator('[data-reminder-id="' + ids[0] + '"]');
  await expect(row).toBeVisible();
  const today = button(page.locator('.todo-notifications-panel'), '今天');
  await today.click();
  await expect(row).toBeHidden();
  await today.click();
  await expect(row).toBeVisible();
  await button(page, '按来源合并').click();
  const group = button(page.locator('.todo-notifications-panel'), '阅读计划');
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  await group.click();
  await expect(row).toBeVisible();
  await page.screenshot({ ...options, path: info.outputPath('sources.png') });
  await button(page, '按日期查看').click();
  async function filter(value: string) {
    await button(page, '打开通知筛选').click();
    await page.getByRole('searchbox', { name: '搜索通知' }).fill(value);
    await button(page, '筛选通知').click();
    await expect(page.getByRole('searchbox', { name: '搜索通知' })).toBeHidden();
  }
  await filter('不存在的关键词');
  await expect(page.getByText('没有符合筛选条件的提醒')).toBeVisible();
  await button(page, '清除筛选并查看提醒').click();
  await expect(row).toBeVisible();
  await filter('今天阅读第三章');
  await expect(rows).toHaveCount(1);
  await page.screenshot({ ...options, path: info.outputPath('filtered.png') });
  await page.locator('.todo-mark-all').click();
  const confirm = page.getByRole('dialog', { name: '全部标为已读？' });
  await expect(confirm).toContainText('包括当前筛选之外的提醒');
  await button(confirm, '取消').click();
  expect(Object.values(await states())).toEqual(['unread', 'unread', 'unread']);
  await button(page, '筛选结果标为已读').click();
  await expect.poll(states).toEqual({ [ids[0]]: 'read', [ids[1]]: 'unread', [ids[2]]: 'unread' });
  await expect(row).toHaveAttribute('data-state', 'read');
});

test('sidebar badges use lifetime per-list totals and refresh on completion', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 860 });
  const save = async (name: string) =>
    (await command(page, 'save_entity', { kind: 'list', entity: { name } })).ids[0];
  const a = await save('工作计划'),
    b = await save('阅读与学习');
  await command(page, 'create_task', { title: '准备会议', listId: a });
  await command(page, 'create_task', { title: '核对记录', listId: a });
  await command(page, 'create_task', { title: '整理摘要', listId: b });
  await page.goto(section + 'tasks&taskFilter=today');
  const count = (id: string) =>
    page.locator('.todo-task-directory [data-list-id="' + id + '"] .todo-list-count');
  await expect(count(a)).toHaveText('2');
  await expect(count(b)).toHaveText('1');
  await button(page.locator('.todo-task-directory'), '工作计划').click();
  await expect(count(b)).toHaveText('1');
  await expect(button(page, '完成 准备会议')).toBeVisible();
  await page.mouse.move(1, 1);
  await page.screenshot({ ...options, path: info.outputPath('badges.png') });
  await button(page, '完成 准备会议').click();
  await expect(count(a)).toHaveText('1');
  await expect(count(b)).toHaveText('1');
  await page.reload();
  await expect(count(b)).toHaveText('1');
  await expect(count(a)).toHaveText('1');
});

test('touch holds open existing menus without following the row, selecting it or toggling a task', async ({
  page,
  isMobile,
}, info) => {
  test.skip(!isMobile, 'Uses Chromium touch input');
  await page.setViewportSize({ width: 390, height: 844 });
  const client = await page.context().newCDPSession(page);
  async function hold(target: Locator, expected: Locator, name: string) {
    await target.scrollIntoViewIfNeeded();
    await target.click({ trial: true });
    await expect(target).toBeInViewport();
    const r = (await target.boundingBox())!,
      url = page.url();
    const x = r.x + r.width * 0.52,
      y = r.y + r.height * 0.5;
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await page.waitForTimeout(620);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(expected).toBeVisible();
    await page.waitForTimeout(210);
    expect(page.url()).toBe(url);
    await expect(page.locator('.row-drag-hint')).toHaveCount(0);
    await page.screenshot({ ...options, path: info.outputPath(name + '.png') });
  }
  await page.goto('/');
  await showSidebar(page);
  const first = page.locator('.tree-select').first();
  await first.click({ trial: true });
  const rect = (await first.boundingBox())!;
  const point = { x: rect.x + rect.width * 0.5, y: rect.y + rect.height * 0.5 };
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ ...point, y: point.y + 35 }],
  });
  await page.waitForTimeout(620);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('#tree-context-menu')).toBeHidden();
  await hold(
    page.locator('.tree-select').first(),
    page.locator('#tree-context-menu'),
    'hold-notes',
  );
  await page.keyboard.press('Escape');
  const list = (await command(page, 'save_entity', { kind: 'list', entity: { name: '项目记录' } }))
    .ids[0];
  const task = (await command(page, 'create_task', { title: '整理下一步行动', listId: list }))
    .ids[0];
  const time = new Date(Date.now() - 3 * 60000).toISOString();
  await command(page, 'import_entities', {
    entities: [
      {
        kind: 'reminderEvent',
        entity: {
          id: crypto.randomUUID(),
          sourceType: 'task',
          sourceId: task,
          occurrenceKey: 'once',
          scheduleRevision: 'menu',
          ruleId: 'menu',
          scheduledAt: time,
          firstRaisedAt: time,
          userState: 'unread',
          title: '回顾下一步行动',
        },
      },
    ],
  });
  await page.goto(section + 'tasks&list=' + list);
  const nav = await openToDooDirectory(page);
  await hold(
    nav.locator('[data-list-id="' + list + '"] .todo-nav-list-name'),
    page.getByRole('menuitem', { name: '编辑清单' }),
    'hold-list',
  );
  await page.keyboard.press('Escape');
  await closeToDooDirectory(page);
  await hold(
    button(page, '整理下一步行动'),
    page.getByRole('menuitem', { name: '打开任务详情' }),
    'hold-task',
  );
  await expect(button(page, '完成 整理下一步行动')).toBeVisible();
  await expect(page.getByRole('complementary', { name: '任务详情' })).toBeHidden();
  await page.goto(section + 'notifications');
  await hold(
    page.getByRole('heading', { name: '回顾下一步行动' }),
    page.getByRole('menuitem', { name: '标为已读' }),
    'hold-reminder',
  );
  await page.getByRole('menuitem', { name: '标为已读', exact: true }).tap();
  await expect(
    page.locator('.todo-notification').filter({ hasText: '回顾下一步行动' }),
  ).toHaveAttribute('data-state', 'read');
  await client.detach();
});
