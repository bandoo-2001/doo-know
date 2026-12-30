import { chooseGraphMode, openGraphPanel } from '../support/graph-navigation';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function auth(page: Page) {
  const response = await page.request.get('/api/security/csrf');
  return { origin: new URL(response.url()).origin, 'x-csrf-token': (await response.json()).token };
}
async function command(page: Page, action: string, payload: object) {
  const result = await page.request.post('/api/to-doo/commands', {
    headers: await auth(page),
    data: { action, payload, requestId: randomUUID() },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).ids[0] as string;
}
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const getStudio = async (page: Page) => (await page.request.get('/api/studio')).json();

test('四个主入口和更多功能保留返回路径', async ({ page, isMobile }, info) => {
  await page.goto('/');
  const nav = page.locator(isMobile ? '.workspace-tabbar' : '.rail-notes-navigation');
  await expect(nav.locator('button').first()).toBeVisible();
  await expect(nav.locator('button').filter({ hasText: /^(笔记|阅读|项目|To Doo)$/ })).toHaveCount(
    4,
  );
  await expect(page.locator('.apps-grid')).toHaveCount(0);
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page.screenshot({
    path: info.outputPath('home.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await nav.getByRole('button', { name: '阅读中心', exact: true }).click();
  await expect(page.locator('.reading-view')).toBeVisible();
  await page.locator('.back-apps').click();
  await expect(page.locator('.notebook-home')).toBeVisible();
  await nav.getByRole('button', { name: isMobile ? '更多导航' : '更多', exact: true }).click();
  await expect(button(page, '知识图谱')).toBeVisible();
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations === 1)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
  await page.screenshot({
    path: info.outputPath('more.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await button(page, '分享与发布').click();
  await expect(page.locator('.review-overview')).toBeVisible();
  await expect(page.locator('.review-overview button')).toHaveCount(4);
});
test('统一搜索按范围和模式查找资料与操作', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page.keyboard.press('Control+Shift+k');
  const input = page.getByRole('combobox', { name: '统一搜索', exact: true });
  await input.fill('学习');
  await page
    .getByRole('group', { name: '搜索范围' })
    .getByRole('button', { name: '笔记', exact: true })
    .click();
  const request = page.waitForRequest(
    (r) => r.url().endsWith('/api/search/advanced') && r.postDataJSON().mode === 'text',
  );
  await page.getByLabel('检索方式').selectOption('text');
  expect((await request).postDataJSON().query).toBe('学习');
  await page.screenshot({
    path: info.outputPath('search.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await page
    .getByRole('group', { name: '搜索范围' })
    .getByRole('button', { name: '操作', exact: true })
    .click();
  await input.fill('知识发现');
  await page.getByRole('option', { name: /打开知识发现/ }).click();
  await expect(page.locator('.knowledge-map')).toBeVisible();
  await expect(page.getByText('检查原文与待补资料', { exact: true })).toBeVisible();
});
test('图谱四个视图沿用当前笔记和可回退的链接', async ({ page, isMobile }, info) => {
  const id = (
    await (
      await page.request.post('/api/notes', {
        headers: await auth(page),
        data: {
          fileName: '图谱-' + randomUUID().slice(0, 6) + '.md',
          folderPath: '00-Inbox',
          content: '# 主题',
          requestId: randomUUID(),
        },
      })
    ).json()
  ).id;
  await page.goto('/?view=apps&app=graph&graphNote=' + id + '&graphView=notes');
  const nav = page.locator(isMobile ? '.workspace-tabbar' : '.rail-notes-navigation');
  await expect(page.locator('.graph-workspace')).toBeVisible();
  const tab = (name: string) => nav.getByRole('button', { name, exact: true });
  await expect(tab('笔记关系')).toHaveAttribute('aria-current', 'page');
  await tab('概念关系').click();
  await expect(tab('概念关系')).toHaveAttribute('aria-current', 'page');
  await tab('手工关系').click();
  await expect(page.getByLabel('关系起点')).toHaveValue('note:' + id);
  await tab('知识发现').click();
  await expect(page.getByText('检查原文与待补资料', { exact: true })).toBeVisible();
  await expect(page).toHaveURL((url) => url.searchParams.get('graphNote') === id);
  await page.screenshot({
    path: info.outputPath('graph.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await page.goBack();
  await expect(page.getByRole('button', { name: '阅读路线' })).toBeVisible();
});
test('项目跟随清单，日志及复盘写入 Markdown，丢失回执不重复', async ({ page }, info) => {
  const marker = '研究' + randomUUID().slice(0, 6);
  const listId = await command(page, 'save_entity', { kind: 'list', entity: { name: marker } });
  const task = await command(page, 'create_task', { title: marker + '行动', listId });
  const state = await getStudio(page);
  const project = { id: randomUUID(), name: marker, notes: [], files: [], tasks: [], journal: [] };
  state.data.projects.push(project);
  expect(
    (await page.request.put('/api/studio', { headers: await auth(page), data: state })).ok(),
  ).toBe(true);
  const url = '/?view=apps&app=projects&project=' + project.id;
  const current = async () =>
    (await getStudio(page)).data.projects.find((p: any) => p.id === project.id);
  await page.goto(url);
  const panel = page.locator('.project-view');
  await panel.locator('.project-links summary').click();
  await panel.getByRole('checkbox', { name: marker, exact: true }).check();
  await expect.poll(async () => (await current()).listIds).toEqual([listId]);
  expect((await current()).tasks).toEqual([]);
  await expect(
    panel.locator('.project-lanes button.item').filter({ hasText: marker + '行动' }),
  ).toHaveCount(1);
  await panel.locator('.project-links summary').click();
  await button(page, '写进展').click();
  const ids: string[] = [];
  await page.route('**/api/web-capture/save', async (route) => {
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length === 1) {
      const first = await route.fetch();
      expect(first.ok()).toBe(true);
      await route.abort();
    } else await route.continue();
  });
  await page.getByLabel('工作日志内容').fill('完成第一节\n\n保留这段 **原文**');
  await button(page, '添加日志').click();
  await button(page, '核对原笔记请求').click();
  await expect.poll(async () => (await current()).journal.length).toBe(1);
  expect(ids).toEqual([ids[0], ids[0]]);
  const saved = await current();
  expect(saved.notes).toContain(saved.journal[0].noteId);
  expect(
    (await (await page.request.get('/api/notes/' + saved.journal[0].noteId)).json()).content,
  ).toContain('完成第一节\n\n保留这段 **原文**');
  await panel.locator('.project-management summary').click();
  await button(page, '保存复盘笔记').click();
  await expect.poll(async () => (await current()).notes.length).toBe(2);
  await page.screenshot({
    path: info.outputPath('project.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await command(page, 'create_task', { title: marker + '新增', listId });
  await page.reload();
  await expect(
    panel.locator('.project-lanes button.item').filter({ hasText: marker + '新增' }),
  ).toHaveCount(1);
  await button(page, '行动').click();
  await button(page, '打开清单 · ' + marker).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('list') === listId);
  await button(page, '显示选项').click();
  await button(page, '打开项目 · ' + marker).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('project') === project.id);
  expect(
    (await (await page.request.get('/api/to-doo/state?kind=task&ids=' + task)).json()).tasks[0]
      .listId,
  ).toBe(listId);
  await button(page, '日志').click();
  const journal = panel.locator('.project-log').filter({ hasText: '工作日志' }).first();
  await expect(journal.getByRole('button', { name: '打开原文' })).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await journal.getByRole('button', { name: '解除关联' }).click();
  await expect.poll(async () => (await current()).journal.length).toBe(1);
  expect((await current()).notes).not.toContain(saved.journal[0].noteId);
  expect((await page.request.get('/api/notes/' + saved.journal[0].noteId)).ok()).toBe(true);
});

test('可选模块按设备隐藏，历史复盘能保存为 Markdown', async ({ page }) => {
  const marker = '复盘' + randomUUID().slice(0, 6),
    now = new Date().toISOString(),
    today = now.slice(0, 10);
  await command(page, 'save_entity', {
    kind: 'review',
    entity: {
      name: marker,
      content: '保留 **收获**',
      from: today,
      to: today,
      capturedAt: now,
      metrics: { completed: 5 },
    },
  });
  await page.goto('/?view=apps&app=to-doo&appSection=stats&appPage=reviews');
  const row = page.getByRole('article', { name: '复盘 ' + marker, exact: true });
  await expect(row).toBeVisible();
  await button(page, '显示选项').click();
  await page.locator('.optional-modules summary').click();
  const option = page.getByRole('checkbox', { name: '专注', exact: true });
  await option.uncheck();
  await page.reload();
  await expect(row).toBeVisible();
  await button(page, '显示选项').click();
  await page.locator('.optional-modules summary').click();
  await expect(option).not.toBeChecked();
  await option.check();
  await button(page, '显示选项').click();
  const save = page.waitForResponse((r) => r.url().endsWith('/api/web-capture/save'));
  await row.getByRole('button', { name: '保存为笔记' }).click();
  const receipt = await (await save).json();
  await row.getByRole('button', { name: '打开复盘笔记' }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('note') === receipt.id);
  const note = await (await page.request.get('/api/notes/' + receipt.id)).json();
  expect(note.content).toContain('保留 **收获**');
  expect(note.content).toContain('完成行动 · 5 项');
});

test('连接设置先预览外部日历，逐项确认后才同步', async ({ page }) => {
  const applied: unknown[] = [];
  await page.route('**/api/studio/calendar/preview', (route) =>
    route.fulfill({
      json: [
        {
          title: '远端读书会',
          reason: '远端新增',
          direction: 'pull',
          destination: '测试日历',
          token: 'schedule-1',
        },
        {
          title: '双端差异',
          reason: '人工核对',
          direction: 'review',
          destination: '测试日历',
          token: 'schedule-2',
        },
      ],
    }),
  );
  await page.route('**/api/studio/calendar/apply', (route) => {
    applied.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto('/?view=apps&app=to-doo&appSection=settings&appPage=connections');
  await page.getByRole('tab', { name: '日历', exact: true }).click();
  await page.getByText('同步 CalDAV 与 Google Calendar', { exact: true }).click();
  await button(page, '检查远端变化').click();
  await page.getByText('双端差异 · 人工核对').click();
  await expect(
    page.locator('.calendar-exchange details').filter({ hasText: '双端差异' }).locator('button'),
  ).toHaveCount(0);
  await page.getByText('远端读书会 · 远端新增').click();
  await button(page, '接收日程').click();
  const dialog = page.getByRole('dialog', { name: '确认操作' });
  await expect(dialog).toContainText('测试日历');
  await dialog.getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
  expect(applied).toEqual([]);
  await button(page, '接收日程').click();
  await dialog.getByRole('button', { name: /确\s*认/ }).click();
  await expect.poll(() => applied).toEqual([{ token: 'schedule-1', source: 'caldav' }]);
  await expect(page.locator('.calendar-exchange details')).toHaveCount(0);
});

test('从笔记关系向知识助手传递已选原文和问题，等待用户发送', async ({ page }) => {
  const marker = '主题验证' + randomUUID().slice(0, 6);
  const question = '这篇笔记有哪些关键观点？';
  const note = await page.request.post('/api/notes', {
    headers: await auth(page),
    data: {
      fileName: marker + '.md',
      folderPath: '00-Inbox',
      content: '# ' + marker,
      requestId: randomUUID(),
    },
  });
  expect(note.ok()).toBe(true);
  const id = (await note.json()).id;
  const settings = await (await page.request.get('/api/ai/settings')).json();
  const model = randomUUID();
  settings.connections = [
    {
      id: model,
      name: '图谱联动测试',
      provider: 'ollama',
      local: true,
      remoteAllowed: false,
      models: [{ name: 'test', label: 'Test' }],
    },
  ];
  settings.preferences.roles.chat = settings.preferences.roles.knowledge = model + '/test';
  const submissions: string[] = [];
  const previews: unknown[] = [];
  await page.route('**/api/ai/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/ai/settings') return route.fulfill({ json: settings });
    if (url.pathname === '/api/ai/preview') {
      const input = route.request().postDataJSON();
      previews.push(input);
      return route.fulfill({
        json: {
          id: randomUUID(),
          question: input.question,
          job: input.job,
          model: 'test',
          local: true,
          destination: '测试连接',
          temporary: false,
          warning: '',
          inputEstimate: 10,
          sources: [
            {
              index: 1,
              kind: 'note',
              title: marker,
              path: '00-Inbox/' + marker + '.md',
              line: 1,
              text: '# ' + marker,
              noteId: id,
              hash: '0'.repeat(64),
            },
          ],
        },
      });
    }
    if (url.pathname === '/api/ai/answer') {
      submissions.push(url.pathname);
      return route.abort();
    }
    await route.continue();
  });
  await page.goto('/?view=apps&app=graph&graphView=notes&graphNote=' + id);
  await expect(page.locator('.graph-workspace')).toBeVisible();
  await chooseGraphMode(page, '显示方式', '列表');
  await page.locator('.graph-node-select').filter({ hasText: marker }).click();
  const drawer = page.getByRole('dialog', { name: '图谱详情' });
  if (page.viewportSize()!.width < 720)
    await drawer.getByRole('button', { name: '图谱问答', exact: true }).click();
  else await openGraphPanel(page, '问答');
  const panel = page.getByRole('dialog', { name: '图谱问答' });
  await panel.getByLabel('问题', { exact: true }).fill(question);
  await panel.getByRole('button', { name: /在知识助手核对原文/ }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('app') === 'assistant');
  await expect(button(page, '确认发送')).toBeVisible();
  expect(previews).toMatchObject([{ job: 'ask', scope: 'picked', question, noteIds: [id] }]);
  await expect(page.getByText(question, { exact: true })).toBeVisible();
  await expect(page.locator('.ai-source').filter({ hasText: marker })).toBeVisible();
  expect(submissions).toEqual([]);
});
