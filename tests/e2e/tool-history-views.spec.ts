import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, expect } from '../support/browser-test';
import { presets } from '../../apps/web/studio/tools/presets';
import type { AiTurn } from '../../shared/ai-contracts';

test.beforeEach(async ({ context, page }, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 768, height: 840 });
});
test('工具命名视图能恢复默认、固定入口和安全设计恢复', async ({ page }) => {
  const csrf = await page.request.get('/api/security/csrf');
  const headers = { origin: new URL(csrf.url()).origin, 'x-csrf-token': (await csrf.json()).token };
  const get = async (path: string) => (await page.request.get(path)).json();
  const studio = await get('/api/studio');
  const id = randomUUID(),
    title = '账本' + id.slice(0, 5),
    run = '/?view=apps&app=light-apps&run=' + id;
  const plan = { ...presets[0].make(), title, theme: '青松' };
  const created = await page.request.post('/api/studio/tools', {
    headers,
    data: { id, scope: studio.scope, studioVersion: studio.version, plan },
  });
  expect(created.ok()).toBe(true);
  const old = (await get('/api/studio/apps')).items.find(
    (entry: { id: string }) => entry.id === id,
  );
  const adjusted = await page.request.put('/api/studio/apps', {
    headers,
    data: {
      id,
      version: old.version,
      spec: { ...old.spec, tool: { ...old.spec.tool, theme: '玫瑰' } },
    },
  });
  expect(adjusted.ok()).toBe(true);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?view=apps&app=light-apps');
  await button('设计历史 ' + title).click();
  const history = page.getByRole('dialog', { name: '工具设计历史' });
  await expect(history).toContainText('玫瑰');
  await expect(history).toContainText('青松');
  await button('恢复此设计').click();
  await button('确认恢复').click();
  await expect(history).toBeHidden();
  const tool = await get('/api/studio/tools/' + id);
  expect(tool.profile.theme).toBe('青松');
  await page.goto(run);
  const q = page.getByLabel('搜索记录', { exact: true });
  await q.fill('视图演示');
  await button('筛选排序').click();
  await page.getByLabel('按分类筛选').selectOption('餐饮');
  await button('本月').click();
  await button('保存为视图').click();
  const name = '餐饮开支' + id.slice(0, 5);
  await page.getByLabel('视图名称', { exact: true }).fill(name);
  await button('保存视图').click();
  await expect(page).toHaveURL((url) => !!url.searchParams.get('toolView'));
  const view = new URL(page.url()).searchParams.get('toolView');
  expect(decodeURIComponent(page.url())).not.toContain('视图演示');
  await page.locator('.named-views summary').click();
  await button('设为默认').click();
  await expect(button('取消默认')).toBeVisible();
  await button('固定到工作台').click();
  await expect(button('取消固定')).toBeVisible();
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(run);
  await expect(q).toHaveValue('视图演示');
  await expect(page.getByLabel('选择工具视图')).toHaveValue(view!);
  await page.goto('/?view=apps&tool=today');
  await button(name).click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('toolView') === view && url.searchParams.get('run') === id,
  );
  await expect(q).toHaveValue('视图演示');
  await expect(page.locator('.tool-board')).toBeVisible();
  const side = await page.locator('.tool-board').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(side).toBeLessThanOrEqual(1);
});
test('历史命中定位旧轮次、加载缺口并保留检索条件和位置', async ({ page }) => {
  const thread = randomUUID(),
    created = '2026-12-10T05:00:00.000Z';
  const turns = Array.from(
    { length: 66 },
    (_, n): AiTurn => ({
      id: randomUUID(),
      created,
      model: '本机示例',
      job: 'ask',
      question: '知识复盘 ' + (n + 1),
      answer: '核对要点 ' + (n + 1),
      sources: [],
      citations: [],
      tasks: [],
      warning: '',
      input: 0,
      output: 0,
      cost: 0,
      estimated: false,
    }),
  );
  await page.route('**/api/ai/history/search', (r) =>
    r.fulfill({
      json: {
        more: false,
        items: turns
          .slice(0, 12)
          .map((t, i) => ({ ...t, title: '知识复盘', threadId: thread, turnId: t.id, seq: i + 1 })),
      },
    }),
  );
  await page.route('**/api/ai/conversations/' + thread + '*', (r) => {
    const before = Number(new URL(r.request().url()).searchParams.get('before') || 67);
    const begin = Math.max(0, before - 21);
    return r.fulfill({
      json: { turns: turns.slice(begin, before - 1), before: begin ? begin + 1 : undefined },
    });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto('/?view=apps&app=assistant');
  await button('会话历史').click();
  const q = page.getByLabel('检索会话标题和正文', { exact: true });
  await q.fill('核对要点');
  await page.locator('.history-finder summary').click();
  await page.getByLabel('会话开始日期').fill('2026-12-01');
  const hit = page.locator('.finder-hit').nth(11).getByRole('button', { name: '定位回答' });
  await hit.scrollIntoViewIfNeeded();
  const top = await page.locator('.ai-scroll').evaluate((el) => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await hit.click();
  const answer = page.locator('[data-history-hit]');
  await expect(answer).toBeInViewport();
  await expect(answer).toContainText('核对要点 12');
  await expect(page.locator('.ai-turn').last()).toContainText('核对要点 66');
  const more = page.getByRole('button', { name: /加载中间的消息/ });
  await more.click();
  await more.click();
  await expect(more).toBeHidden();
  await expect(page.locator('.ai-turn')).toHaveCount(64);
  await button('加载更早的消息').click();
  await expect(page.locator('.ai-turn')).toHaveCount(66);
  await button('返回检索结果').click();
  await expect(q).toHaveValue('核对要点');
  await expect(page.getByLabel('会话开始日期')).toHaveValue('2026-12-01');
  await expect
    .poll(async () =>
      Math.abs(top - (await page.locator('.ai-scroll').evaluate((el) => el.scrollTop))),
    )
    .toBeLessThanOrEqual(2);
});
