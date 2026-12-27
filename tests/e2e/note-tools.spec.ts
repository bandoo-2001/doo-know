import { test, expect } from '../support/browser-test';
import { readFile } from 'node:fs/promises';
test.use({ sourceEditorPreference: true });
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
test('templates and command center open the same period without replacing its Markdown', async ({
  page,
}, info) => {
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  const palette = page.getByRole('combobox', { name: '统一搜索', exact: true });
  await page.keyboard.press('Control+k');
  await palette.fill('本周周记');
  await palette.press('Enter');
  const template = page.getByLabel('笔记模板', { exact: true });
  await expect(template).toHaveValue('weekly');
  await page.getByLabel('模板日期').fill('2021-01-01');
  await expect(page.getByLabel('文件名', { exact: true })).toHaveValue('2020-W53 周记');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('本周成果');
  const id = new URL(page.url()).searchParams.get('note');
  expect(id).toBeTruthy();
  await page.keyboard.press('Control+Shift+k');
  await palette.fill('本周周记');
  await palette.press('Enter');
  await page.getByLabel('模板日期').fill('2020-12-31');
  await page.getByRole('button', { name: '打开本期笔记' }).click();
  await expect(template).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('note')).toBe(id);
  await page.keyboard.press('Control+Shift+k');
  await palette.fill('2020-W53');
  await expect(page.getByRole('option').filter({ hasText: '2020-W53 周记' }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await page.keyboard.press('Control+Shift+k');
  await palette.fill('新建笔记');
  await palette.press('Enter');
  await template.selectOption('book');
  await page.getByLabel('文件名', { exact: true }).fill('书评-' + info.project.name);
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('我的思考');
});
test('checklist converts to a linked task, completes and jumps from the command center', async ({
  page,
}, info) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const title = '整理素材-' + info.project.name;
  const content = '# 项目\n\n- [ ] ' + title + '\n\n```\n- [ ] 忽略示例\n```\n';
  const created = await page.request.post('/api/notes', {
    headers: { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token },
    data: {
      folderPath: '00-Inbox',
      fileName: '跟进-' + info.project.name + '.md',
      content,
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  async function related() {
    await page.goto('/?note=' + id);
    await expect(page.locator('.cm-content')).toBeVisible();
    await page.getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('button', { name: '关联任务', exact: true }).click();
  }
  await related();
  const convert = page.getByRole('button', { name: '转为任务' });
  await expect(convert).toHaveCount(1);
  await convert.click();
  await expect(page.getByLabel('任务标题', { exact: true })).toHaveValue(title);
  await page.getByRole('button', { name: '创建任务', exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBeTruthy();
  const task = new URL(page.url()).searchParams.get('task');
  await related();
  await expect(page.getByText('已完成 0 / 1', { exact: true })).toBeVisible();
  await expect(convert).toHaveCount(0);
  await page.getByRole('checkbox', { name: '完成 ' + title, exact: true }).click();
  await expect(page.getByText('已完成 1 / 1', { exact: true })).toBeVisible();
  expect((await (await page.request.get('/api/notes/' + id)).json()).content).toBe(content);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '关联任务' })).toHaveCount(0);
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('button', { name: '关联任务', exact: true }).click();
  await page.getByRole('button', { name: '固定到本篇' }).click();
  await expect(page.locator('.pinned-tasks summary')).toContainText('1 / 1');
  await page.reload();
  await expect(page.locator('.pinned-tasks summary')).toContainText('1 / 1');
  await page.keyboard.press('Control+Shift+k');
  const search = page.getByRole('combobox', { name: '统一搜索', exact: true });
  await search.fill(title);
  await page
    .getByRole('option')
    .filter({ hasText: '已完成' })
    .filter({ hasText: title })
    .first()
    .click();
  await expect.poll(() => new URL(page.url()).searchParams.get('task')).toBe(task);
  await expect(page.locator('.todo-main')).toBeVisible();
});

test('daily automation is opt-in, session scoped and does not duplicate a note', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  const palette = page.getByRole('combobox', { name: '统一搜索', exact: true });
  await page.keyboard.press('Control+k');
  await palette.fill('今日日记');
  await palette.press('Enter');
  const name = await page.getByLabel('文件名', { exact: true }).inputValue();
  await page.getByRole('button', { name: '管理周期规则', exact:true }).click();
  await page.getByRole('button', { name: '开启自动创建' }).click();
  await expect(page.getByRole('button', { name: '关闭自动创建' })).toBeVisible();
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/notes'))
      writes.push(req.postDataJSON().fileName);
  });
  await page.reload();
  await expect.poll(() => writes).toEqual([name + '.md']);
  await expect
    .poll(async () => JSON.stringify(await (await page.request.get('/api/tree')).json()))
    .toContain(name + '.md');
  await page.reload();
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page.keyboard.press('Control+k');
  await palette.fill('今日日记');
  await palette.press('Enter');
  await expect(page.getByRole('button', { name: '打开本期笔记' })).toBeVisible();
  await page.getByRole('button', { name: '管理周期规则', exact:true }).click();
  await page.getByRole('button', { name: '关闭自动创建' }).click();
  expect(writes).toHaveLength(1);
});

test('copy a custom note as a template with opt-in To Doo snapshot', async ({ page }, info) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token };
  const title = '计划示例' + info.project.name;
  const response = await page.request.post('/api/to-doo/commands', {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      action: 'create_task',
      payload: { title, due: { date: '2030-03-03', time: null, timeZone: 'UTC' } },
    },
  });
  expect(response.status()).toBe(200);
  const saved = '# {{标题}}\n\n{{日期}} · {{星期}}\n\n{{今日待办}}\n';
  const doc = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: '自定义模板.md',
      content: saved,
      requestId: crypto.randomUUID(),
    },
  });
  const { id } = await doc.json();
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('combobox', { name: '统一搜索', exact: true });
  await search.fill('从模板新建');
  await search.press('Enter');
  await page.getByLabel('笔记模板', { exact: true }).selectOption('custom');
  await page.getByLabel('模板日期').fill('2030-03-03');
  await page.locator('.template-options .ant-select').click();
  // Other workflows can add enough notes for the virtual list to unmount this option.
  await page.locator('.template-options .ant-select input').fill('自定义模板.md');
  await page
    .locator('.ant-select-item-option')
    .filter({ hasText: '自定义模板.md' })
    .first()
    .click();
  await page.getByRole('checkbox', { name: /带入本期/ }).check();
  await page.getByLabel('文件名', { exact: true }).fill('读书计划');
  await page.getByRole('button', { name: '预览笔记' }).click();
  const preview = page.getByLabel('新笔记预览');
  await expect(preview).toContainText(title);
  await page.getByLabel('笔记模板', { exact: true }).selectOption('monthly');
  await expect(preview).toHaveCount(0);
  await page.getByLabel('笔记模板', { exact: true }).selectOption('custom');
  await expect(page.getByLabel('文件名', { exact: true })).toHaveValue('读书计划');
  await page.getByRole('checkbox', { name: /带入本期/ }).check();
  await page.getByRole('button', { name: '预览笔记' }).click();
  await expect(preview).toContainText('读书计划');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText(title);
  await expect(page.locator('.cm-content')).toContainText('2030-03-03 · 星期日');
  expect((await (await page.request.get('/api/notes/' + id)).json()).content).toBe(saved);
});

test('quick center limits searches by scope and rejects late results', async ({ page }) => {
  const requests: string[] = [];
  let signal!: () => void;
  const pending = new Promise<void>((resolve) => {
    signal = resolve;
  });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/to-doo/note-tasks', async (route) => {
    requests.push('tasks');
    signal();
    await wait;
    await route
      .fulfill({ json: { items: [{ task: 'x', title: '不应出现的任务', status: 'todo' }] } })
      .catch(() => {});
  });
  await page.route('**/api/search/advanced', async (route) => {
    requests.push('notes');
    await route.fulfill({ json: { results: [] } });
  });
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('combobox', { name: '统一搜索', exact: true });
  const scope = page.getByRole('group', { name: '搜索范围' });
  await scope.getByRole('button', { name: '任务', exact: true }).click();
  await search.fill('测试');
  try {
    await pending;
    await search.press('Enter');
    await expect(page.getByLabel('新任务标题')).toHaveCount(0);
    await scope.getByRole('button', { name: '文件与目录' }).click();
    await search.fill('00-Inbox');
  } finally {
    release();
  }
  await expect(page.getByRole('option').filter({ hasText: '00-Inbox' }).first()).toBeVisible();
  await scope.getByRole('button', { name: '操作', exact: true }).click();
  await search.fill('没有对应操作');
  await expect(page.getByText('此范围没有匹配项')).toBeVisible();
  await search.press('ArrowDown');
  await search.fill('打开设置');
  await expect(page.getByRole('option').filter({ hasText: '打开设置' })).toBeVisible();
  await expect(page.getByText('不应出现的任务')).toHaveCount(0);
  expect(requests).toEqual(['tasks']);
});
