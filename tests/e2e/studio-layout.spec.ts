import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test('工作台各功能页在明暗主题、窄屏和桌面均能访问且保留可见导航', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.setTimeout(120000);
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  expect(user.id).toBeTruthy();
  const mobile = !!info.project.use.isMobile;
  await page.setViewportSize(mobile ? { width: 320, height: 740 } : { width: 1440, height: 960 });
  const theme = mobile ? 'dark' : 'light';
  await page.addInitScript(
    ({ key, theme, origin }) => {
      if (location.origin === origin) localStorage.setItem(key, JSON.stringify({ theme }));
    },
    { key: 'dooknow.preferences.v1:' + encodeURIComponent(user.id), theme, origin: baseURL! },
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?view=apps');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.getByRole('button', { name: /个人工作台 · 项目空间/ }).click();
  const studio = page.locator('.studio');
  const nav = studio.getByRole('navigation', { name: '工作台功能' });
  await expect(studio.locator('.studio-head .status')).toHaveText('已同步');
  const pages = [
    '今日工作台',
    '统一收集箱',
    '排期与统计',
    '项目空间',
    'Mini 数据库',
    '跨目录笔记',
    '阅读与摘录',
    '媒体与识别',
    '离线笔记',
    '关系地图',
    '文档站',
    '轻应用',
    '资料与隐私',
  ];
  for (const [number, name] of pages.entries()) {
    const tab = nav.getByRole('button', { name, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-pressed', 'true');
    await expect(tab).toBeInViewport({ ratio: 0.98 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    const overflow = await studio.evaluate((el) =>
      Math.max(
        document.documentElement.scrollWidth - innerWidth,
        el.scrollWidth - el.clientWidth,
        el.getBoundingClientRect().right - innerWidth,
      ),
    );
    expect.soft(overflow, name + ' 页面宽度').toBeLessThanOrEqual(1);
    if (number < 3 || number === 4 || number === 9 || number === 11)
      await page.screenshot({
        path: info.outputPath('studio-' + number + '.png'),
        animations: 'disabled',
        scale: 'css',
      });
  }
  await studio.getByRole('button', { name: '‹ 应用' }).click();
  await expect(studio).toHaveCount(0);
  expect(errors).toEqual([]);
});
