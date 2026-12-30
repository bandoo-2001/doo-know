import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { goToToDooSection, selectToDooContext } from '../support/to-doo-navigation';

test.beforeEach(async ({ context, page }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function fit(element: Locator) {
  await expect(element).toBeVisible();
  await expect
    .poll(() => element.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
}
async function keyboard(page: Page, top: number, height: number) {
  await page.evaluate(
    ({ top, height }) => {
      const view = window.visualViewport!;
      Object.defineProperties(view, {
        height: { configurable: true, value: height },
        offsetTop: { configurable: true, value: top },
      });
      view.dispatchEvent(new Event('resize'));
    },
    { top, height },
  );
}

test('phone task tools use one row and search stays inside the visible keyboard viewport', async ({
  page,
}) => {
  const heading = page.locator('.todo-page-heading');
  await page.goto('/?view=apps&app=to-doo&appSection=board&taskFilter=all');
  await expect(heading.getByRole('button', { name: '搜索任务' })).toBeVisible({ timeout: 20000 });
  await fit(heading);
  expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(40);
  const jumps = page.getByRole('navigation', { name: '看板列概览' });
  await fit(jumps);
  await expect(jumps.getByRole('button', { name: /已完成/ })).toBeInViewport({ ratio: 1 });
  await heading.getByRole('button', { name: '搜索任务' }).click();
  const search = page.getByRole('textbox', { name: '搜索任务' });
  await search.fill('保留搜索内容');
  const field = page.locator('.todo-task-search-form .ant-input-affix-wrapper');
  expect((await field.boundingBox())!.height).toBeLessThanOrEqual(42);
  await keyboard(page, 132, 280);
  const panel = page.locator('.todo-task-search-popup:visible');
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThanOrEqual(131);
  await expect(panel.getByRole('button', { name: '执行搜索' })).toBeVisible();
  expect((await panel.boundingBox())!.y + (await panel.boundingBox())!.height).toBeLessThanOrEqual(
    413,
  );
  await keyboard(page, 0, 568);
  await expect(search).toHaveValue('保留搜索内容');
  await panel.getByRole('button', { name: '关闭' }).click();
  await goToToDooSection(page, 'matrix');
  await fit(heading);
  expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(40);
  for (const tab of await page.getByRole('tablist', { name: '切换象限' }).getByRole('tab').all())
    await expect(tab).toBeInViewport({ ratio: 1 });
});

test('phone pane selectors follow the active page through rotation and navigation', async ({
  page,
}) => {
  test.setTimeout(85000);
  await page.goto('/?view=apps&app=to-doo&appSection=habits');
  const heading = page.locator('.todo-page-heading');
  const nav = page.locator('.todo-bottom-navigation');
  await expect(heading.getByLabel('习惯视图')).toBeVisible({ timeout: 20000 });
  const bar = (await nav.boundingBox())!;
  expect(bar.height).toBeLessThanOrEqual(58);
  for (const button of await nav.getByRole('button').all())
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await selectToDooContext(page, '历史');
  await expect(page.locator('.todo-habit-history-range')).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByLabel('习惯视图').getByRole('radio', { name: '历史' })).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(heading.getByLabel('习惯视图')).toBeVisible();
  await goToToDooSection(page, 'focus');
  await expect(heading.getByLabel('专注页面')).toBeVisible();
  await expect(page.getByLabel('习惯视图')).toHaveCount(0);
  await selectToDooContext(page, '历史');
  await expect(page.getByRole('complementary', { name: '专注概览和历史' })).toBeVisible();
  await goToToDooSection(page, 'stats');
  await expect(heading.locator('.ant-segmented')).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 568 });
  const links = page.getByRole('navigation', { name: '查看复盘资料' });
  await fit(links);
  expect((await links.boundingBox())!.height).toBeLessThanOrEqual(40);
  await goToToDooSection(page, 'habits');
  await expect(heading.getByLabel('习惯视图')).toHaveCount(1);
  await heading.getByRole('button', { name: /新建习惯/ }).click();
  const editor = page.getByRole('dialog', { name: '新建习惯' });
  await fit(editor.locator('.ant-modal-content'));
  const save = editor.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeInViewport({ ratio: 1 });
  expect((await save.boundingBox())!.height).toBeLessThanOrEqual(38);
  await editor.getByRole('button', { name: '取消' }).click();
  await expect(editor).toBeHidden();
});

test('opening the draft manager closes the dropdown above the dialog', async ({ page }) => {
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
  const header = page.locator('.todo-page-heading');
  await header.getByRole('button', { name: '新建任务', exact: true }).click();
  const detail = page.locator('.todo-detail');
  const title = '项目计划的长草稿标题'.repeat(4);
  await detail.getByLabel('任务标题', { exact: true }).fill(title);
  await detail.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  const drafts = header.getByRole('button', { name: '任务草稿', exact: true });
  await drafts.click();
  await page.getByRole('menuitem', { name: '管理任务草稿…' }).click();
  const dialog = page.getByRole('dialog', { name: '任务草稿', exact: true });
  await expect(dialog).toContainText(title);
  await expect(page.locator('.todo-task-drafts-popup:visible')).toHaveCount(0);
  await expect(drafts).toHaveAttribute('aria-expanded', 'false');
  await fit(dialog.locator('.ant-modal-body'));
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(detail.getByLabel('任务标题', { exact: true })).toHaveValue(title);
});
