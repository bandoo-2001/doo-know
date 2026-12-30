import { test, expect } from '../support/browser-test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
test('附件预览独立于模型，圈选、选择文字、PDF 翻页、费用和引用可核对', async ({
  page,
  baseURL,
  browser,
}, info) => {
  test.setTimeout(75000);
  const inputs: any[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    inputs.push(JSON.parse(body));
    res.setHeader('content-type', 'application/x-ndjson');
    res.end(
      JSON.stringify({
        message: { content: '已核对色块 [1] 和当前页面 [3]' },
        done: true,
        prompt_eval_count: 82,
        eval_count: 24,
      }) + '\n',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const button = (label: string) => page.getByRole('button', { name: label, exact: true });
    const authenticated = await page.request.get('/api/ai/settings');
    const previous = await authenticated.json();
    const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
    const post = await page.request.put('/api/ai/connections', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf },
      data: {
        version: previous.version,
        provider: 'ollama',
        name: '本机视觉',
        remoteAllowed: false,
        baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
        models: [
          {
            name: 'vision',
            label: '样本',
            capabilities: ['text', 'vision'],
            inputPrice: 1,
            outputPrice: 1,
          },
        ],
        chatModel: 'vision',
      },
    });
    expect(post.ok(), await post.text()).toBeTruthy();
    const printable = await browser.newPage();
    await printable.setContent(
      '<style>p{page-break-after:always}</style><p>FIRST-EXCLUDE</p>SECOND-INCLUDE',
    );
    const pdf = await printable.pdf();
    await printable.close();
    await page.goto('/?view=apps&app=assistant');
    await expect(page.getByLabel('向 AI 提问')).toBeVisible();
    const text = page.getByLabel('向 AI 提问');
    await text.fill('保留我的问题');
    await page.getByLabel('AI 用途').selectOption('review');
    await expect(text).toHaveValue('保留我的问题');
    await page.getByLabel('AI 用途').selectOption('ask');
    const data = await page.evaluate(() => {
      const el = document.createElement('canvas');
      el.width = 400;
      el.height = 240;
      const c = el.getContext('2d')!;
      c.fillStyle = 'teal';
      c.fillRect(0, 0, 400, 240);
      return el.toDataURL().split(',')[1];
    });
    const picker = page.getByLabel('选择临时文件');
    await picker.setInputFiles([
      { name: '图.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') },
      { name: '摘录.txt', mimeType: 'text/plain', buffer: Buffer.from('TEXT-EXCLUDE') },
      { name: '教材.pdf', mimeType: 'application/pdf', buffer: pdf },
    ]);
    const dlg = page.getByRole('dialog', { name: '浏览临时附件' });
    const canvas = dlg.locator('canvas');
    await expect(canvas).toBeVisible();
    await expect(button('框选')).toBeEnabled();
    await button('框选').click();
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width * 0.1, bounds.y + bounds.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.65, bounds.y + bounds.height * 0.72);
    await page.mouse.up();
    await expect(dlg.locator('.visual span')).toBeVisible();
    await page.screenshot({ path: info.outputPath('region.png') });
    await button('加入选区图').click();
    await button('浏览附件 · 3').click();
    await dlg.getByRole('button', { name: /摘录.txt/ }).click();
    await expect(dlg.getByLabel('提取的文字')).toHaveValue('TEXT-EXCLUDE');
    await button('加入文字').click();
    await button('浏览附件 · 3').click();
    await expect(dlg.getByRole('button', { name: /摘录.txt/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await dlg.getByRole('button', { name: /教材.pdf/ }).click();
    await expect(dlg.getByLabel('提取的文字')).toHaveValue(/FIRST-EXCLUDE/);
    await button('查找与缩略图').click();
    await expect(dlg.getByLabel('缩略图第 2 页').locator('img')).toBeVisible();
    await dlg.getByLabel('查找 PDF 文字层').fill('second');
    await button('全文查找').click();
    await expect(dlg.locator('.hits button')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('pdf-find.png'), scale: 'css' });
    await dlg.locator('.hits button').click();
    await expect(dlg.getByLabel('提取的文字')).toHaveValue(/SECOND-INCLUDE/);
    await dlg.getByLabel('缩略图第 1 页').click();
    await expect(dlg.getByLabel('提取的文字')).toHaveValue(/FIRST-EXCLUDE/);
    await button('查找与缩略图').click();
    await button('下一页').click();
    await expect(dlg.getByLabel('提取的文字')).toHaveValue(/SECOND-INCLUDE/);
    await page.screenshot({ path: info.outputPath('document.png') });
    await button('加入文字').click();
    await expect(page.getByLabel('提问范围')).toHaveValue('none');
    await button('预览发送内容').click();
    await expect(page.locator('.ai-source')).toHaveCount(3);
    await expect(page.locator('.ai-preview-photo')).toBeVisible();
    const price = page.locator('.ai-compose .ai-meta');
    const original = await price.innerText();
    await page.locator('.ai-source input').nth(1).uncheck();
    await expect(price).not.toHaveText(original);
    expect(inputs).toHaveLength(0);
    await button('确认发送').click();
    await expect(page.locator('.ai-turn .ai-answer').last()).toContainText('已核对色块');
    expect(inputs).toHaveLength(1);
    expect(JSON.stringify(inputs)).not.toMatch(/TEXT-EXCLUDE|FIRST-EXCLUDE/);
    expect(JSON.stringify(inputs)).toContain('SECOND-INCLUDE');
    const png = Buffer.from(inputs[0].messages[1].images[0], 'base64');
    expect(png.readUInt32BE(16)).toBeLessThan(400);
    expect(png.readUInt32BE(20)).toBeLessThan(240);
    await page.locator('.ai-ref').first().click();
    await expect(page.getByAltText('引用图片')).toBeVisible();
    await button('回到附件原件').click();
    await expect(dlg.getByRole('button', { name: /图.png/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await button('关闭附件预览').click();
    await page.screenshot({ path: info.outputPath('answer.png') });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBeTruthy();
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
test('只分享网址时不假定已读取原文，补充选段后才允许提问', async ({ page }) => {
  const payload = new URLSearchParams({
    title: '没有正文的分享',
    url: 'https://example.org/a_b?part=1&lang=zh',
  });
  await page.goto('/#clip?' + payload);
  const dialog = page.getByRole('dialog', { name: '保存网页' });
  await expect(dialog).toContainText('仅收到链接，尚未读取正文');
  const ask = dialog.getByRole('button', { name: '问助手' });
  await expect(ask).toBeDisabled();
  await dialog.getByRole('button', { name: '编辑 Markdown' }).click();
  await dialog.getByLabel('Markdown 正文').fill('这是补充过的摘录');
  await expect(ask).toBeEnabled();
});

test('剪藏只将正文带入知识助手，不自动发送或保存到知识库', async ({ page }) => {
  const payload = new URLSearchParams({
    title: '讨论',
    text: '用于核实的摘录',
    url: 'https://example.org/t?private=1',
  });
  const writes: string[] = [];
  page.on('request', (req) => {
    if (/ai\/(preview|answer)|web-capture\/save/.test(req.url())) writes.push(req.url());
  });
  await page.goto('/#clip?' + payload);
  await page.getByRole('button', { name: '问助手', exact: true }).click();
  await expect(page.locator('.ai-material-tags')).toContainText('讨论');
  await expect(page.locator('.ai-material-tags')).not.toContainText('private=');
  expect(writes).toEqual([]);
});
test('安装版接收文件后只在当前页浏览，刷新后不自动恢复', async ({ page }) => {
  test.skip(process.env.DOOKNOW_E2E_PRODUCTION !== '1', '需要生产构建的系统分享入口');
  await page.goto('/');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.evaluate(() => {
    const form = document.createElement('form');
    form.method = 'POST';
    form.enctype = 'multipart/form-data';
    form.action = '/receive-share';
    const input = document.createElement('input');
    input.type = 'file';
    input.name = 'materials';
    const out = new DataTransfer();
    out.items.add(new File(['文件片段'], '材料.txt', { type: 'text/plain' }));
    input.files = out.files;
    form.append(input);
    document.body.append(form);
    form.submit();
  });
  await expect(page.getByLabel('提取的文字')).toHaveValue('文件片段', { timeout: 13000 });
  expect(new URL(page.url()).hash).toBe('');
  await page.reload();
  await expect(page.getByLabel('选择临时文件')).toBeAttached();
  await expect(page.getByLabel('提取的文字')).toHaveCount(0);
});
test('资料问答跟随工作区主题，支持专注阅读、出处、表格和公式', async ({ page }, info) => {
  const phone = info.project.name === 'mobile';
  if (!phone) await page.setViewportSize({ width: 1680, height: 972 });
  const assistant = page.locator('.knowledge-ai');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const source = [
    '# 操作系统 · 性能分析',
    '',
    '请求从到达系统到最终处理完毕，可能经过排队、计算和等待磁盘三个阶段。',
    '',
    '## 一、先看时间去了哪里',
    '',
    '| 阶段 | 耗时 |',
    '| --- | ---: |',
    '| 排队等待 | 12 ms |',
    '| 执行计算 | 36 ms |',
    '| 等待磁盘 | 42 ms |',
    '| **合计** | **90 ms** |',
    '',
    '## 二、思考',
    '',
    '只把处理器速度提升至三倍，其他条件不变。总耗时能缩短到三分之一吗？如果 CPU 继续加速，系统还会遇到什么限制？',
    '',
    '> 提示　先找出能够被加速的环节，再算出其余阶段需要的时间。',
  ].join('\n');
  const answer = [
    '## 先拆开这 90 毫秒',
    '处理器只负责其中的 **36 毫秒**。另外 54 毫秒花在排队和等待读盘上，CPU 再快也省不掉这部分。[1]',
    '',
    '### 加速三倍后会怎样？',
    '',
    '| CPU 加速倍数 | 计算耗时 | 总耗时 | 整体加速比 |',
    '|---|---:|---:|---:|',
    '| 1 倍 | 36 ms | 90 ms | 1.00 |',
    '| 2 倍 | 18 ms | 72 ms | 1.25 |',
    '| **3 倍** | **12 ms** | **66 ms** | **1.36** |',
    '| 6 倍 | 6 ms | 60 ms | 1.50 |',
    '| 趋近无穷 | 0 ms | 54 ms | 1.67 |',
    '',
    '### 为什么有上限？',
    '把计算耗时压缩到接近零，仍然要花 54 毫秒。用原来的总耗时除以这段时间，就得到理论上限。',
    '',
    '$$',
    'S_{\\max}=\\frac{90}{12+42}=\\frac{5}{3}\\approx 1.67',
    '$$',
    '',
    '想再快一些，就要考虑缩短磁盘等待或排队时间。',
  ].join('\n');
  await page.route('**/api/ai/settings', (r) =>
    r.fulfill({
      json: {
        version: 1,
        connections: [
          {
            id: 'model',
            provider: 'ollama',
            local: true,
            remoteAllowed: false,
            name: '本机',
            models: [{ name: 'class', label: '学习助手' }],
          },
        ],
        preferences: {
          roles: { chat: 'model/class' },
          privateFolders: [],
          memory: '',
          schedules: [],
        },
        runs: [],
      },
    }),
  );
  await page.route('**/api/ai/preview', (r) => {
    const body = r.request().postDataJSON();
    return r.fulfill({
      json: {
        id: crypto.randomUUID(),
        model: '本机 · 学习助手',
        destination: '本机',
        question: body.question,
        job: 'ask',
        local: true,
        sources: [{ ...body.materials[0], index: 1, kind: 'material', hash: 's' }],
        warning: '',
      },
    });
  });
  await page.route('**/api/ai/answer', (r) =>
    r.fulfill({
      contentType: 'application/x-ndjson',
      body:
        JSON.stringify({
          conversation: crypto.randomUUID(),
          done: {
            id: crypto.randomUUID(),
            job: 'ask',
            created: new Date().toISOString(),
            model: '本机 · 学习助手',
            question: 'CPU 加速三倍，整体速度能提高多少？',
            answer,
            citations: [1],
            sources: [{ hash: 's', index: 1, kind: 'material', title: '性能分析.md' }],
            warning: '',
            tasks: [],
            input: 250,
            output: 340,
            cost: 0,
            estimated: true,
          },
        }) + '\n',
    }),
  );
  const theme = phone ? 'dark' : 'light';
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  await page.addInitScript(
    ({ key, theme }) => {
      localStorage.setItem(key, JSON.stringify({ theme }));
      localStorage.setItem('dooknow.ai.dark-reader', theme === 'light' ? '1' : '0');
    },
    { key: 'dooknow.preferences.v1:' + encodeURIComponent(user.id), theme },
  );
  await page.goto('/?view=apps&app=assistant');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page
    .getByLabel('选择临时文件')
    .setInputFiles({ name: '性能分析.md', mimeType: 'text/markdown', buffer: Buffer.from(source) });
  await expect(assistant.locator('.ai-reader')).toBeVisible();
  const colors = await page.evaluate(() => {
    const bg = (selector: string) =>
      getComputedStyle(document.querySelector(selector)!).backgroundColor;
    return [bg('.workspace-header'), bg('.ai-reader'), bg('.ai-reading-line')];
  });
  expect(colors[0]).toBe(theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(27, 30, 41)');
  expect(new Set(colors).size).toBe(1);
  const contrast = await button('加入文字').evaluate((el) => {
    const style = getComputedStyle(el);
    const ctx = document.createElement('canvas').getContext('2d')!;
    function luminance(color: string) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      if (pixel[3] < 255) throw Error('主按钮底色必须可见');
      const [r, g, b] = Array.from(pixel)
        .map((c) => c / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const fg = luminance(style.color),
      bg = luminance(style.backgroundColor);
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await button('加入文字').click();
  if (!phone)
    await expect(page.getByRole('separator', { name: '调整资料与讲解宽度' })).toBeVisible();
  await page.getByLabel('向 AI 提问').fill('CPU 加速三倍，整体速度能提高多少？');
  await button('预览发送内容').click();
  await button('确认发送').click();
  await expect(assistant.locator('.ai-markdown math')).toHaveCount(1);
  await expect(assistant.locator('.ai-scroll table')).toHaveCount(1);
  await expect(assistant.locator('.ai-question')).toContainText('CPU 加速三倍');
  await expect(assistant.locator('.ai-ref-list')).toContainText('性能分析.md');
  await expect(assistant.locator('.ai-submit')).toHaveText('预览');
  const bar = assistant.locator('.ai-compose form');
  await expect(bar).toHaveClass(/ai-compact/);
  const bounds = await bar.evaluate((el) => {
    const positions = Array.from(
      el.querySelectorAll<HTMLElement>('.ai-more,.ai-purpose,.ai-range,.ai-model,.ai-submit'),
      (v) => {
        const rect = v.getBoundingClientRect();
        return rect.top + rect.height / 2;
      },
    );
    return {
      controls: positions.length,
      delta: Math.max(...positions) - Math.min(...positions),
      height: el.getBoundingClientRect().height,
      overflow: el.scrollWidth - el.clientWidth,
    };
  });
  expect(bounds.controls).toBe(5);
  expect(bounds.delta).toBeLessThan(3);
  expect(bounds.height).toBeLessThan(120);
  expect(bounds.overflow).toBeLessThan(2);
  if (!phone) {
    const first = page.getByRole('dialog', { name: '浏览临时附件' }).locator('.file-heading b');
    await expect(first).toHaveText('性能分析.md');
    expect(
      await first.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + 3, r.y + r.height / 2));
      }),
    ).toBe(true);
    const area = assistant.locator('.ai-scroll');
    expect(await area.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThan(2);
  }
  await assistant.locator('.ai-scroll').evaluate((el) => (el.scrollTop = 0));
  if (!phone)
    await expect(page.getByRole('article', { name: '排版阅读' })).toContainText('排队等待');
  await page.screenshot({ path: info.outputPath('learning.png'), scale: 'css' });
  if (!phone) {
    await expect(page.locator('.workspace-header')).toBeVisible();
    await button('专注阅读').click();
    await expect(page.locator('.workspace-header')).toBeHidden();
    await button('退出专注阅读').click();
    await expect(page.locator('.workspace-header')).toBeVisible();
  } else {
    await button('查看原文').click();
    await expect(page.getByRole('article', { name: '排版阅读' })).toBeVisible();
    await button('关闭附件预览').click();
  }
  await assistant.locator('.ai-scroll').getByRole('button', { name: '放大', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '表格详情' })).toContainText('66 ms');
  await button('关闭表格').click();
  await expect(button('展开资料与选项')).toBeVisible();
  expect(
    await assistant.locator('.ai-compose').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
  ).toBeTruthy();
  await button('展开资料与选项').click();
  await page.getByLabel('学习方式').selectOption({ label: '给我提示' });
  await expect(page.getByLabel('向 AI 提问')).toHaveValue(/先给我一个解题提示/);
});
test('助手只排勾选的执行期，复用现有日历冲突与批次撤销，不触发模型', async ({ page, baseURL }) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const command = async (action: string, payload: object) => {
    const reply = await page.request.post('/api/to-doo/commands', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf.token },
      data: { action, payload, requestId: crypto.randomUUID() },
    });
    expect(reply.ok(), await reply.text()).toBe(true);
    return (await reply.json()).ids[0];
  };
  const title = '学习算法-' + crypto.randomUUID().slice(0, 6);
  const taskId = await command('create_task', { title, estimateMinutes: 30 });
  const untouchedId = await command('create_task', {
    title: '不应排入-' + title,
    estimateMinutes: 15,
  });
  const state = async (id: string) =>
    (await page.request.get('/api/to-doo/state?taskIds=' + id)).json();
  const initial = await state(taskId);
  const day = new Date(Date.parse(initial.now) + 7 * 86400000).toISOString().slice(0, 10);
  const timeZone = initial.settings.timeZone;
  await command('save_entity', {
    kind: 'calendarEvent',
    entity: {
      uid: crypto.randomUUID(),
      title: '约会',
      start: { date: day, time: '09:00', timeZone },
      end: { date: day, time: '09:30', timeZone },
    },
  });
  let asked = 0;
  page.on('request', (r) => {
    if (r.url().includes('/api/ai/answer')) asked++;
  });
  await page.goto('/?view=apps&app=assistant');
  await expect(page.getByLabel('选择临时文件')).toBeAttached();
  if (await page.getByLabel('AI 用途').count())
    await page.getByLabel('AI 用途').selectOption('plan');
  await page.getByRole('button', { name: /选择已有任务排期/ }).click();
  const dlg = page.getByRole('dialog', { name: '安排已有任务' });
  await dlg.getByLabel('计划日期').fill(day);
  await dlg.getByLabel('筛选待排任务').fill(title);
  await dlg.getByRole('checkbox', { name: new RegExp('^' + title) }).check();
  await dlg.getByRole('button', { name: '预览排期' }).click();
  await expect(dlg).toContainText('09:30–10:00');
  expect((await state(taskId)).timeBlocks).toHaveLength(0);
  page.on('dialog', (d) => d.accept());
  await dlg.getByRole('button', { name: '确认写入时间块' }).click();
  await expect(dlg).toContainText('已核对排期批次');
  expect((await state(taskId)).timeBlocks).toHaveLength(1);
  expect((await state(untouchedId)).timeBlocks).toHaveLength(0);
  await dlg.getByRole('button', { name: '撤销本次排期' }).click();
  await expect(dlg).toContainText('已撤销 1 项');
  expect((await state(taskId)).timeBlocks.filter((v: any) => !v.deletedAt)).toHaveLength(0);
  expect(asked).toBe(0);
});
test('没有模型可以阅读、主动保存文字，重名文件不覆盖', async ({ page }) => {
  await page.route('**/api/ai/settings', (r) =>
    r.fulfill({
      json: {
        version: 0,
        connections: [],
        preferences: { roles: {}, privateFolders: [], memory: '', schedules: [] },
        runs: [],
      },
    }),
  );
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/(notes$|library-files|ai\/)/.test(r.url()))
      writes.push(r.url());
  });
  await page.goto('/?view=apps&app=assistant');
  const name = '独立预览-' + crypto.randomUUID().slice(0, 6) + '.md';
  await page.getByLabel('选择临时文件').setInputFiles({
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 临时阅读\n\n讲解前先浏览'),
  });
  const dialog = page.getByRole('dialog', { name: '浏览临时附件' });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  await expect(dialog.getByRole('heading', { name: '临时阅读' })).toBeVisible();
  await button('存入知识库').click();
  await button('取消').click();
  expect(writes).toHaveLength(0);
  await button('存入知识库').click();
  await button('确认存入知识库').click();
  await expect(dialog).toContainText('已保存到');
  await button('存入知识库').click();
  await button('确认存入知识库').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(writes.filter((url) => url.endsWith('/api/notes'))).toHaveLength(2);
  expect(writes.some((url) => url.includes('/api/ai/'))).toBeFalsy();
});
test('会话置顶、改名、专题关系与分支跨刷新保留，原会话独立', async ({ page, baseURL }) => {
  const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
  const headers = { origin: baseURL!, 'x-csrf-token': csrf };
  const topic = '专题笔记-' + crypto.randomUUID().slice(0, 6);
  const item = await page.request.post('/api/notes', {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      fileName: topic + '.md',
      folderPath: '00-Inbox',
      content: '在这里继续学习',
    },
  });
  expect(item.ok()).toBeTruthy();
  const noteId = (await item.json()).id;
  const settings = await (await page.request.get('/api/ai/settings')).json();
  const server = createServer((_req, res) =>
    res.end(JSON.stringify({ message: { content: '「在这里继续学习」[1]' }, done: true }) + '\n'),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const connected = await page.request.put('/api/ai/connections', {
      headers,
      data: {
        version: settings.version,
        provider: 'ollama',
        remoteAllowed: false,
        name: '测试问答',
        baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port,
        models: [{ name: 'topic', label: '主题', inputPrice: 0, outputPrice: 0 }],
        chatModel: 'topic',
      },
    });
    const key = (await connected.json()).preferences.roles.chat;
    const pre = await page.request.post('/api/ai/preview', {
      headers,
      data: {
        job: 'ask',
        question: topic,
        scope: 'note',
        noteId,
        model: key,
        includeTasks: false,
        includeMemory: false,
        includeHistory: false,
        temporary: false,
      },
    });
    const response = await page.request.post('/api/ai/answer', {
      headers,
      data: { id: (await pre.json()).id, selected: [1] },
    });
    const id = JSON.parse((await response.text()).trim().split('\n').at(-1)!).conversation;
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.goto('/?view=apps&app=assistant#assistant-thread=' + id);
    await button('核对引文 [1]').click();
    await expect(page.getByLabel('笔记引用上下文')).toContainText('在这里继续学习');
    await button('会话设置').click();
    await page.getByLabel('会话名称').fill(topic + '-已修改');
    await page.getByLabel('置顶会话').check();
    await page.getByLabel('专题笔记', { exact: true }).selectOption(noteId);
    await button('保存会话设置').click();
    await expect(button('带入专题笔记')).toBeVisible();
    await page.reload();
    await button('会话历史').click();
    const row = page.locator('.ai-thread').first();
    await expect(row).toContainText('置顶 · ' + topic + '-已修改');
    await row.getByRole('button', { name: '打开', exact: true }).click();
    await button('从这里分支').click();
    await expect(page.locator('.ai-reading-line')).toContainText('分支 · ' + topic);
    await button('带入专题笔记').click();
    await expect(page.getByLabel('提问范围')).toHaveValue('picked');
    expect(
      (await (await page.request.get('/api/ai/conversations/' + id)).json()).thread.count,
    ).toBe(1);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
