import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { showSidebar } from '../support/settings-navigation';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

async function drag(page: Page, touch: boolean, x: number, y: number, dy: number) {
  if (touch) {
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const step of [0.4, 0.7, 1]) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y + dy * step }],
      });
    }
    return async () => {
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await client.detach();
    };
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 6 });
  return () => page.mouse.up();
}

test('the notebook refreshes only on a deliberate pull at the top', async ({
  page,
  isMobile,
}, info) => {
  await page.goto('/');
  await showSidebar(page);
  const scroller = page.locator('.tree-scroll');
  const indicator = page.locator('.tree-pull');
  const first = scroller.locator('.tree-select').first();
  await expect(first).toBeVisible();
  await scroller.getByRole('button', { name: '展开 30-Knowledge' }).click();
  await expect(scroller.getByRole('button', { name: '收起 30-Knowledge' })).toBeVisible();
  let reads = 0;
  let finish!: () => void;
  const gate = new Promise<void>((done) => {
    finish = done;
  });
  await page.route('**/api/tree', async (route) => {
    reads++;
    const response = await route.fetch();
    const entries = await response.json();
    await gate;
    await route.fulfill({
      json: [...entries, { type: 'folder', path: '新目录', name: '新目录', children: [] }],
    });
  });
  const row = (await first.boundingBox())!;
  const x = row.x + row.width / 2;
  const y = row.y + (isMobile ? 15 : 170);
  await (
    await drag(page, isMobile, x, y, 40)
  )();
  await expect(indicator).toBeEmpty();
  expect(reads).toBe(0);
  const release = await drag(page, isMobile, x, y, 100);
  try {
    await expect(indicator).toContainText('松开刷新');
    await expect(page.locator('.row-drag-hint')).toHaveCount(0);
    expect(reads).toBe(0);
    await page.screenshot({
      path: info.outputPath('pull.png'),
      scale: 'css',
      animations: 'disabled',
    });
    await release();
    await expect(indicator).toContainText('正在刷新目录');
    await expect.poll(() => reads).toBe(1);
    await (
      await drag(page, isMobile, x, y, 100)
    )();
  } finally {
    finish();
  }
  await expect(scroller.getByText('新目录', { exact: true })).toBeVisible();
  await expect(scroller.getByRole('button', { name: '收起 30-Knowledge' })).toBeVisible();
  await expect(indicator).toBeEmpty();
  expect(reads).toBe(1);
  if (isMobile) {
    await scroller.evaluate((el) => {
      el.style.paddingBottom = '1500px';
      el.scrollTop = 100;
    });
    await (
      await drag(page, true, x, y, 150)
    )();
    await expect(indicator).toBeEmpty();
    expect(reads).toBe(1);
  }
});

test('dragging desktop rail entries crosses the divider without activating the app', async ({
  page,
  isMobile,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 780 });
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  await page.addInitScript((id) => {
    const key = 'dooknow.app-shortcuts.v1:' + encodeURIComponent(id);
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(['to-doo', 'graph']));
  }, user.id);
  await page.goto('/');
  const nav = page.locator('.workspace-main-menu .rail-notes-navigation');
  const notes = nav.locator('[data-rail-entry="notes"]');
  const app = nav.locator('[data-rail-entry="app:to-doo"]');
  const divider = nav.locator('.rail-divider');
  const order = () =>
    nav
      .locator('[data-rail-entry]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-rail-entry')));
  await expect(app).toBeVisible();
  const start = (await app.locator('svg').boundingBox())!;
  const end = (await divider.boundingBox())!;
  const release = await drag(
    page,
    isMobile,
    start.x + start.width / 2,
    start.y + 10,
    end.y + end.height * 0.75 - start.y - 10,
  );
  await expect(divider).toHaveAttribute('data-rail-drop', 'after');
  await page.screenshot({
    path: info.outputPath('reorder.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await release();
  const moved = ['notes','app:reading','app:projects','app:graph','more','divider','app:to-doo'];
  await expect.poll(order).toEqual(moved);
  await expect(page.locator('.notebook-home')).toBeVisible();
  await expect(nav.locator('button')).toHaveText(['笔记','阅读','项目','知识图谱','更多','To Doo']);
  await page.reload();
  await expect.poll(order).toEqual(moved);
  await app.press('Alt+ArrowUp');
  await expect
    .poll(order)
    .toEqual([
      'notes','app:reading','app:projects','app:graph','more','app:to-doo','divider',
    ]);
  await app.press('Alt+ArrowDown');
  await expect.poll(order).toEqual(moved);
  if (!isMobile) {
    const rect = (await notes.boundingBox())!;
    const abort = await drag(page, false, rect.x + 20, rect.y + 16, 100);
    await page.keyboard.press('Escape');
    await abort();
    await expect.poll(order).toEqual(moved);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.workspace-tabbar > button')).toHaveText([
    '笔记',
    '阅读', '项目', 'To Doo',
    '更多',
  ]);
});

test('the task scope split respects scrolling, resize limits, folding and saved height', async ({
  page,
  isMobile,
}, info) => {
  await page.setViewportSize({ width: 1400, height: 820 });
  await page.addInitScript(() =>
    localStorage.setItem(
      'to-doo.navigation-pins.v1',
      JSON.stringify([
        'calendar',
        'habits',
        'focus',
        'overview',
        'stats',
        'anniversaries',
        'overdue',
        'unscheduled',
        'blocked',
      ]),
    ),
  );
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
  const splitter = page.getByRole('separator', { name: '调整任务范围高度' });
  const pane = page.locator('.todo-scope-pane');
  const scopes = page.locator('.todo-task-scope-items');
  const list = page.locator('.todo-task-directory .todo-navigation-list-items');
  const toggle = page.getByRole('button', { name: '我的清单', exact: true });
  await expect(pane).toHaveClass(/has-below/);
  await expect(pane).not.toHaveClass(/has-above/);
  await expect(splitter).toHaveAttribute('aria-orientation', 'horizontal');
  const height = () => scopes.evaluate((el) => el.clientHeight);
  const initial = await height();
  const rect = (await splitter.boundingBox())!;
  const release = await drag(page, isMobile, rect.x + rect.width / 2, rect.y + rect.height / 2, 66);
  await release();
  await expect.poll(height).toBe(initial + 66);
  await page.screenshot({
    path: info.outputPath('split.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await page.reload();
  await expect.poll(height).toBe(initial + 66);
  await scopes.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(pane).toHaveClass(/has-above/);
  await expect(pane).not.toHaveClass(/has-below/);
  await toggle.click();
  await expect(splitter).toBeHidden();
  await expect(list).toBeHidden();
  await toggle.click();
  await expect.poll(height).toBe(initial + 66);
  await page.setViewportSize({ width: 1400, height: 460 });
  await expect.poll(() => list.evaluate((el) => el.clientHeight)).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1400, height: 820 });
  await expect.poll(height).toBe(initial + 66);
  await splitter.press('End');
  await expect(pane).not.toHaveClass(/has-above|has-below/);
  await splitter.press('ArrowUp');
  await expect(pane).toHaveClass(/has-below/);
  await splitter.press('Enter');
  await expect.poll(height).toBe(initial);
  await splitter.press('Home');
  await expect.poll(height).toBeLessThan(initial);
  await splitter.dblclick();
  await expect.poll(height).toBe(initial);
});
