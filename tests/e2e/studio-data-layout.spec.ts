import { openStudio, switchStudio } from '../support/studio-navigation';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { newField, newTable } from '../../apps/web/studio/mini';
import { emptyStudio } from '../../shared/studio';

test('工作台窄屏可辨认记录、日期和状态，切换甘特图不改变排期日期', async ({
  page,
  context,
}, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const phone = !!info.project.use.isMobile;
  await page.setViewportSize({ width: phone ? 320 : 768, height: 860 });
  const data = emptyStudio();
  const name = '工作台界面回归样例';
  const table = newTable(
    '排期',
    Array.from({ length: 8 }, (_, i) => newField(i ? '字段' + i : '名称')),
  );
  table.rows = [{ id: randomUUID(), cells: { [table.fields[0].id]: name } }];
  data.databases.push({ id: randomUUID(), name: '项目', tables: [table] });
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
  const area = await openStudio(page, 'Mini 数据库');
  if (phone) {
    await expect(area.getByLabel('展示形式')).toHaveValue('卡片');
    await expect(area.locator('.mini-card h4')).toBeInViewport();
  }
  await area.getByLabel('展示形式').selectOption({ label: '表格' });
  const grid = area.locator('.mini-grid');
  await expect(grid).toBeVisible();
  const pinned = await grid.evaluate((el) => {
    const left = () => el.querySelector('tbody td')!.getBoundingClientRect().left;
    const before = left();
    const scroll = el.parentElement!;
    scroll.scrollLeft = scroll.scrollWidth;
    return scroll.scrollLeft > 0 && Math.abs(before - left()) < 1;
  });
  expect(pinned).toBe(true);
  await grid.getByRole('button', { name: '操作 · ' + name }).click();
  const menu = page.getByRole('dialog', { name: '操作 · ' + name });
  await expect(menu.getByRole('button', { name: '修改' })).toBeVisible();
  await expect(menu.getByRole('button', { name: '删除' })).toBeVisible();
  await menu.getByRole('button', { name: '取消' }).click();

  await switchStudio(page, '排期与统计');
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
  await switchStudio(page, '资料中心');
  await expect(
    area
      .getByRole('navigation', { name: '资料中心功能' })
      .getByRole('button', { name: '文件检查' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await area.getByRole('button', { name: '检查引用、索引与附件' }).click();
  const files = area.getByRole('table', { name: '附件检查结果' });
  await expect(files.getByText('项目材料清单.txt')).toBeVisible();
  await area.getByLabel('附件筛选').selectOption('内容重复');
  await expect(files).not.toBeVisible();
  await area.getByRole('button', { name: '清除筛选' }).click();
  await expect(files.getByText('项目材料清单.txt')).toBeVisible();
  expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
