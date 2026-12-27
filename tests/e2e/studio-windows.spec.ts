import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/browser-test';
import { newField, newTable } from '../../apps/web/studio/mini';
import { presets } from '../../apps/web/studio/tools/presets';
import type { StudioSnapshot } from '../../shared/studio';
import type { ToolData } from '../../shared/personal-tools';

async function fixture(page: Page) {
  await page.context().addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await page.request.get('/api/security/csrf');
  const headers = { origin: new URL(csrf.url()).origin, 'x-csrf-token': (await csrf.json()).token };
  const state = async (): Promise<StudioSnapshot> => (await page.request.get('/api/studio')).json();
  const save = async (data: object, url = '/api/studio') => {
    const result = await page.request.fetch(url, {
      method: url === '/api/studio' ? 'PUT' : 'POST',
      data,
      headers,
    });
    expect(result.status(), url).toBe(200);
  };
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  return { state, save, click };
}
test('Mini 两张表按页读取，长文本定位、批量范围和跨页变更安全撤销', async ({ page }, info) => {
  const { state, save, click } = await fixture(page);
  const mobile = info.project.name === 'mobile';
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: 880 });
  const data = await state(),
    id = randomUUID();
  const tables = ['甲', '乙'].map((title) => {
    const [name, tag, note] = [newField('条目'), newField('类别'), newField('备注')];
    const table = newTable(title, [name, tag, note]);
    table.rows = Array.from({ length: 105 }, (_, i) => ({
      id: randomUUID(),
      cells: {
        [name.id]: title + '记录' + i,
        [tag.id]: '原始',
        [note.id]: i === 72 ? 'a'.repeat(12000) + '结尾匹配词' : '说明',
      },
    }));
    return table;
  });
  data.data.databases.push({ id, name: '分页' + id.slice(0, 6), tables });
  await save(data);
  const getWindow = (table: string, offset: number) =>
    page.waitForResponse((r) => {
      if (!r.url().endsWith('/api/studio/query')) return false;
      const body = r.request().postDataJSON();
      return body.table === table && body.offset === offset;
    });
  const first = getWindow(tables[0].id, 0);
  await page.goto('/?view=apps&app=database&database=' + id + '&table=' + tables[0].id);
  const initial = await (await first).json();
  expect(initial.rows).toHaveLength(50);
  expect(initial.total).toBe(105);
  const area = page.locator('.mini-data');
  const second = getWindow(tables[1].id, 0);
  await area.getByLabel('选择数据表').selectOption(tables[1].id);
  expect((await (await second).json()).rows).toHaveLength(50);
  await expect(area.getByText('乙记录0', { exact: true })).toBeVisible();
  await click('下一页');
  const open = area.getByRole('button', { name: '查看全文 · 备注', exact: true });
  await expect(open).toBeVisible();
  expect(await open.evaluate((b) => b.closest('tr')!.getBoundingClientRect().height)).toBeLessThan(
    270,
  );
  if (!(await area.getByLabel('筛选记录').isVisible())) await click('筛选与排序');
  await area.getByLabel('筛选记录').fill('结尾匹配词');
  await expect(area.locator('.mini-excerpt mark')).toHaveText('结尾匹配词');
  await open.click();
  const modal = page.getByRole('dialog', { name: '备注 · 全文' });
  await expect(modal.locator('mark')).toBeInViewport();
  await click('收起全文');
  await expect(open).toBeInViewport();
  if (!mobile) await page.setViewportSize({ width: 768, height: 860 });
  await area.getByLabel('筛选记录').clear();
  await expect(area.getByText('乙记录0', { exact: true })).toBeVisible();
  await click('批量编辑与查重');
  const batch = page.getByRole('dialog', { name: '批量编辑与查重' });
  await batch.getByLabel('填写字段').selectOption(tables[1].fields[1].id);
  await batch.getByLabel('统一填写为').fill('本批');
  await expect(batch.getByRole('button', { name: '全部匹配 105 条' })).toBeVisible();
  await click('选择本页 50 条');
  await click('预览修改');
  await click('确认修改 50 条');
  await expect(area.getByRole('button', { name: '撤销上次填写' })).toBeVisible();
  const next = await state();
  const target = next.data.databases.find((d) => d.id === id)!.tables[1],
    tag = target.fields[1].id;
  expect(target.rows.filter((r) => r.cells[tag] === '本批')).toHaveLength(50);
  target.rows[1].cells[tag] = '其他会话';
  await save(next);
  await click('撤销上次填写');
  await click('确认撤销');
  await expect(area.getByText('已恢复 49 条，跳过 1 条。')).toBeVisible();
  await area.getByText('查看跳过的记录').click();
  await expect(area.getByText(/后续已编辑/)).toBeVisible();
  const restored = (await state()).data.databases.find((d) => d.id === id)!.tables[1].rows;
  expect(restored[1].cells[tag]).toBe('其他会话');
  expect(restored.filter((r) => r.cells[tag] === '原始')).toHaveLength(104);
});

test('个人工具撤销最近一次填写，不覆盖旧版本以后的记录', async ({ page }) => {
  const { state, save, click } = await fixture(page);
  const s = await state(),
    id = randomUUID(),
    path = '/api/studio/tools/' + id;
  await save(
    { scope: s.scope, id, studioVersion: s.version, plan: presets[0].make() },
    '/api/studio/tools',
  );
  const read = async (): Promise<ToolData> => (await page.request.get(path)).json();
  const tool = await read();
  for (const n of [1, 2]) {
    const values = Object.fromEntries(
      tool.fields.map((f, i) => [
        f.id,
        ['费用' + n, String(n), '支出', '交通', '2026-12-01', ''][i],
      ]),
    );
    await save(
      {
        id: randomUUID(),
        version: tool.version,
        scope: tool.scope,
        studioVersion: (await read()).studioVersion,
        action: 'create',
        values,
      },
      path + '/records',
    );
  }
  const money = tool.fields[1].id;
  await page.goto('/?view=apps&app=light-apps&run=' + id);
  await click('批量编辑与查重');
  const batch = page.getByRole('dialog', { name: '批量编辑与查重' });
  await batch.getByLabel('填写字段').selectOption(money);
  await batch.getByLabel('统一填写为').fill('19');
  await click('全选当前结果');
  await click('预览修改');
  await click('确认修改 2 条');
  await expect(batch).toHaveCount(0);
  await click('撤销上次填写');
  const next = await read();
  await save(
    {
      id: next.rows[0].id,
      version: tool.version,
      scope: tool.scope,
      studioVersion: next.studioVersion,
      action: 'update',
      values: { [money]: '28' },
    },
    path + '/records',
  );
  await click('确认撤销');
  await expect(page.getByText('已恢复 1 条，跳过 1 条。')).toBeVisible();
  expect((await read()).rows.map((r) => r.cells[money])).toEqual(['28', '2']);
});
