import { mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { expandFolderPath } from '../support/notebook-tree';
import { closeSidebar } from '../support/settings-navigation';

const folder = '00-Inbox/整理示例';
const item = (page: Page, name: string, tree = false) =>
  page.locator(
    (tree ? '.tree-row' : '.folder-table tr') + '[data-library-path="' + folder + '/' + name + '"]',
  );
async function root() {
  return join(JSON.parse(await readFile('.local/e2e-config.json', 'utf8')).knowledgeRoot, folder);
}
test.beforeEach(async ({ page, context }) => {
  const dir = await root();
  await mkdir(join(dir, '资料', '子目录'), { recursive: true });
  await mkdir(join(dir, '图表'));
  await writeFile(join(dir, '入口.md'), '# 入口\n\n[说明](说明.md)\n');
  await writeFile(join(dir, '说明.md'), '# 说明\n\n[跨库](../../../Other/说明.md)\n');
  await writeFile(join(dir, '样例.txt'), 'test');
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.goto('/?folder=' + encodeURIComponent(folder));
  await expect(page.getByRole('heading', { name: '整理示例' })).toBeVisible();
  await expect(page.locator('.folder-table tbody tr')).toHaveCount(5);
  await expect(page.locator('.library-grip')).toHaveCount(0);
});
test.afterEach(async () => {
  await rm(await root(), { recursive: true, force: true });
});

async function drag(page: Page, from: Locator, to: Locator, ratio: number, touch = false) {
  const handle = from.locator(touch ? '.row-drag-icon' : '.tree-select,.folder-entry-open');
  await handle.click({ trial: true });
  await expect(handle).toBeInViewport();
  await expect(to).toBeInViewport();
  const start = (await handle.boundingBox())!,
    end = (await to.boundingBox())!;
  const x = start.x + start.width / 2,
    y = start.y + start.height / 2;
  const tx = end.x + Math.min(end.width / 2, 95),
    ty = end.y + end.height * ratio;
  if (touch) {
    const client = await page.context().newCDPSession(page);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: tx, y: ty }],
    });
    return async () => {
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await client.detach();
    };
  }
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(tx, ty, { steps: 5 });
  return () => page.mouse.up();
}

test('drag sorting persists in both views and can switch back to automatic order', async ({
  page,
  isMobile,
}, info) => {
  const sort = page.getByRole('combobox', { name: '文件夹排序' });
  const entries = page.locator('.folder-table .folder-entry-open');
  const end = await drag(page, item(page, '说明.md'), item(page, '图表'), 0.1, isMobile);
  await expect(item(page, '图表')).toHaveAttribute('data-library-drop', 'before');
  await page.screenshot({ path: info.outputPath('sort.png') });
  await end();
  await expect(entries.first()).toHaveText('说明.md');
  await expect(sort).toHaveValue('manual');
  await page.reload();
  await expect(entries.first()).toHaveText('说明.md');
  await expandFolderPath(page, folder);
  const children = page.locator(
    '.tree-row[data-library-path="' + folder + '"] + ul > li > .tree-row .tree-select',
  );
  await expect(children.first()).toHaveAccessibleName('说明.md');
  const finish = await drag(
    page,
    item(page, '说明.md', true),
    item(page, '图表', true),
    0.92,
    isMobile,
  );
  await expect(item(page, '图表', true)).toHaveAttribute('data-library-drop', 'after');
  await finish();
  await expect(children.first()).toHaveAccessibleName('图表');
  await expect(children.nth(1)).toHaveAccessibleName('说明.md');
  if (isMobile) await closeSidebar(page);
  await expect(entries.nth(1)).toHaveText('说明.md');
  await sort.selectOption('name-asc');
  await expect(entries.nth(1)).toHaveText('资料');
  await sort.selectOption('manual');
  await expect(entries.nth(1)).toHaveText('说明.md');
  await entries.nth(1).press('Alt+ArrowUp');
  await expect(entries.first()).toHaveText('说明.md');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await readFile(join(await root(), '入口.md'), 'utf8')).toContain('(说明.md)');
});

test('dragging a note to a folder confirms the target, repairs links and stays in the list', async ({
  page,
  isMobile,
}, info) => {
  if (!isMobile) await expandFolderPath(page, folder);
  const target = item(page, '资料', !isMobile);
  const release = await drag(page, item(page, '说明.md'), target, 0.5, isMobile);
  await expect(target).toHaveAttribute('data-library-drop', 'inside');
  await page.screenshot({ path: info.outputPath('move.png') });
  await release();
  const dialog = page.getByRole('dialog', { name: '重命名或移动笔记' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.ant-select-selection-item')).toHaveText(folder + '/资料');
  await expect(dialog.getByRole('checkbox', { name: '同时更新引用链接' })).toBeChecked();
  await dialog.getByRole('button', { name: '确认移动' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: '整理示例' })).toBeVisible();
  await expect(item(page, '说明.md')).toHaveCount(0);
  const dir = await root();
  expect(await readFile(join(dir, '资料', '说明.md'), 'utf8')).toContain(
    '(../../../../Other/说明.md)',
  );
  expect(decodeURIComponent(await readFile(join(dir, '入口.md'), 'utf8'))).toContain(
    '(资料/说明.md)',
  );
});

test('folder and ordinary file drops allow cancellation and forbid descendant moves', async ({
  page,
  isMobile,
}) => {
  await expandFolderPath(page, folder + '/资料');
  const invalid = await drag(
    page,
    item(page, '资料', true),
    item(page, '资料/子目录', true),
    0.5,
    isMobile,
  );
  await expect(page.locator('.library-drag-hint')).toContainText('不能移入自身或子目录');
  await invalid();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const release = await drag(
    page,
    item(page, '图表', true),
    item(page, '资料', true),
    0.5,
    isMobile,
  );
  await release();
  const dialog = page.getByRole('dialog', { name: '重命名或移动文件夹' });
  await expect(dialog.locator('.ant-select-selection-item')).toHaveText(folder + '/资料');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
  if (isMobile) await closeSidebar(page);
  const done = await drag(
    page,
    item(page, '样例.txt', !isMobile),
    item(page, '图表'),
    0.5,
    isMobile,
  );
  await expect(item(page, '图表')).toHaveAttribute('data-library-drop', 'inside');
  await done();
  const fileDialog = page.getByRole('dialog', { name: '重命名或移动文件', exact: true });
  await expect(fileDialog.locator('.ant-select-selection-item')).toHaveText(folder + '/图表');
  await fileDialog.getByRole('button', { name: '保存位置' }).click();
  await expect(fileDialog).toBeHidden();
  await expect(item(page, '样例.txt')).toHaveCount(0);
  expect(await readFile(join(await root(), '图表', '样例.txt'), 'utf8')).toBe('test');
});

test('hover expands a destination, Escape cancels and a folder can move into it', async ({
  page,
  isMobile,
}) => {
  await expandFolderPath(page, folder);
  const source = item(page, '图表', true),
    target = item(page, '资料', true);
  const cancel = await drag(page, source, target, 0.5, isMobile);
  await expect(item(page, '资料/子目录', true)).toBeVisible();
  await page.keyboard.press('Escape');
  await cancel();
  await expect(page.locator('.library-drag-hint')).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(source).toBeVisible();
  const release = await drag(page, source, target, 0.5, isMobile);
  await release();
  const dialog = page.getByRole('dialog', { name: '重命名或移动文件夹' });
  await expect(dialog.locator('.ant-select-selection-item')).toHaveText(folder + '/资料');
  await dialog.getByRole('button', { name: '保存位置' }).click();
  await expect(dialog).toBeHidden();
  await expect(item(page, '资料/图表', true)).toBeVisible();
  await expect(source).toHaveCount(0);
  await expect(item(page, '图表')).toHaveCount(0);
});
