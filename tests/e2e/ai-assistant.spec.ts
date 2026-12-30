import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test('owners can connect two models, inspect evidence and confirm drafts and tasks', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.setTimeout(85000);
  const requests: string[] = [];
  const model = createServer(async (req, res) => {
    if (req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [{ name: 'alpha' }, { name: 'beta' }] }));
      return;
    }
    if (req.url === '/api/show') {
      res.end(JSON.stringify({ capabilities: ['completion', 'vision'] }));
      return;
    }
    let body = '';
    for await (const data of req) body += data;
    requests.push(body);
    const input = JSON.parse(body);
    const system = String(input.messages[0].content);
    const content = system.includes('提取明确')
      ? JSON.stringify({ tasks: [{ title: '核对恢复结果', date: '2026-12-28', source: 1 }] })
      : system.includes('逐篇提出')
        ? JSON.stringify({
            proposals: [
              {
                source: 1,
                title: '备份调整',
                tags: ['照片', '同步'],
                folder: '30-Knowledge',
                related: [],
              },
            ],
          })
        : system.includes('润色')
          ? '夜间备份。'
          : input.model === 'alpha'
            ? '备份在凌晨开始。[1]\n\n**后续安排**\n\n- 周日检查恢复结果。'
            : '第二个模型的回答 [1]';
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { content: content.slice(0, 3) }, done: false }) + '\n');
    res.end(
      JSON.stringify({
        message: { content: content.slice(3) },
        done: true,
        prompt_eval_count: 123,
        eval_count: 28,
      }) + '\n',
    );
  });
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (model.address() as { port: number }).port;
  try {
    await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
    const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
    const response = await page.request.post('/api/notes', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf },
      data: {
        folderPath: '00-Inbox',
        fileName: '相册备份与恢复计划.md',
        content: '# 相册备份与恢复计划\n\n凌晨同步照片。\n\n周日核对恢复结果。',
        requestId: crypto.randomUUID(),
      },
    });
    expect(response.status()).toBe(201);
    const note = await response.json();
    await page.goto('/?view=settings&section=ai');
    const prefs = page.locator('.ai-prefs');
    await expect(prefs.locator('.ai-presets')).toBeVisible();
    await page.screenshot({ path: info.outputPath('connections.png'), scale: 'css' });
    await prefs.getByRole('button', { name: '添加连接' }).click();
    await prefs.getByLabel('服务商').selectOption('ollama');
    await prefs.getByLabel('基础地址').fill(url);
    await expect(prefs.getByLabel('选取 alpha')).toBeChecked();
    await prefs.getByLabel('选取 beta').check();
    await expect(prefs.getByLabel('默认问答模型')).toHaveValue('alpha');
    expect(requests).toHaveLength(0);
    await prefs.getByRole('button', { name: '保存连接' }).click();
    await prefs.getByRole('button', { name: '测试', exact: true }).click();
    await expect(prefs).toContainText('连接正常');
    await prefs.getByRole('tab', { name: '用途与隐私' }).click();
    await prefs.getByLabel('长期记忆').fill('用短句回答。');
    await prefs.getByRole('button', { name: '保存 AI 设置' }).click();
    await expect(prefs).toContainText('设置已保存');
    await page.screenshot({ path: info.outputPath('settings.png') });
    const other = await page.request.post('/api/notes', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf },
      data: {
        folderPath: '30-Knowledge',
        fileName: '异地副本.md',
        content: '副本写入独立设备。',
        requestId: crypto.randomUUID(),
      },
    });
    expect(other.status()).toBe(201);
    await page.goto('/');
    const home = page.locator('.notebook-home');
    await expect(home.getByLabel('问问知识库')).toBeVisible();
    await page.screenshot({ path: info.outputPath('home.png'), scale: 'css' });
    await home.getByLabel('问问知识库').press('@');
    const picker = page.locator('.ai-picker');
    await picker.getByRole('checkbox', { name: /相册备份与恢复计划/ }).check();
    await picker.getByRole('checkbox', { name: /异地副本/ }).check();
    await picker.getByRole('button', { name: '选定 2 篇' }).click();
    await home.getByLabel('问问知识库').fill('我的备份计划还有什么遗漏？');
    await home.getByRole('button', { name: '打开助手提问' }).click();
    await expect(page.locator('.ai-source')).toHaveCount(2);
    await expect(page.locator('.knowledge-ai')).toContainText('副本写入独立设备');
    await page.screenshot({ path: info.outputPath('sources.png'), scale: 'css' });
    expect(requests.length).toBe(1);
    await page.goto('/?note=' + note.id);
    await page.getByRole('button', { name: 'AI 知识助手', exact: true }).click();
    const panel = page.locator('.knowledge-ai');
    const preview = panel.getByRole('button', { name: '预览发送内容' });
    const send = panel.getByRole('button', { name: '确认发送' });
    await expect(panel.locator('.ai-preset').first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('welcome.png'), scale: 'css' });
    await panel.getByLabel('向 AI 提问').fill('什么时候备份？');
    await panel.getByRole('button', { name: '展开资料与选项' }).click();
    await panel.getByLabel('记忆').check();
    await preview.click();
    await expect(panel).toContainText('凌晨同步照片');
    await expect(panel).toContainText('用短句回答');
    expect(requests.length).toBe(1);
    await panel.locator('.ai-source input').last().uncheck();
    await send.click();
    await expect(panel.locator('.ai-turn .ai-answer')).toContainText('备份在凌晨开始');
    expect(requests.at(-1)).not.toContain('用短句回答');
    await expect(panel.locator('.ai-answer strong')).toHaveText('后续安排');
    await page.screenshot({ path: info.outputPath('assistant.png'), scale: 'css' });
    await panel.getByRole('button', { name: '换模型对照' }).click();
    await preview.click();
    await send.click();
    await expect(panel.locator('.ai-turn .ai-answer').last()).toContainText('第二个模型');
    expect(requests.at(-1)).not.toContain('备份在凌晨开始');
    await panel.locator('.ai-ref').last().click();
    if (info.project.name === 'mobile')
      await page.getByRole('button', { name: 'AI 知识助手', exact: true }).click();
    await panel.getByLabel('AI 用途').selectOption('tasks');
    await preview.click();
    await send.click();
    await expect(panel.getByLabel('任务名称 1')).toHaveValue('核对恢复结果');
    await panel.getByRole('button', { name: '确认创建 1 项待办' }).click();
    await expect(panel).toContainText('已添加到 To Doo');
    await panel.getByRole('button', { name: '存为笔记' }).last().click();
    await panel.getByRole('button', { name: '确认新建笔记' }).click();
    await expect(panel).toContainText('已新建笔记');
    await panel.getByRole('button', { name: '添加为博客草稿' }).click();
    await expect(panel).toContainText('已加入博客草稿');
    await panel.getByRole('button', { name: '会话历史' }).click();
    await expect(panel.locator('.ai-thread').first()).toContainText('3 轮');
    await panel.getByRole('button', { name: '打开', exact: true }).first().click();
    await expect(panel.locator('.ai-turn')).toHaveCount(3);
    expect(await panel.evaluate((p) => p.scrollWidth - p.clientWidth)).toBeLessThan(2);
    await panel.getByRole('button', { name: '新对话' }).click();
    await panel.getByRole('button', { name: '收起知识助手' }).click();
    const body = page.getByRole('textbox', { name: '文档正文', exact: true });
    const select = async () =>
      body.evaluate((dom: any) => {
        const editor = dom.editor;
        const start = editor.state.doc.firstChild.nodeSize + 1;
        editor.commands.setTextSelection({ from: start, to: start + 7 });
        editor.view.focus();
      });
    await select();
    await page.getByRole('button', { name: 'AI 知识助手', exact: true }).click();
    await panel.getByLabel('AI 用途').selectOption('polish');
    await preview.click();
    await expect(panel.locator('.ai-source').first()).toContainText('凌晨同步照片。');
    await send.click();
    await panel.getByRole('button', { name: '查看改动' }).click();
    await expect(panel.locator('ins').first()).toBeVisible();
    await panel.getByLabel('采纳第 1 处').uncheck();
    await expect(panel.getByRole('button', { name: '替换选区到草稿' })).toBeDisabled();
    await panel.getByLabel('采纳第 1 处').check();
    await panel.getByRole('button', { name: '替换选区到草稿' }).click();
    await expect(panel).toContainText('已替换到草稿');
    await expect(body).toContainText('夜间备份。');
    await expect(body).toContainText('周日核对恢复结果。');
    expect((await (await page.request.get('/api/notes/' + note.id)).json()).content).toBe(
      note.content,
    );
    await panel.getByRole('button', { name: '收起知识助手' }).click();
    await body.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(body).toContainText('凌晨同步照片。');
    await page.getByRole('button', { name: 'AI 知识助手', exact: true }).click();
    await panel.getByLabel('AI 用途').selectOption('organize');
    await preview.click();
    await send.click();
    await panel.getByText(/采纳建议 ·/).click();
    await panel.getByRole('button', { name: '应用到当前笔记草稿' }).click();
    await expect(page.locator('.save-state')).toContainText(/未保存|草稿在本机/);
    if (info.project.name === 'mobile' && !(await panel.isVisible()))
      await page.getByRole('button', { name: 'AI 知识助手', exact: true }).click();
    await panel.getByRole('button', { name: '插入草稿', exact: true }).first().click();
    await panel.getByLabel('插入位置').selectOption('0');
    await panel.getByLabel('插入内容').fill('补充的章节结论。');
    await panel.getByRole('button', { name: '确认插入草稿' }).click();
    await expect(body).toContainText('补充的章节结论。');
    expect((await (await page.request.get('/api/notes/' + note.id)).json()).content).toBe(
      note.content,
    );
  } finally {
    model.closeAllConnections();
    await new Promise<void>((resolve) => model.close(() => resolve()));
  }
});
