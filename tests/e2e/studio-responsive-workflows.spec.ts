import {
  openStudio,
  switchStudio,
  studioCommand,
  expectStudio,
} from '../support/studio-navigation';
import { readFile } from 'node:fs/promises';
import { expect, test } from '../support/browser-test';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('自动保存选择框和开关在手机、平板及桌面保留可读说明', async ({ page }, info) => {
  await page.goto('/?view=settings&section=editor');
  const row = page.locator('.settings-row').filter({ hasText: '自动保存原文' });
  await expect(row).toBeVisible();
  for (const width of info.project.name === 'desktop'
    ? [1440, 1024, 768, 600, 431]
    : [430, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await row.scrollIntoViewIfNeeded();
    const bounds = await row.evaluate((el) => {
      const [copy, select] = Array.from(el.children).map((n) => n.getBoundingClientRect());
      return {
        w: copy.width,
        height: el.clientHeight,
        overlap:
          Math.min(copy.bottom, select.bottom) - Math.max(copy.top, select.top) > 1 &&
          Math.min(copy.right, select.right) - Math.max(copy.left, select.left) > 1,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(bounds.w).toBeGreaterThan(160);
    expect(bounds.height).toBeLessThan(190);
    expect(bounds.overlap).toBe(false);
    expect(bounds.overflow).toBeLessThanOrEqual(1);
  }
  await row.locator('.ant-select-selector').click();
  await expect(
    page.locator('.ant-select-dropdown:visible').getByText('30 秒', { exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
});

test('切换工作台页面会保留被取消的离开操作，摘录和发布权限分开显示', async ({ page }, info) => {
  test.setTimeout(90000);
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  if (info.project.name === 'mobile')
    await page.addInitScript(
      (id) =>
        localStorage.setItem(
          'dooknow.preferences.v1:' + encodeURIComponent(id),
          JSON.stringify({ theme: 'dark' }),
        ),
      user.id,
    );
  const original = await (await page.request.get('/api/studio')).json();
  const key = crypto.randomUUID().slice(0, 8);
  const widths = info.project.name === 'desktop' ? [768, 1024, 1440] : [320, 390];
  const size = async (width: number) => page.setViewportSize({ width, height: 840 });
  await size(widths[0]);
  const a = await openStudio(page, '统一收集箱');
  const idea = a.getByLabel('想法正文');
  await idea.fill('临时草稿 ' + key);
  const leave = page.waitForEvent('dialog').then((dialog) => dialog.dismiss());
  await studioCommand(page, '阅读中心');
  await leave;
  await expectStudio(page, '统一收集箱', '正在编辑');
  await expect(idea).toHaveValue('临时草稿 ' + key);
  await idea.fill('');
  await switchStudio(page, '图片识别');
  await expect(a.locator('.media-choice input[type=file]')).toHaveCount(1);
  await expect(a.locator('input[type=file][aria-label=图片识别]')).toHaveAttribute(
    'accept',
    /image/,
  );
  await switchStudio(page, '电子书与音视频');
  await expect(a.locator('.media-choice input[type=file]')).toHaveCount(2);
  await expect(a.getByLabel('电子书', { exact: true })).toHaveAttribute('accept', '.epub');
  await expect(a.getByRole('button', { name: '保存为笔记' })).toBeHidden();
  await a.getByRole('button', { name: '手动写摘录' }).click();
  await expect(a.getByLabel('摘录正文')).toBeVisible();
  await switchStudio(page, '离线笔记');
  await expect(a.getByLabel('独立离线口令')).toBeVisible();
  await switchStudio(page, '阅读中心');
  await expect(a.locator('.reading-view')).toBeVisible();
  const addSource = a.getByRole('button', { name: '添加资料', exact: true });
  if (await addSource.isVisible()) await addSource.click();
  const url = 'https://reading.example.invalid/' + key;
  await a.getByLabel('网页地址').fill(url);
  await a.getByRole('button', { name: '稍后阅读' }).click();
  await expect(a.locator('.studio-head .status')).toHaveText('已同步');
  const entry = a.locator('.reading-entry').filter({ hasText: key });
  await expect(entry.getByRole('progressbar')).toHaveCount(1);
  await expect(entry.getByRole('slider')).toBeHidden();
  await entry.getByText('调整进度与管理', { exact: true }).click();
  await expect(entry.getByRole('slider')).toBeVisible();
  await entry.getByRole('button', { name: '添加摘录' }).click();
  await entry.getByPlaceholder('摘录原文').fill('保持每天阅读的习惯');
  await entry.getByRole('button', { name: '保存摘录' }).click();
  await expect(entry.locator('mark')).toHaveText('保持每天阅读的习惯');
  await expect(a.locator('.studio-head .status')).toHaveText('已同步');
  for (const width of widths) {
    await size(width);
    expect(await a.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  page.once('dialog', (dialog) => dialog.accept());
  await entry.getByRole('button', { name: '移除', exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(a.locator('.studio-head .status')).toHaveText('已同步');
  expect((await (await page.request.get('/api/studio')).json()).data.reading).toEqual(
    original.data.reading,
  );
  await switchStudio(page, '文档站');
  await a.getByRole('button', { name: '新建文档站' }).click();
  await a.getByLabel('站点标题').fill('私有预览 ' + key);
  await expect(a.locator('.site-preview')).toContainText('私有预览 ' + key);
  await expect(a.getByLabel('公开站点', { exact: true })).not.toBeChecked();
  for (const width of widths) {
    await size(width);
    expect(await a.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
});
