import { expect, test } from '../support/browser-test';
import { authenticateVisualContext } from '../support/to-doo-visual-fixture';

test.beforeEach(async ({ context }) => {
  await authenticateVisualContext(context);
});

test('task directory drag expands real list labels and keeps the reader, rail and drawer usable', async ({
  page,
}, info) => {
  test.setTimeout(90000);
  const mobile = info.project.name === 'mobile';
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const name = '持续跟进项目计划与进度记录长标题 ' + crypto.randomUUID().slice(0, 8);
  const response = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token },
    data: {
      requestId: crypto.randomUUID(),
      action: 'save_entity',
      payload: { kind: 'list', entity: { name, kind: 'list' } },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const [id] = (await response.json()).ids;
  const app = page.getByRole('region', { name: 'To Doo 行动工作空间', exact: true });
  const handle = app.getByRole('separator', { name: '调整清单导航宽度', exact: true });
  const directory = app.getByRole('navigation', { name: 'To Doo 任务导航', exact: true });
  const rail = app.getByRole('navigation', { name: 'To Doo 主菜单', exact: true });
  const main = app.locator(':scope > .todo-main');
  const label = directory.getByRole('button', { name, exact: true }).locator('.todo-nav-list-name');
  const url = '/?view=apps&app=to-doo&appSection=tasks&list=' + encodeURIComponent(id);
  await page.goto(url);
  await expect(main).toHaveAttribute('aria-busy', 'false');

  async function checkDrawer() {
    await expect(handle).toHaveCount(0);
    await expect(rail).toBeHidden();
    await app.getByRole('button', { name: '功能导航', exact: true }).click();
    const drawer = page.getByRole('dialog', { name: '功能导航', exact: true });
    await expect(drawer.getByRole('button', { name, exact: true })).toBeVisible();
    await expect(drawer.getByRole('separator')).toHaveCount(0);
    await drawer.getByRole('button', { name: '关闭功能导航', exact: true }).click();
    await expect(drawer).toBeHidden();
  }
  if (mobile) return checkDrawer();

  await expect(handle).toHaveAttribute('aria-valuenow', '200');
  await expect(label).toBeVisible();
  const before = await label.evaluate((element) => ({
    width: element.clientWidth,
    overflow: element.scrollWidth - element.clientWidth,
  }));
  expect(before.overflow).toBeGreaterThan(0);
  const edge = (await handle.boundingBox())!;
  const initialMain = (await main.boundingBox())!;
  expect(edge.x + edge.width / 2).toBeCloseTo(initialMain.x, 0);
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 + 220, edge.y + edge.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(handle).toHaveAttribute('aria-valuenow', '420');
  expect((await rail.boundingBox())!.width).toBe(56);
  expect((await main.boundingBox())!.x - initialMain.x).toBeCloseTo(220, 0);
  expect(await label.evaluate((element) => element.clientWidth)).toBeGreaterThanOrEqual(
    before.width + 219,
  );
  expect(
    await label.evaluate((element) => element.scrollWidth - element.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(handle).toHaveAttribute('aria-valuenow', '420');
  await directory.getByRole('button', { name: '折叠清单导航' }).click();
  await expect(handle).toHaveCount(0);
  await rail.getByRole('button', { name: '展开清单导航' }).click();
  await expect(handle).toHaveAttribute('aria-valuenow', '420');
  await handle.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '404');
  await handle.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-valuenow', '420');

  await app.getByRole('button', { name: '新建任务', exact: true }).click();
  const reader = app.getByRole('complementary', { name: '任务详情', exact: true });
  await expect(reader).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(handle).toHaveAttribute('aria-valuenow', '352');
  expect((await reader.boundingBox())!.width).toBeGreaterThanOrEqual(360);
  expect((await main.boundingBox())!.width).toBeGreaterThanOrEqual(440);
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(handle).toHaveCount(0);
  await expect(rail.getByRole('button', { name: '展开清单导航' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(handle).toHaveAttribute('aria-valuenow', '420');
  await reader.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await expect(reader).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await checkDrawer();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(handle).toHaveAttribute('aria-valuenow', '420');
  await handle.dblclick();
  await expect(handle).toHaveAttribute('aria-valuenow', '200');
  await page.reload();
  await expect(handle).toHaveAttribute('aria-valuenow', '200');
  await page.setViewportSize({ width: 1920, height: 1000 });
  await expect(handle).toHaveAttribute('aria-valuenow', '232');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});
