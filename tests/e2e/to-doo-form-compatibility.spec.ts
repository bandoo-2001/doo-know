import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { expandToDooGroup } from '../support/to-doo-ant-controls';

test.beforeEach(async ({ context, page }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function openSchedule(page: Page) {
  await page.goto('/?view=apps&app=to-doo&appSection=calendar');
  await page.getByRole('button', { name: '＋ 预留时间', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建时间安排', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function inside(element: Locator, top = 0, bottom?: number) {
  await expect(element).toBeVisible();
  await expect
    .poll(() =>
      element.evaluate(
        (node, { top, bottom }) => {
          const rect = node.getBoundingClientRect();
          return Math.max(
            -rect.left,
            rect.right - innerWidth,
            top - rect.top,
            rect.bottom - (bottom ?? innerHeight),
          );
        },
        { top, bottom },
      ),
    )
    .toBeLessThanOrEqual(1);
}

// Simulate a keyboard that reduces only the visual viewport and pans a focused field.
async function keyboardViewport(page: Page, height: number, top: number) {
  await page.evaluate(
    ({ height, top }) => {
      const view = window.visualViewport!;
      Object.defineProperties(view, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: top },
      });
      view.dispatchEvent(new Event('resize'));
      view.dispatchEvent(new Event('scroll'));
    },
    { height, top },
  );
}

test('a short landscape date panel keeps all weeks and the footer reachable on rotation', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 844, height: 390 });
  const dialog = await openSchedule(page);
  const title = dialog.getByLabel('安排标题', { exact: true });
  await title.fill('横屏安排');
  const checkbox = dialog.getByRole('checkbox', { name: '全天安排' }).locator('..').locator('..');
  await expect(checkbox).toHaveCSS('flex-direction', 'row');
  const date = dialog.getByRole('textbox', { name: '日期', exact: true });
  const original = await date.inputValue();
  await date.click();
  const popup = page.locator('.ant-picker-dropdown:visible');
  const panel = popup.locator('.ant-picker-panel-container');
  await expect(panel).toBeVisible();
  await expect(popup.locator('.ant-picker-month-btn')).toHaveText(/^\d{1,2}月$/);
  await expect(popup.locator('.ant-picker-date-panel th')).toHaveText([
    '一',
    '二',
    '三',
    '四',
    '五',
    '六',
    '日',
  ]);
  for (const size of [
    { width: 844, height: 390 },
    { width: 568, height: 320 },
    { width: 320, height: 568 },
  ]) {
    await page.setViewportSize(size);
    await inside(panel);
    await inside(popup.locator('.ant-picker-footer'));
    await expect
      .poll(() => panel.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await page.screenshot({
      path: info.outputPath('schedule-date-' + size.width + '.png'),
      animations: 'disabled',
      scale: 'css',
    });
  }
  const last = popup.locator('.ant-picker-date-panel tbody tr').last().locator('td[title]').first();
  const next = await last.getAttribute('title');
  await last.click();
  expect(next).not.toBe(original);
  await expect(date).toHaveValue(next!);
  await expect(title).toHaveValue('横屏安排');
  await inside(dialog.getByRole('button', { name: '保存', exact: true }));
});

test('date cells and weekday headings agree with the configured start of week', async ({
  page,
}) => {
  await page.route('**/api/to-doo/state?**', async (route) => {
    const upstream = await route.fetch();
    const data = await upstream.json();
    data.settings.weekStartsOn = 0;
    await route.fulfill({ response: upstream, json: data });
  });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=today');
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  await page.getByLabel('计划日期', { exact: true }).click();
  const calendar = page.locator('.ant-picker-date-panel:visible');
  await expect(calendar.locator('th')).toHaveText(['日', '一', '二', '三', '四', '五', '六']);
  const first = await calendar.locator('tbody td[title]').first().getAttribute('title');
  expect(new Date(first + 'T12:00:00Z').getUTCDay()).toBe(0);
});

test('an open entity form keeps input, validation and actions above the software keyboard', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = await openSchedule(page);
  const title = dialog.getByLabel('安排标题', { exact: true });
  await title.fill('保留键盘收起前的内容');
  await keyboardViewport(page, 356, 64);
  const save = dialog.getByRole('button', { name: '保存', exact: true });
  await inside(dialog.locator('.ant-modal-content'), 64, 420);
  await inside(save, 64, 420);
  await expandToDooGroup(dialog, '补充信息');
  const zone = dialog.getByLabel('时区', { exact: true });
  await zone.fill('');
  await save.click();
  await expect(zone).toBeFocused();
  await inside(zone, 64, 420);
  await inside(dialog.getByRole('alert'), 64, 420);
  await expect(dialog.getByRole('alert')).toContainText('请检查时区');
  await expect
    .poll(
      async () =>
        (await zone.boundingBox())!.y +
        (await zone.boundingBox())!.height -
        (await dialog.locator('.todo-form-footer').boundingBox())!.y,
    )
    .toBeLessThanOrEqual(1);
  await expect(title).toHaveValue('保留键盘收起前的内容');
  await page.screenshot({
    path: info.outputPath('keyboard-validation.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await keyboardViewport(page, 844, 0);
  await inside(save);
  await zone.fill('Asia/Shanghai');
  await save.click();
  await expect(dialog).toBeHidden();
});

test('the task drawer preserves a long draft when resizing and closing the calendar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=today');
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const detail = page.getByRole('complementary', { name: '任务详情' });
  const title = detail.getByLabel('任务标题', { exact: true });
  const description = detail.getByLabel('任务说明', { exact: true });
  const draft = '保留这段说明\n'.repeat(30);
  await title.fill('草稿验证');
  await description.fill(draft);
  await keyboardViewport(page, 360, 85);
  const create = detail.getByRole('button', { name: '创建任务' });
  await inside(create, 85, 445);
  await inside(description, 85, 445);
  await detail.getByLabel('计划日期', { exact: true }).click();
  const panel = page.locator('.ant-picker-dropdown:visible .ant-picker-panel-container');
  await inside(panel, 85, 445);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await keyboardViewport(page, 844, 0);
  await page.setViewportSize({ width: 568, height: 320 });
  await inside(create);
  await expect(title).toHaveValue('草稿验证');
  await expect(description).toHaveValue(draft);
});
