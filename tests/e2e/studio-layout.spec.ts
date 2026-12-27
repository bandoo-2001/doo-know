import { expectStudio, switchStudio } from '../support/studio-navigation';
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
  await expect(page.locator('.apps-grid .app-card')).toHaveCount(9);
  await page.getByRole('button', { name: '个人工作台', exact: true }).click();
  const studio = await expectStudio(page, '今日工作台');
  const nav = studio.locator('.app-section-tabs');
  await expect(nav.getByRole('button')).toHaveText(['今日工作台', '统一收集箱']);
  const pages = [
    ['今日工作台', '个人工作台', '今日工作台'],
    ['统一收集箱', '个人工作台', '统一收集箱'],
    ['排期与统计', 'To Doo', '排期与统计'],
    ['项目空间', '项目空间'],
    ['Mini 数据库', 'Mini 数据库'],
    ['跨目录笔记', '笔记', '跨目录笔记'],
    ['阅读中心', '阅读中心', '阅读与摘录'],
    ['电子书与音视频', '阅读中心', '电子书与音视频'],
    ['离线笔记', '笔记', '离线笔记'],
    ['关系地图', '知识图谱', '关系地图'],
    ['文档站', '发布中心', '文档站'],
    ['轻应用', '轻应用'],
    ['资料中心', '资料中心', '文件检查'],
    ['图片识别', '资料中心', '图片识别'],
    ['公开范围', '发布中心', '公开范围'],
    ['同步设置', '同步设置'],
  ] as const;
  for (const [number, [name, title, active]] of pages.entries()) {
    if (number === 1) {
      await nav.getByRole('button', { name, exact: true }).click();
      await expectStudio(page, name);
    } else if (number > 1) await switchStudio(page, name);
    await expect(studio.locator('.studio-head h1')).toHaveText(title);
    await expect(studio.locator('.back-apps')).toBeInViewport({ ratio: 0.95 });
    if (active) {
      const tab = nav.getByRole('button', { name: active, exact: true });
      await expect(tab).toHaveAttribute('aria-pressed', 'true');
      await expect(tab).toBeInViewport({ ratio: 0.98 });
    } else await expect(nav).toHaveCount(0);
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
  await studio.getByRole('button', { name: '返回设置', exact: true }).click();
  await expect(page).toHaveURL(
    ({ searchParams }) =>
      searchParams.get('view') === 'settings' && searchParams.get('section') === 'git',
  );
  await switchStudio(page, '今日工作台');
  await studio.getByRole('button', { name: '应用', exact: true }).click();
  await expect(page.locator('.apps-grid .app-card')).toHaveCount(9);
  await expect(studio).toHaveCount(0);
  expect(errors).toEqual([]);
});
