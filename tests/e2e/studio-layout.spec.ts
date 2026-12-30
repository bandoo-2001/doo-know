import { expectStudio, switchStudio } from '../support/studio-navigation';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test('保留的各功能页在明暗主题、窄屏和桌面均能访问且保留可见导航', async ({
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
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('.notebook-home')).toBeVisible();
  const studio = await switchStudio(page, '统一收集箱');
  const nav = studio.locator('.app-section-tabs');
  await expect(nav.getByRole('button')).toHaveText(['统一收集箱', '跨目录笔记', '离线笔记']);
  const pages = [
    ['统一收集箱', '笔记', '统一收集箱'],
    ['跨目录笔记', '笔记', '跨目录笔记'],
    ['排期与统计', 'To Doo', '排期与统计'],
    ['项目空间', '项目空间'],
    ['阅读中心', '阅读中心', '阅读与摘录'],
    ['电子书与音视频', '阅读中心', '电子书与音视频'],
    ['离线笔记', '笔记', '离线笔记'],
    ['关系地图', '知识图谱'],
    ['知识发现', '知识图谱'],
    ['文档站', '分享与发布', '文档站'],
    ['图片识别', '图片识别'],
    ['公开范围', '分享与发布', '公开范围'],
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
    if (number < 3 || ['项目空间', '关系地图', '文档站'].includes(name))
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
  await page.goto('/?view=apps&app=projects');
  await studio.locator('.back-apps').click();
  await expect(page.locator('.notebook-home')).toBeVisible();
  await expect(studio).toHaveCount(0);
  expect(errors).toEqual([]);
});
