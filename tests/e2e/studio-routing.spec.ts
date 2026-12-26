import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, expect } from '../support/browser-test';
import type { Page } from '@playwright/test';
import type { StudioSnapshot } from '../../shared/studio';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function load(page: Page) {
  await page.goto('/?view=apps');
  await page.getByRole('button', { name: /个人工作台 · 项目空间/ }).click();
  const area = page.locator('.studio');
  await expect(area.locator('.studio-head .status')).toHaveText('已同步');
  return area;
}
async function prepare(page: Page) {
  const csrf = await page.request.get('/api/security/csrf');
  const headers = { origin: new URL(csrf.url()).origin, 'x-csrf-token': (await csrf.json()).token };
  const snapshot = async () =>
    (await (await page.request.get('/api/studio')).json()) as StudioSnapshot;
  const state = await snapshot();
  const id = randomUUID(),
    name = '分流验证' + id.slice(0, 8);
  state.data.projects.push({ id, name, notes: [], files: [], tasks: [], journal: [] });
  const result = await page.request.put('/api/studio', { headers, data: state });
  expect(result.ok()).toBe(true);
  return { id, name, headers, snapshot };
}
test('统一收集箱保存想法，分流到项目与阅读列表后保留原文且不重复关联', async ({ page }) => {
  const { id, name, snapshot } = await prepare(page);
  const area = await load(page);
  const open = () => area.getByRole('button', { name: '统一收集箱', exact: true }).click();
  await open();
  await area.getByLabel('想法标题').fill(name);
  await area.getByLabel('想法正文').fill('准备第一次核验工作');
  await area.getByRole('button', { name: '保存想法' }).click();
  const row = area.locator('.inbox-view article').filter({ hasText: name + '.md' });
  await expect(row).toHaveCount(1);
  await area.getByLabel('分流到项目').selectOption(id);
  await row.getByRole('button', { name: '关联项目' }).click();
  await expect(row.getByRole('button', { name: '已关联' })).toBeDisabled();
  await row.getByRole('button', { name: '稍后阅读' }).click();
  await expect(area.locator('.studio-head .status')).toHaveText('已同步');
  const stored = (await snapshot()).data,
    project = stored.projects.find((p) => p.id === id)!;
  expect(project.notes).toHaveLength(1);
  expect(stored.reading.filter((r) => r.source === project.notes[0])).toHaveLength(1);
  const original = await (await page.request.get('/api/notes/' + project.notes[0])).json();
  expect(original.content).toContain('准备第一次核验工作');
  expect(original.relativePath).toBe('00-Inbox/' + name + '.md');
  await load(page);
  await open();
  await area.getByLabel('搜索收集箱').fill(name);
  await expect(row).toHaveCount(1);
  await area.getByLabel('仅待分流').check();
  await expect(row).toHaveCount(0);
});
test('项目关联日程可从地图打开目标项目和正确日期，动态块显示独立时间块', async ({ page }) => {
  const { id, name, headers, snapshot } = await prepare(page);
  const title = '独立安排' + id.slice(0, 7);
  const settings = await (await page.request.get('/api/to-doo/settings')).json();
  const start = { date: '2030-08-06', time: '11:15', timeZone: settings.timeZone };
  const block = await page.request.post('/api/to-doo/commands', {
    headers,
    data: {
      action: 'save_entity',
      requestId: randomUUID(),
      payload: { kind: 'timeBlock', entity: { title, start, durationMinutes: 30 } },
    },
  });
  expect(block.ok()).toBeTruthy();
  const key = 'block:' + (await block.json()).ids[0];
  const area = await load(page);
  const choose = async (label: string) =>
    area.getByRole('button', { name: label, exact: true }).click();
  await choose('关系地图');
  await area.getByLabel('筛选关系节点').fill(name);
  await area.getByLabel('关系起点').selectOption('project:' + id);
  await choose('打开起点');
  await expect(area.getByLabel('项目', { exact: true })).toHaveValue(id);
  await area.getByText('关联资料和任务', { exact: true }).click();
  await area.getByLabel('查找日程日期').fill(start.date);
  await choose('查找当日日程');
  await area.getByRole('checkbox', { name: new RegExp(title) }).check();
  await expect(area.locator('.studio-head .status')).toHaveText('已同步');
  expect((await snapshot()).data.projects.find((p) => p.id === id)?.calendar).toEqual([key]);
  await load(page);
  await choose('关系地图');
  await area.getByLabel('筛选关系节点').fill(title);
  await area.getByLabel('关系起点').selectOption(key);
  await choose('打开起点');
  await expect(page).toHaveURL(/date=2030-08-06/);
  await expect(page.locator('.todo-week-event').filter({ hasText: title })).toHaveCount(1);
  const note = await page.request.post('/api/notes', {
    headers,
    data: {
      requestId: randomUUID(),
      folderPath: '00-Inbox',
      fileName: '项目动态' + id + '.md',
      content: '# 项目动态\n\n{{项目:' + id + '}}\n',
    },
  });
  expect(note.ok()).toBeTruthy();
  await page.goto('/?note=' + (await note.json()).id);
  const live = page.locator('details.live');
  await live.locator('summary').click();
  await expect(live).toContainText(name);
  await expect(live).toContainText('2030-08-06 11:15 · ' + title);
});

test('跨目录搜索属性只显示选中目录，权限中心停止单篇分享后访客立即失去访问', async ({
  page,
  browser,
  baseURL,
}) => {
  const csrf = await page.request.get('/api/security/csrf');
  const headers = { origin: baseURL!, 'x-csrf-token': (await csrf.json()).token };
  const marker = '属性核对' + randomUUID().slice(0, 7);
  const create = async (folderPath: string, suffix: string) => {
    const fileName = marker + suffix + '.md';
    const response = await page.request.post('/api/notes', {
      headers,
      data: {
        folderPath,
        fileName,
        requestId: randomUUID(),
        content: '---\nstatus: ' + marker + '\n---\n\n# ' + marker + suffix + '\n',
      },
    });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const note = await create('00-Inbox', '甲');
  await create('30-Knowledge/个人知识管理/方法', '乙');
  const share = await page.request.post('/api/notes/' + note.id + '/share', { headers, data: {} });
  expect(share.ok()).toBe(true);
  const url = '/api/public/shares/' + (await share.json()).token;
  const visitor = await browser.newContext({ baseURL });
  try {
    expect((await visitor.request.get(url)).status()).toBe(200);
    const area = await load(page);
    await area.getByRole('button', { name: '跨目录笔记', exact: true }).click();
    await area.getByLabel('筛选笔记属性').fill(marker);
    const rows = area.locator('.structured tbody tr');
    await expect(rows).toHaveCount(2);
    await area.locator('summary', { hasText: '选择目录' }).click();
    await area.getByRole('checkbox', { name: '00-Inbox', exact: true }).check();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(marker + '甲');
    await area
      .getByRole('checkbox', { name: '30-Knowledge/个人知识管理/方法', exact: true })
      .check();
    await expect(rows).toHaveCount(2);
    await area.getByRole('button', { name: '资料与隐私', exact: true }).click();
    const control = area
      .locator('.line')
      .filter({ has: area.page().getByRole('button', { name: note.relativePath, exact: true }) });
    await expect(control).toHaveCount(1);
    page.once('dialog', (d) => d.accept());
    await control.getByRole('button', { name: '停止分享', exact: true }).click();
    await expect(control).toHaveCount(0);
    expect([404, 410]).toContain((await visitor.request.get(url)).status());
  } finally {
    await visitor.close();
  }
});
