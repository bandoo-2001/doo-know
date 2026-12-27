import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { selectToDooOption } from '../support/to-doo-ant-controls';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

for (const size of [{ width: 1440, height: 900 }, { width: 1080, height: 812 }, { width: 768, height: 1024 }, { width: 390, height: 844 }]) {
  test(`task and planning content fits ${size.width}×${size.height}`, async ({ page }, info) => {
    test.setTimeout(120000);
    await page.setViewportSize(size);
    const title = '布局验证 ' + info.project.name + '-' + size.width + '-' + crypto.randomUUID().slice(0, 8);
    const csrf = await (await page.request.get('/api/security/csrf')).json();
    const response = await page.request.post('/api/to-doo/commands', {
      headers: { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token },
      data: { requestId: crypto.randomUUID(), action: 'create_task', payload: { title } },
    });
    expect(response.ok()).toBe(true);
    const created = await response.json();
    await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
    const app = page.getByRole('region', { name: 'To Doo 行动工作空间' });
    await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
    const first = app.locator('.todo-task-row').first();
    await expect(first).toBeVisible();
    const top = (await first.boundingBox())!.y;
    expect(top).toBeLessThanOrEqual(size.width >= 1080 ? 180 : 216);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const touch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
    // Populated rows can wrap a date or list label on a narrow screen.
    // The plain task created above measures the exact base height in either density.
    const plain = app.locator('.todo-task-row').filter({ has: page.getByRole('button', { name: title, exact: true }) });
    expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(touch ? 44 : 40);
    expect((await plain.boundingBox())!.height).toBeCloseTo(touch ? 44 : 40, 0);
    await app.getByRole('button', { name: '任务显示与管理', exact: true }).click();
    await selectToDooOption(page, '任务密度', '紧凑');
    await page.keyboard.press('Escape');
    expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(touch ? 44 : 36);
    expect((await plain.boundingBox())!.height).toBeCloseTo(touch ? 44 : 36, 0);
    expect(await first.evaluate(element => getComputedStyle(element).fontSize)).toBe('14px');
    await app.getByRole('button', { name: '任务显示与管理', exact: true }).click();
    await selectToDooOption(page, '任务密度', '舒适');
    await page.keyboard.press('Escape');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(async mode => {
        const modulePath = '/preferences.ts';
        const preferences = await import(modulePath);
        preferences.setEditorPreferences({ theme: mode });
        await document.fonts.ready;
      }, theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await first.evaluate(element => getComputedStyle(element).fontSize)).toBe('14px');
      await page.screenshot({ path: info.outputPath(`tasks-${size.width}-${theme}.png`), animations: 'disabled' });
    }
    await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all&task=' + created.ids[0]);
    const detail = page.getByRole('complementary', { name: '任务详情' });
    await expect(detail).toBeVisible();
    if (size.width >= 1080) {
      await expect(app).toHaveClass(/todo-detail-docked/);
      expect((await app.locator('.todo-main').boundingBox())!.width).toBeGreaterThanOrEqual(440);
    }
    await detail.getByRole('button', { name: '编辑任务提醒', exact: true }).click();
    const reminders = page.getByRole('dialog', { name: '任务提醒', exact: true });
    await expect(reminders).toBeVisible();
    await expect(reminders.getByRole('button', { name: '完成设置', exact: true })).toBeVisible();
    await reminders.getByRole('button', { name: '取消本次设置', exact: true }).click();
    await expect(reminders).not.toBeVisible();
    for (const section of ['calendar', 'matrix']) {
      await page.goto('/?view=apps&app=to-doo&appSection=' + section);
      await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
      if (section === 'calendar') {
        if (await app.locator('.todo-mobile-agenda').isVisible()) await app.getByText('网格', { exact: true }).click();
        const cells = app.locator('.todo-month-day');
        // Narrow month grids scroll so each date retains its usable touch height.
        await expect(cells).toHaveCount(42);
        const grid = app.getByRole('region', { name: '日历网格，可横向滚动', exact: true });
        const viewport = (await grid.boundingBox())!;
        expect(viewport.y + viewport.height).toBeLessThanOrEqual(size.height + 1);
        const last = cells.last();
        await last.scrollIntoViewIfNeeded();
        const add = last.getByRole('button', { name: /^在 .* 添加任务$/ });
        await expect(add).toBeInViewport();
        const date = (await last.getAttribute('aria-label'))!.slice(0, 10);
        await add.click();
        const creation = page.getByRole('complementary', { name: '任务详情', exact: true });
        await expect(creation.getByLabel('计划日期', { exact: true })).toHaveValue(date);
        await creation.getByRole('button', { name: '取消', exact: true }).click();
        await expect(creation).toBeHidden();
      } else {
        const quadrants = app.locator('.todo-quadrant');
        await expect(quadrants).toHaveCount(4);
        const tabs = app.getByRole('tablist', { name: '切换象限' }).getByRole('tab');
        await expect(tabs).toHaveCount(size.width === 390 ? 4 : 0);
        for (const [index, quadrant] of (await quadrants.all()).entries()) {
          if (size.width === 390) {
            await tabs.nth(index).click();
            await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
          }
          await expect(quadrant).toBeVisible();
          const rect = (await quadrant.boundingBox())!;
          expect(rect.y + rect.height).toBeLessThanOrEqual(size.height + 1);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`${section}-${size.width}.png`), animations: 'disabled' });
    }
  });
}
