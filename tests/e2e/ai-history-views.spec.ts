import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, expect } from '../support/browser-test';
import type { AiTurn } from '../../shared/ai-contracts';

test.beforeEach(async ({ context, page }, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.setViewportSize({ width: info.project.name === 'mobile' ? 320 : 768, height: 840 });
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
