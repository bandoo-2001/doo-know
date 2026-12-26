import { readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import type { Page } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import type { AiInput } from '../../shared/ai-contracts';
import type { NoteDocument } from '../../shared/contracts';
import type { StudioSnapshot } from '../../shared/studio';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
async function fixture(page: Page) {
  const response = await page.request.get('/api/security/csrf');
  const headers = {
    origin: new URL(response.url()).origin,
    'x-csrf-token': (await response.json()).token,
  };
  const key = '核对资料' + randomUUID().slice(0, 7);
  const create = async (label: string, cost: number) => {
    const result = await page.request.post('/api/notes', {
      headers,
      data: {
        folderPath: '00-Inbox',
        fileName: key + label + '.md',
        content: '# 设备核验\n\n预算上限：' + cost + '\n\n设备核验依据需要补充。',
        requestId: randomUUID(),
      },
    });
    expect(result.status()).toBe(201);
    return result.json() as Promise<NoteDocument>;
  };
  return { a: await create('甲', 300), b: await create('乙', 500), key, headers };
}
async function studio(page: Page) {
  await page.goto('/?view=apps');
  await page.getByRole('button', { name: /个人工作台 · 项目空间/ }).click();
  const area = page.locator('.studio');
  await expect(area.locator('.status').first()).toContainText('已同步');
  return area;
}
test('阅读路线保留进度，关系图按层展示，正文检查列出差异和来源', async ({ page }) => {
  const { a, b, key } = await fixture(page);
  const messages: string[] = [];
  page.on('pageerror', (e) => messages.push(e.message));
  let area = await studio(page);
  const click = async (name: string) => area.getByRole('button', { name, exact: true }).click();
  await click('关系地图');
  await area.getByLabel('筛选关系节点').fill(key);
  await area.getByLabel('关系起点').selectOption('note:' + a.id);
  await click('阅读路线');
  await area.getByLabel('关系终点').selectOption('note:' + b.id);
  await click('追加下一篇');
  await expect(area.getByText(/路线 \d+ · 0 \/ 2 已读/).first()).toBeVisible();
  await expect(area.locator('.status').first()).toContainText('已同步');
  await area.getByRole('button', { name: '标为已读', exact: true }).first().click();
  await expect(area.locator('.status').first()).toContainText('已同步');
  area = await studio(page);
  await click('关系地图');
  await click('阅读路线');
  await expect(area.getByText(/路线 1 · 1 \/ 2 已读/)).toBeVisible();
  await click('探索');
  await area.getByLabel('筛选关系节点').fill(key);
  await area.getByLabel('关系起点').selectOption('note:' + a.id);
  await expect(area.getByRole('group', { name: '邻近关系图' })).toBeVisible();
  await click('关系历史');
  await expect(area.getByText(/建立 · .* → 下一篇 →/)).toBeVisible();
  await click('主题与审查');
  await area.getByRole('button', { name: /检查本批/ }).click();
  await expect(area.getByText('同名字段取值不同', { exact: true })).toBeVisible();
  await expect(area.getByRole('button', { name: /预算上限：500/ })).toBeVisible();
  await area.getByRole('button', { name: '对照与合并预览' }).first().click();
  await expect(area.getByLabel('合并预览')).toHaveValue(/预算上限：300[\s\S]*预算上限：500/);
  expect(messages).toEqual([]);
});
test('项目问答锁定资料，批量建议确认后可写入及撤销', async ({ page }) => {
  const { a, b, key, headers } = await fixture(page);
  const snapshot: StudioSnapshot = await (await page.request.get('/api/studio')).json();
  const id = randomUUID();
  snapshot.data.projects.unshift({
    id,
    name: key,
    notes: [a.id, b.id],
    files: [],
    tasks: [],
    journal: [],
  });
  const save = await page.request.put('/api/studio', { headers, data: snapshot });
  expect(save.status()).toBe(200);
  const settings = await (await page.request.get('/api/ai/settings')).json();
  const model = randomUUID();
  settings.connections = [
    {
      id: model,
      name: '界面演练',
      provider: 'ollama',
      local: true,
      remoteAllowed: false,
      models: [{ name: 'test', label: 'Test' }],
    },
  ];
  settings.preferences.roles.chat = model + '/test';
  settings.preferences.roles.knowledge = model + '/test';
  await page.route('**/api/ai/settings', (route) => route.fulfill({ json: settings }));
  const requests: AiInput[] = [];
  let sent = 0;
  const refs = [a, b].map((doc, i) => ({
    index: i + 1,
    noteId: doc.id,
    path: doc.relativePath,
    title: doc.title,
    kind: 'note',
    hash: createHash('sha256').update(doc.content).digest('hex'),
    line: 1,
  }));
  await page.route('**/api/ai/preview', (route) => {
    const request = route.request().postDataJSON() as AiInput;
    requests.push(request);
    return route.fulfill({
      json: {
        id: randomUUID(),
        job: request.job,
        question: request.question,
        model: 'test',
        destination: '仅供测试',
        local: true,
        temporary: false,
        sources: refs.map((s, i) => ({ ...s, text: [a, b][i].content })),
        warning: '',
        inputEstimate: 10,
      },
    });
  });
  await page.route('**/api/ai/answer', (route) => {
    sent++;
    const result = {
      conversation: randomUUID(),
      done: {
        id: randomUUID(),
        job: 'organize',
        created: new Date().toISOString(),
        question: '整理',
        answer: '整理建议',
        model: 'test',
        warning: '',
        sources: refs,
        citations: [1, 2],
        tasks: [],
        input: 1,
        output: 1,
        cost: 0,
        estimated: true,
        proposals: refs.map((s, i) => ({
          source: s.index,
          title: '已核对' + i,
          folder: '',
          tags: ['测试标签'],
          related: [],
        })),
      },
    };
    return route.fulfill({
      contentType: 'application/x-ndjson',
      body: JSON.stringify(result) + '\n',
    });
  });
  const area = await studio(page);
  await area.getByRole('button', { name: '项目空间', exact: true }).click();
  await area.getByLabel('分析模板').selectOption({ label: '整理标题与标签' });
  await area.getByRole('button', { name: '预览项目问答' }).click();
  const panel = page.locator('.knowledge-ai');
  await expect(panel.getByRole('button', { name: '确认发送' })).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(sent).toBe(0);
  expect(requests[0].project?.id).toBe(id);
  expect(requests[0].noteIds?.slice().sort()).toEqual([a.id, b.id].sort());
  expect(requests[0].scope).toBe('picked');
  await panel.getByRole('button', { name: '确认发送' }).click();
  await panel.getByRole('button', { name: '预览批量标题与标签' }).click();
  const check = panel.locator('.batch').getByRole('checkbox');
  await expect(check).toHaveCount(2);
  const content = async (n: NoteDocument) =>
    (await (await page.request.get('/api/notes/' + n.id)).json()).content;
  expect(await content(a)).toBe(a.content);
  await check.first().check();
  page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: '确认选中修改' }).click();
  await expect.poll(() => content(a)).toContain('测试标签');
  expect(await content(b)).toBe(b.content);
  await expect(check.first()).not.toBeChecked();
  await check.first().check();
  page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: '撤销选中修改' }).click();
  await expect.poll(() => content(a)).toBe(a.content);
  expect(sent).toBe(1);
});

test('会议纪要和原始笔记追踪同一任务，重复提取时提示已有事项', async ({ page }) => {
  const { a, headers, key } = await fixture(page);
  const model = randomUUID();
  const settings = await (await page.request.get('/api/ai/settings')).json();
  settings.connections = [
    {
      id: model,
      name: '会议演练',
      provider: 'ollama',
      local: true,
      remoteAllowed: false,
      models: [{ name: 'test', label: 'Test' }],
    },
  ];
  settings.preferences.roles.chat = settings.preferences.roles.knowledge = model + '/test';
  const title = '复核会议安排' + key;
  const source = {
    index: 1,
    noteId: a.id,
    path: a.relativePath,
    title: a.title,
    kind: 'note',
    hash: createHash('sha256').update(a.content).digest('hex'),
    line: 1,
  };
  await page.route('**/api/ai/settings', (r) => r.fulfill({ json: settings }));
  await page.route('**/api/ai/preview', (r) => {
    const question = r.request().postDataJSON().question;
    return r.fulfill({
      json: {
        id: randomUUID(),
        job: 'tasks',
        question,
        model: 'test',
        destination: '仅供测试',
        local: true,
        temporary: false,
        sources: [{ ...source, text: a.content }],
        warning: '',
        inputEstimate: 10,
      },
    });
  });
  await page.route('**/api/ai/answer', (r) =>
    r.fulfill({
      contentType: 'application/x-ndjson',
      body:
        JSON.stringify({
          conversation: randomUUID(),
          done: {
            id: randomUUID(),
            job: 'tasks',
            meeting: true,
            created: new Date().toISOString(),
            question: '形成纪要',
            answer: '## 会议要点\n准备下周例会 [1]\n\n## 决策\n周三确认 [1]',
            model: 'test',
            warning: '',
            sources: [source],
            citations: [1],
            tasks: [{ title, source: 1 }],
            input: 4,
            output: 2,
            cost: 0,
            estimated: true,
          },
        }) + '\n',
    }),
  );
  const panel = page.locator('.knowledge-ai');
  async function extract() {
    await page.goto('/?note=' + a.id);
    // The mobile home also offers AI while the incoming note is loading.
    const header = page.locator('.note-header');
    await expect(header.locator('h1')).toBeVisible();
    await expect(page.locator('main.main-content')).toHaveAttribute('aria-busy', 'false');
    await header.getByRole('button', { name: 'AI 知识助手', exact: true }).click();
    await panel.getByLabel('AI 用途').selectOption('tasks');
    await panel.getByRole('checkbox', { name: '会议纪要与决策' }).check();
    await panel.getByLabel('向 AI 提问').fill('形成纪要');
    await panel.getByRole('button', { name: '预览发送内容' }).click();
    await panel.getByRole('button', { name: '确认发送' }).click();
    await expect(panel.getByLabel('任务名称 1')).toHaveValue(title);
  }
  const list = async (noteId: string) =>
    (
      await (
        await page.request.post('/api/to-doo/note-tasks', { headers, data: { noteId } })
      ).json()
    ).items;
  await extract();
  await panel.getByRole('button', { name: '存为笔记', exact: true }).click();
  const stored = page.waitForResponse(
    (resp) => resp.url().endsWith('/api/notes') && resp.request().method() === 'POST',
  );
  await panel.getByRole('button', { name: '确认新建笔记', exact: true }).click();
  const minutes = await (await stored).json();
  await expect(panel.getByText(/已保存会议纪要/)).toBeVisible();
  await panel.getByRole('button', { name: '确认创建 1 项待办' }).click();
  await expect(panel.getByText('已关联纪要', { exact: true })).toBeVisible();
  const linked = await list(minutes.id);
  expect(linked).toHaveLength(1);
  expect((await list(a.id))[0].task).toBe(linked[0].task);
  await extract();
  await expect(panel.getByText(/同一来源已有 1 项同名任务/)).toBeVisible();
  expect(await list(a.id)).toHaveLength(1);
});
