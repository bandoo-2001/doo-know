import { test, expect } from '../support/browser-test';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
test('专题对照、记忆和分项研究只使用核对范围，另行确认汇总与评价', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(80000);
  const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
  const headers = { origin: baseURL!, 'x-csrf-token': csrf };
  const calls: string[] = [];
  const provider = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    calls.push(body);
    res.setHeader('content-type', 'application/x-ndjson');
    res.end(
      JSON.stringify({
        message: { content: '**先分解，再对照。** 排队与计算是不同阶段。[1] [2]' },
        done: true,
        prompt_eval_count: 380,
        eval_count: 70,
      }) + '\n',
    );
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  try {
    const settings = await (await page.request.get('/api/ai/settings')).json();
    const enabled = await page.request.put('/api/ai/connections', {
      headers,
      data: {
        version: settings.version,
        provider: 'ollama',
        remoteAllowed: false,
        name: '研究样本',
        baseUrl: 'http://127.0.0.1:' + (provider.address() as { port: number }).port,
        models: [{ name: 'study', label: '本地学习', inputPrice: 2, outputPrice: 3 }],
        chatModel: 'study',
      },
    });
    expect(enabled.ok(), await enabled.text()).toBe(true);
    const prefix = randomUUID().slice(0, 5);
    const titles = ['排队与等待', '计算耗时'];
    for (const title of titles) {
      const added = await page.request.post('/api/notes', {
        headers,
        data: {
          folderPath: '00-Inbox',
          fileName: title + '-' + prefix + '.md',
          requestId: randomUUID(),
          content: '# ' + title + '\n\n时间分析 · ' + title,
        },
      });
      expect(added.ok()).toBe(true);
    }
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog', { name: '研究与专题' });
    await page.addInitScript(() => {
      const spoken: string[] = [];
      const engine = {
        speaking: false,
        getVoices: () => [{ lang: 'zh-CN', localService: true }],
        speak: (s: { text: string }) => spoken.push(s.text),
        cancel: () => {},
      };
      Object.defineProperty(window, 'speechSynthesis', { value: engine, configurable: true });
      Object.defineProperty(window, 'SpeechSynthesisUtterance', {
        value: class {
          constructor(public text: string) {}
        },
        configurable: true,
      });
    });
    await page.goto('/?view=apps&app=assistant');
    await button('研究与专题').click();
    await dialog.getByRole('button', { name: '学习专题' }).click();
    await dialog.getByLabel('搜索笔记或专题').fill(prefix);
    for (const title of titles)
      await dialog.getByRole('checkbox', { name: new RegExp(title) }).check();
    await button('跨专题总结').click();
    await expect(page.getByLabel('向 AI 提问')).toHaveValue(/跨专题/);
    await button('研究与专题').click();
    await dialog.getByRole('button', { name: '记忆', exact: true }).click();
    await button('新增记忆').click();
    await dialog.getByLabel('记忆名称').fill('教学偏好');
    await dialog.getByLabel('记忆内容').fill('解释之前先举一个例子。');
    await button('保存记忆').click();
    await dialog.getByRole('checkbox', { name: '教学偏好' }).check();
    await button('本轮使用 1 条').click();
    await button('研究与专题').click();
    await dialog.getByLabel('研究问题').fill('缩短总耗时，应该先优化哪个环节？');
    await dialog.getByLabel('子问题 1', { exact: true }).fill('等待时间由什么构成？');
    await dialog.getByLabel('子问题 2', { exact: true }).fill('单独优化计算会碰到哪些限制？');
    await button('移除子问题 3').click();
    await dialog.getByLabel(/本轮预估费用上限/).fill('0.5');
    await page.screenshot({ path: info.outputPath('study-plan.png'), scale: 'css' });
    await dialog.getByLabel(/本轮预估费用上限/).fill('0');
    await expect(button('使用研究计划')).toBeDisabled();
    await dialog.getByLabel(/本轮预估费用上限/).fill('0.5');
    await button('使用研究计划').click();
    await button('预览发送内容').click();
    await expect(page.locator('.ai-source')).toHaveCount(3);
    await expect(page.locator('.ai-research-plan')).toContainText('2 次调用');
    await page.screenshot({ path: info.outputPath('study-review.png'), scale: 'css' });
    expect(calls).toHaveLength(0);
    await button('确认研究 · 2 次').click();
    await expect(button('预览研究汇总')).toBeVisible();
    expect(calls).toHaveLength(2);
    for (const body of calls) {
      expect(body).toContain('解释之前先举一个例子。');
      expect(body).toContain('时间分析');
    }
    await button('预览研究汇总').click();
    await expect(page.locator('.ai-source').last()).toContainText('待核对的分项结果');
    expect(calls).toHaveLength(2);
    await button('确认发送').click();
    await expect(page.locator('.ai-turn .ai-review-details')).toHaveCount(2);
    expect(calls).toHaveLength(3);
    expect(calls[2]).not.toContain('解释之前先举一个例子。');
    const last = page.locator('.ai-turn').last();
    await last.getByRole('button', { name: '本机朗读' }).click();
    await last.getByLabel('朗读下一段').click();
    await expect(last.getByLabel('朗读段落')).toHaveValue('1');
    await last.getByRole('button', { name: '暂停朗读' }).click();
    await expect(last.getByRole('button', { name: '继续朗读' })).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    await last.getByRole('button', { name: '同步位置' }).click();
    await expect(last).toContainText('已同步到 第 2 段');
    await last.getByLabel('朗读上一段').click();
    await expect(last.getByLabel('朗读段落')).toHaveValue('0');
    page.once('dialog', (dialog) => dialog.accept());
    await last.getByRole('button', { name: '读取进度' }).click();
    await expect(last.getByLabel('朗读段落')).toHaveValue('1');
    await last.locator('.ai-review-details summary').click();
    await last.getByRole('button', { name: '有帮助' }).click();
    await expect(last.getByRole('button', { name: '有帮助' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await last.getByRole('button', { name: '标记待核对' }).click();
    await expect(last.getByRole('button', { name: '标记已核对' })).toBeVisible();
    await button('会话历史').click();
    await page.locator('.history-finder summary').click();
    await page.getByLabel('只看待核对').check();
    await expect(
      page.locator('.finder-hit').filter({ hasText: '缩短总耗时，应该先优化哪个环节？' }),
    ).toHaveCount(1);
    await page.goto('/?view=apps&app=assistant');
    await page.getByLabel('AI 用途').selectOption('weekly');
    await page.getByLabel('复盘周期').selectOption('custom');
    await page.getByLabel('复盘开始日期').fill('2026-01-10');
    await page.getByLabel('复盘截止日期').fill('2026-01-30');
    await expect(page.getByLabel('已结束专注时长')).not.toBeChecked();
    await page.getByLabel('已结束专注时长').check();
    await page.getByLabel('提问范围').selectOption('folder');
    await button('研究与专题').click();
    await dialog.getByLabel('研究问题').fill('只分析这个目录。');
    await button('使用研究计划').click();
    await expect(page.getByLabel('提问范围')).toHaveValue('folder');
    await page.goto('/?view=settings&section=ai');
    await page.getByText('用量与预算', { exact: true }).click();
    await expect(page.locator('.performance')).toContainText('有帮助 1');
    await expect(page.locator('.performance')).toContainText('平均');
    await page.getByText('定时任务', { exact: true }).first().click();
    await button('添加定时任务').click();
    const job = page.locator('.ai-prefs .job').last();
    await job.locator('select').first().selectOption('evening');
    await job.getByLabel('静默时段').check();
    await expect(job.getByLabel('资料无变化时跳过')).toBeChecked();
    await button('保存 AI 设置').click();
    await expect
      .poll(
        async () =>
          (await (await page.request.get('/api/ai/settings')).json()).preferences.schedules.at(-1)
            ?.briefing,
      )
      .toBe('evening');
    expect(calls).toHaveLength(3);
  } finally {
    provider.closeAllConnections();
    provider.close();
  }
});
test('CSV 选区只加入核对过的字段，不含其他行列', async ({ page }, info) => {
  await page.goto('/?view=apps&app=assistant');
  const picker = page.getByLabel('选择临时文件');
  await picker.setInputFiles({
    name: '分析.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('指标,耗时,私有内容\n磁盘,"50,000",不可外发\n计算,40,跳过'),
  });
  const dlg = page.getByRole('dialog', { name: '浏览临时附件' });
  await dlg.getByRole('button', { name: '选择单元格' }).click();
  const a = dlg.getByRole('button', { name: '单元格 A2', exact: true });
  const b = dlg.getByRole('button', { name: '单元格 B3', exact: true });
  await expect(a).toHaveText('磁盘');
  if (info.project.name === 'desktop') {
    await a.hover();
    await page.mouse.down();
    await b.hover();
    await page.mouse.up();
  } else {
    await b.tap();
    await a.tap();
  }
  await expect(dlg.getByLabel('单元格范围')).toHaveValue('A2:B3');
  await expect(dlg.getByRole('button', { name: '单元格 C2', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(dlg.getByRole('button', { name: '加入文字' })).toHaveCount(0);
  await dlg.getByRole('button', { name: '预览区域' }).click();
  const out = dlg.locator('.range-picker pre');
  await expect(out).toContainText('50,000');
  await expect(out).not.toContainText('不可外发');
  await page.screenshot({ path: info.outputPath('range.png'), scale: 'css' });
  await dlg.getByRole('button', { name: '加入选中区域' }).click();
  if (await dlg.isVisible()) await dlg.getByRole('button', { name: '关闭附件预览' }).click();
  await expect(page.getByText(/A2:B3/).first()).toBeVisible();
});
