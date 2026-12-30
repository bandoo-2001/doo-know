import { test, expect } from '../support/browser-test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';

test('普通回答刷新可接回，附件可重开，错题和子任务按真实回执恢复', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.setTimeout(60000);
  page.setDefaultTimeout(7500);
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const origin = baseURL!;
  const headers = {
    origin,
    'x-csrf-token': (await (await page.request.get('/api/security/csrf')).json()).token,
  };
  let release: () => void = () => {};
  const finish = new Promise<void>((done) => (release = done));
  const calls: string[] = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const piece of req) data += piece;
    calls.push(data);
    const tasks = JSON.parse(data).messages[0].content.includes('提取明确');
    res.setHeader('Content-Type', 'application/x-ndjson');
    if (!tasks) {
      res.write(JSON.stringify({ message: { content: '正在分项验证' }, done: false }) + '\n');
      await finish;
    }
    const result = tasks
      ? JSON.stringify({ tasks: [{ title: '复查执行阶段', date: null, source: 1 }] })
      : '。仅核对计划和实际耗时。[1]';
    res.end(
      JSON.stringify({
        message: { content: result },
        done: true,
        prompt_eval_count: 90,
        eval_count: 62,
      }) + '\n',
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const id = randomUUID().slice(0, 6);
    const settings = await (await page.request.get('/api/ai/settings')).json();
    const model = await page.request.put('/api/ai/connections', {
      headers,
      data: {
        version: settings.version,
        name: '继续学习' + id,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
        remoteAllowed: false,
        models: [{ name: 'learn', label: 'learn', inputPrice: 0, outputPrice: 0 }],
        chatModel: 'learn',
      },
    });
    expect(model.ok(), await model.text()).toBeTruthy();
    const note = await (
      await page.request.post('/api/notes', {
        headers,
        data: {
          folderPath: '00-Inbox',
          fileName: '示例专题-' + id + '.md',
          content: '# 原有专题\n\n原文保留。',
          requestId: randomUUID(),
        },
      })
    ).json();
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto('/?view=apps&app=assistant');
    const fileName = '材料-' + id + '.txt';
    await page.getByLabel('选择临时文件').setInputFiles({
      name: fileName,
      mimeType: 'text/plain',
      buffer: Buffer.from('首行不发送\n只讲实际耗时\n末行不发送'),
    });
    const dlg = page.getByRole('dialog', { name: '浏览临时附件' });
    await btn('查找文字').click();
    await dlg.getByLabel('查找文档内容').fill('只讲实际耗时');
    await dlg.locator('.find-text button').click();
    await expect(dlg.getByRole('status')).toContainText('已选 6 字');
    await btn('加入选段').click();
    if (await dlg.isVisible()) await btn('关闭附件预览').click();
    await page.getByLabel('向 AI 提问').fill('解释耗时');
    await btn('预览发送内容').click();
    await btn('确认发送').click();
    await expect(page.locator('.ai-turn').last()).toContainText('正在分项验证');
    expect(calls[0]).not.toMatch(/首行不发送|末行不发送/);
    await page.reload();
    await btn('接回上次回答').click();
    await expect(page.locator('.ai-turn').last()).toContainText('正在分项验证');
    release();
    await expect(btn('记错题与复习')).toBeVisible();
    expect(calls).toHaveLength(1);
    await btn('记错题与复习').click();
    const book = page.getByRole('dialog', { name: '学习记录' });
    await book.getByLabel('错因、理解和复习建议').fill('把耗时和速度的分母混淆了');
    await btn('保存复习记录').click();
    await expect(book).toContainText('解释耗时');
    await book.locator('summary').first().click();
    await page.screenshot({ path: info.outputPath('study-cards.png'), scale: 'css' });
    await btn('明天复习').click();
    await expect(book).toContainText('复习记录已保存');
    await btn('关闭学习记录').click();
    await btn('追加到专题').click();
    const append = page.getByRole('dialog', { name: '追加到专题' });
    await append.getByLabel('选择追加目标').selectOption(note.id);
    await btn('核对目标原文').click();
    await expect(append).toContainText('原文保留');
    await btn('确认追加到专题').click();
    await expect(append).not.toBeVisible();
    const current = await (await page.request.get('/api/notes/' + note.id)).json();
    expect(current.content).toContain('原文保留。');
    expect(current.content).toContain('仅核对计划和实际耗时');
    const picker = page.getByLabel('选择临时文件');
    await picker.setInputFiles({
      name: fileName,
      mimeType: 'text/plain',
      buffer: Buffer.from('只在当前会话里暂存。'),
    });
    await expect(dlg).toBeVisible();
    await btn('关闭附件预览').click();
    if (await btn('展开资料与选项').isVisible()) await btn('展开资料与选项').click();
    await btn('会话附件').click();
    page.on('dialog', async (d) => {
      await d.accept();
    });
    await btn('暂存 24 小时').click();
    await expect(btn('打开暂存文件')).toBeEnabled();
    await page.screenshot({ path: info.outputPath('temporary.png'), scale: 'css' });
    await btn('关闭学习记录').click();
    await page.reload();
    await btn('会话历史').click();
    await btn('打开').first().click();
    await expect(btn('记错题与复习')).toBeVisible();
    if (await btn('展开资料与选项').isVisible()) await btn('展开资料与选项').click();
    await btn('会话附件').click();
    await btn('打开暂存文件').click();
    await expect(dlg.getByLabel('提取的文字')).toHaveValue('只在当前会话里暂存。');
    await btn('加入文字').click();
    if (await dlg.isVisible()) await btn('关闭附件预览').click();
    await page.getByLabel('AI 用途').selectOption('tasks');
    await btn('预览发送内容').click();
    await btn('确认发送').click();
    await btn('拆分子任务').first().click();
    await page.getByLabel('子任务清单').fill('核对起点\n对照结束时间');
    await btn('加入待确认清单').click();
    await btn('确认创建 3 项待办').click();
    await expect(page.locator('.ai-turn').last()).toContainText('已添加到 To Doo · 3');
    const tasks = await (await page.request.get('/api/to-doo/state?kind=task&limit=1000')).json();
    const parent = tasks.tasks.find((v: any) => v.title === '复查执行阶段');
    expect(tasks.tasks.filter((v: any) => v.parentTaskId === parent.id)).toHaveLength(2);
    await page.reload();
    await btn('会话历史').click();
    await btn('打开').first().click();
    await expect(page.locator('.ai-turn').last().getByLabel('任务名称 3')).toBeDisabled();
    await btn('会话历史').click();
    await btn('操作记录').first().click();
    await expect(book).toContainText('核对起点');
    await expect(book).toContainText('追加专题');
    await page.screenshot({ path: info.outputPath('activity.png'), scale: 'css' });
    await btn('关闭学习记录').click();
    await page.goto('/?view=apps&app=assistant');
    await btn('选择任务').click();
    const only = page.getByRole('dialog', { name: '选择指定任务' });
    await only
      .getByRole('checkbox', { name: /核对起点/ })
      .first()
      .check();
    await btn('选用 1 项任务').click();
    await page.getByLabel('向 AI 提问').fill('这一个任务如何安排？');
    await btn('预览发送内容').click();
    await expect(page.locator('.ai-source')).toHaveCount(1);
    await expect(page.locator('.ai-source')).toContainText('核对起点');
    await expect(page.locator('.ai-source')).not.toContainText('对照结束时间');
    expect(calls).toHaveLength(2);
  } finally {
    release();
    server.closeAllConnections();
    server.close();
  }
});
test('网页摘录可以先核对目标再追加，目标变化时保留两个版本', async ({ page, baseURL }, info) => {
  page.setDefaultTimeout(9000);
  await page.context().addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
  const headers = { origin: baseURL!, 'x-csrf-token': csrf };
  const note = await (
    await page.request.post('/api/notes', {
      headers,
      data: {
        folderPath: '00-Inbox',
        fileName: '复习笔记-' + randomUUID().slice(0, 5) + '.md',
        content: '最初记录',
        requestId: randomUUID(),
      },
    })
  ).json();
  expect(note.id).toBeTruthy();
  const input = new URLSearchParams({
    title: '技术社区',
    text: '社区讨论摘录',
    url: 'https://example.org/study?private=secret',
  });
  await page.goto('/#clip?' + input);
  await page.getByRole('button', { name: '加入专题', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '追加到专题' });
  await dialog.getByLabel('选择追加目标').selectOption(note.id);
  const read = dialog.getByRole('button', { name: '核对目标原文' });
  const save = dialog.getByRole('button', { name: '确认追加到专题' });
  await read.click();
  await expect(dialog.getByLabel('专题新增内容')).toHaveValue(/社区讨论摘录/);
  await expect(dialog.getByLabel('专题新增内容')).not.toHaveValue(/secret/);
  const race = await page.request.put('/api/notes/' + note.id, {
    headers,
    data: {
      content: '另一台设备新写入的内容',
      expectedModifiedAt: note.modifiedAt,
      requestId: randomUUID(),
    },
  });
  expect(race.ok(), await race.text()).toBe(true);
  await save.click();
  await expect(dialog).toContainText('笔记已有修改');
  await read.click();
  await expect(dialog).toContainText('另一台设备新写入的内容');
  await page.screenshot({ path: info.outputPath('capture-topic.png'), scale: 'css' });
  await save.click();
  await expect(dialog).not.toBeVisible();
  const result = (await (await page.request.get('/api/notes/' + note.id)).json()).content;
  expect(result).toContain('另一台设备新写入的内容');
  expect(result).toContain('社区讨论摘录');
  expect(result).not.toContain('secret');
});
