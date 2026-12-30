import { openStudio, switchStudio } from '../support/studio-navigation';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { emptyStudio } from '../../shared/studio';

test('工作台窄屏可辨认日期和状态，切换甘特图不改变排期日期', async ({ page, context }, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const phone = !!info.project.use.isMobile;
  await page.setViewportSize({ width: phone ? 320 : 768, height: 860 });
  const data = emptyStudio();
  const id = randomUUID(),
    date = '2026-10-30T12:00:00.000Z';
  // Keep this layout check independent of the shared fixture's notes and datasets.
  await page.route('**/api/studio', (route) =>
    route.fulfill({ json: { version: 0, scope: 'test-layout', data } }),
  );
  await page.route('**/api/tree', (route) =>
    route.fulfill({
      json: [{ id, name: '任务.md', path: '任务.md', type: 'note', updatedAt: date }],
    }),
  );
  await page.route('**/api/note-properties', (route) =>
    route.fulfill({
      json: [{ id, properties: [{ key: '状态', value: '进行中', editable: true }] }],
    }),
  );
  await page.route('**/api/library-files/audit', (route) =>
    route.fulfill({
      json: {
        files: [{ path: '资料/项目材料清单.txt', size: 100, date, refs: [] }],
        scanned: 2,
        issues: [],
        partial: false,
      },
    }),
  );
  const area = await openStudio(page, '排期与统计');
  const dateInput = area.getByLabel('计划日期', { exact: true });
  const original = await dateInput.inputValue();
  const chart = area.getByLabel('甘特图，可横向滚动');
  const dates = chart.locator('th.date-cell');
  await expect(dates).toHaveCount(14);
  expect(
    await chart.evaluate(
      (el) =>
        el.querySelector('th.date-cell')!.getBoundingClientRect().right <=
        el.getBoundingClientRect().right,
    ),
  ).toBe(true);
  await area.getByRole('button', { name: '按周', exact: true }).click();
  await expect(dates).toHaveCount(2);
  await area.getByRole('button', { name: '回到今天', exact: true }).click();
  await expect(dateInput).toHaveValue(original);

  await switchStudio(page, '跨目录笔记');
  const notes = area.locator('.structured');
  await expect(notes.locator('.note-status')).toHaveText('进行中');
  await expect(notes.locator('.note-updated time')).toBeVisible();
  await expect(notes.getByRole('button', { name: '任务.md', exact: true })).toBeVisible();

  await switchStudio(page, '同步设置');
  await expect(area.getByRole('heading', { name: 'Git 自动同步' })).toBeVisible();
  await switchStudio(page, '公开范围');
  await expect(area.getByRole('button', { name: '刷新公开范围' })).toBeVisible();
  await page.goto('/?view=settings&section=library');
  await page.getByRole('tab', { name: '文件检查' }).click();
  await page.getByRole('button', { name: '检查引用、索引与附件' }).click();
  const audit = page.locator('.review-files');
  const files = audit.getByRole('table', { name: '附件检查结果' });
  await expect(files.getByText('项目材料清单.txt')).toBeVisible();
  await audit.getByLabel('附件筛选').selectOption('内容重复');
  await expect(files).not.toBeVisible();
  await audit.getByRole('button', { name: '清除筛选' }).click();
  await expect(files.getByText('项目材料清单.txt')).toBeVisible();
  expect(await audit.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
