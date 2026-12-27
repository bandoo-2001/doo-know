import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { presets } from '../../apps/web/studio/tools/presets';

test('一句话生成个人工具，预览隔离，按字段管理记录并同步图表', async ({ page, context }, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const mobile = info.project.name === 'mobile';
  const sizes = mobile ? [390, 320] : [1440, 768];
  async function capture(label: string) {
    for (const width of sizes) {
      await page.setViewportSize({
        width,
        height: width === 768 ? 1024 : width === 1440 ? 960 : 844,
      });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
      });
      const overflow = await page.evaluate(() =>
        Math.max(
          ...[
            document.documentElement,
            ...document.querySelectorAll(
              'main,.tool-board,.tool-builder,.personal-tool,dialog[open]',
            ),
          ].map((el) => el.scrollWidth - el.clientWidth),
        ),
      );
      expect(overflow, label + ' ' + width).toBeLessThanOrEqual(1);
      await page.screenshot({
        path: info.outputPath(label + width + '.png'),
        animations: 'disabled',
        fullPage: false,
      });
    }
  }
  const plan = presets[0].make();
  const question = '帮我创建个人收支工具，按月看支出趋势、按类别看占比';
  let sent = 0;
  await page.route('**/api/ai/settings', async (route) => {
    await route.fulfill({
      json: {
        preferences: { roles: { chat: 'local/demo' } },
        connections: [
          {
            id: 'local',
            name: '测试模型',
            local: true,
            models: [{ name: 'demo', label: '个人助理' }],
          },
        ],
      },
    });
  });
  await page.route('**/api/ai/light-app', async (route) => {
    sent++;
    expect(route.request().postDataJSON()).toEqual({
      model: 'local/demo',
      request: question,
      local: true,
    });
    await route.fulfill({ json: plan });
  });
  const state = async () => (await (await page.request.get('/api/studio')).json()).data.databases;
  const count = (await state()).length;
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?view=apps&app=light-apps');
  await page.getByLabel('工具需求').fill(question);
  await expect(page.getByLabel('生成模型')).toBeVisible();
  await capture('home');
  await button('AI 生成工具').click();
  await expect(page.locator('.tool-board')).toBeVisible();
  expect(sent).toBe(1);
  await expect(button('修改需求')).toBeVisible();
  await button('调整设计').click();
  await page.getByLabel('工具名称', { exact: true }).fill('我的个人账本');
  await button('靛蓝主题').click();
  await button('完成调整').click();
  await expect(page.locator('.tool-board')).toHaveAttribute('data-theme-color', '靛蓝');
  await expect(page.locator('.tool-board h2')).toHaveText('我的个人账本');
  await capture('demo');
  await button('新增记录').click();
  const dialog = page.getByRole('dialog', { name: '新增记录' });
  async function fill() {
    await dialog.getByLabel('事项').fill('书籍');
    await dialog.getByLabel('金额').fill('42.5');
    await dialog.getByLabel('分类').selectOption('购物');
    await dialog.getByLabel('日期').fill('2026-12-27');
  }
  await fill();
  await button('保存记录').click();
  await expect(page.locator('.tool-kpis')).toContainText('490.5');
  expect(await state()).toHaveLength(count);
  await button('创建并打开').click();
  await expect(page).toHaveURL((url) => !!url.searchParams.get('run'));
  await expect(page.locator('.personal-tool .tool-kpis')).toContainText('0条');
  expect(await state()).toHaveLength(count + 1);
  await button('新增记录').click();
  await fill();
  await capture('entry');
  await button('保存记录').click();
  await expect(page.getByRole('status').filter({ hasText: '已新增记录' })).toBeVisible();
  await page.reload();
  const board = page.locator('.personal-tool');
  await expect(board.locator('.tool-kpis')).toContainText('42.5');
  await expect(board.locator('.tool-board')).toHaveAttribute('data-theme-color', '靛蓝');
  await expect(board.locator('h2')).toHaveText('我的个人账本');
  if (mobile) {
    await expect(board.locator('.tool-records')).toBeVisible();
    await button('统计').click();
  }
  await expect(board.locator('.tool-ring')).toBeVisible();
  await board.getByRole('button', { name: /查看购物明细/ }).click();
  await expect(board.locator('.tool-drill')).toContainText('购物');
  await button('退出明细').click();
  await button('编辑').click();
  await page.getByRole('dialog').getByLabel('金额').fill('66.50');
  await button('保存记录').click();
  await expect(board.locator('.tool-kpis')).toContainText('66.5');
  await board.getByLabel('搜索记录').fill('早餐');
  await expect(board.locator('.tool-kpis')).toContainText('0条');
  await button('清除筛选').click();
  await button('筛选排序').click();
  await page.getByLabel('按分类筛选').selectOption('餐饮');
  await expect(board.locator('.tool-kpis')).toContainText('0条');
  await button('重置').click();
  await button('筛选排序').click();
  await button('卡片视图').click();
  await expect(board.locator('.tool-cards')).toContainText('书籍');
  await capture('live');
  await board.getByLabel('搜索记录').fill('书籍');
  await page.reload();
  await expect(board.getByLabel('搜索记录')).toHaveValue('书籍');
  await expect(button('卡片视图')).toHaveAttribute('aria-pressed', 'true');
  await button('清除筛选').click();
  await button('删除').click();
  await button('确认删除').click();
  await expect(board.getByText('添加第一条记录')).toBeVisible();
  await button('我的工具').click();
  await expect(page.locator('.tool-shelf')).toContainText(plan.title);
  await page.goBack();
  await expect(board.getByText('添加第一条记录')).toBeVisible();
  expect(errors).toEqual([]);
});
