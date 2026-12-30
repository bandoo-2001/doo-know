import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test.beforeEach(async ({ page, context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.route('**/api/ai/models', (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 49 }, (_, i) => ({
          label: '样本模型 ' + i,
          name: 'model-' + i,
          capabilities: i % 2 ? ['text'] : ['text', 'vision', 'reasoning'],
          quote:
            i === 0
              ? undefined
              : {
                  currency: 'CNY',
                  source: 'api',
                  input: 49 - i,
                  output: i * 2,
                },
        })),
        filtered: 12,
        partial: false,
        recommended: 'model-1',
      },
    }),
  );
  await page.goto('/?view=settings&section=ai');
});

test('长列表支持跨页选择、双向单价排序和撤销批量添加，未知价不按零元排序', async ({
  page,
  isMobile,
}) => {
  const root = page.locator('.ai-prefs');
  const button = (name: string) => root.getByRole('button', { name, exact: true });
  await button('添加连接').click();
  await root.getByLabel('API Key', { exact: true }).fill('fixture-catalog-only');
  const list = root.getByRole('region', { name: '服务商模型列表' });
  const check = (id: number) =>
    list.getByRole('checkbox', { name: '选取 model-' + id, exact: true });
  await expect(check(1)).toBeChecked();
  const search = list.getByLabel('搜索模型');
  const cap = list.getByLabel('筛选能力');
  const pager = list.getByLabel('模型页码');
  expect(await search.evaluate((el) => el.clientWidth)).toBeGreaterThan(130);
  expect(await pager.evaluate((el) => el.clientWidth)).toBeLessThan(130);
  await pager.selectOption('6');
  await expect(check(48)).toBeVisible();
  await check(48).check();
  await expect(button('下一页')).toBeDisabled();
  await button('上一页').click();
  await expect(pager).toHaveValue('5');

  const first = list.getByRole('checkbox').first();
  const inputOrder = list.getByRole('button', { name: '按输入价格排序' });
  await inputOrder.click();
  await expect(pager).toHaveValue('0');
  await expect(first).toHaveAccessibleName('选取 model-48');
  await expect(first).toBeChecked();
  await inputOrder.click();
  await expect(first).toHaveAccessibleName('选取 model-1');
  await inputOrder.click();
  await expect(first).toHaveAccessibleName('选取 model-0');
  await list.getByRole('button', { name: '按输出价格排序' }).click();
  await expect(first).toHaveAccessibleName('选取 model-1');
  await search.fill('no-such-model');
  await expect(list.getByText(/没有匹配/)).toBeVisible();
  await button('重置筛选').click();
  await cap.selectOption('vision');
  await expect(check(1)).toHaveCount(0);
  await button('批量添加 24 个').click();
  await cap.selectOption('');
  await expect(button('批量添加 14 个')).toBeEnabled();
  await button('撤销批量添加').click();
  await button('批量添加 38 个').click();
  await expect(root.getByRole('heading', { name: /已选模型/ })).toContainText('40 / 40');
  await expect(button('添加模型')).toBeDisabled();
  await button('撤销批量添加').click();
  await expect(root.getByRole('heading', { name: /已选模型/ })).toContainText('2 / 40');
  await expect(button('保存并启用')).toBeInViewport();
  await button('查看已选模型').click();
  const selected = root.getByLabel('默认问答模型');
  await expect(selected).toBeInViewport();
  await selected.selectOption('model-1');
  await button('将 样本模型 48 设为默认').click();
  await expect(selected).toHaveValue('model-48');
  await expect(
    root.locator('.chosen').filter({ hasText: 'model-48' }).getByText('默认', { exact: true }),
  ).toBeVisible();
  if (isMobile) {
    await button('返回列表').click();
    await expect(search).toBeInViewport();
  }
  await button('刷新模型').click();
  await expect(selected).toHaveValue('model-48');
  await expect(check(1)).toBeChecked();
  await button('取消').click();
  await expect(button('添加连接')).toBeFocused();
});

test('用量和预算可看剩余金额，调整后可以放弃，窄屏没有横向溢出', async ({ page }) => {
  const root = page.locator('.ai-prefs');
  await root.getByRole('tab', { name: '用量与预算' }).click();
  const budget = root.getByLabel(/月度预算/);
  const before = await budget.inputValue();
  await budget.fill('120');
  await expect(root.getByRole('progressbar', { name: '预算使用进度' })).toBeVisible();
  await expect(root.getByText(/剩余 ¥/)).toBeVisible();
  await root.getByRole('button', { name: '放弃更改' }).click();
  await expect(budget).toHaveValue(before);
  await page.setViewportSize({ width: 320, height: 720 });
  for (const name of ['用量与预算', '用途与隐私', '定时任务', '模型连接']) {
    await root.getByRole('tab', { name }).click();
    expect(await root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
  }
  await root.getByRole('button', { name: '添加连接' }).click();
  await root.getByLabel('API Key', { exact: true }).fill('fixture-narrow-only');
  await expect(root.getByText(/已获取 49 个模型/)).toBeVisible();
  await root.getByRole('button', { name: '编辑名称和单价' }).click();
  await root.getByLabel('显示名称').first().fill('用于检查换行的显示名称'.repeat(6));
  expect(await root.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
  await expect(root.getByRole('button', { name: '保存并启用' })).toBeInViewport();
});
