import { openStudio, switchStudio, expectStudio } from '../support/studio-navigation';
import { pdf } from '../support/pdf-sample';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
test('removed app bookmarks fall back to notes and the file audit remains accessible', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const { scope } = await (await page.request.get('/api/studio/catalog')).json();
  await page.addInitScript((scope) => {
    localStorage.setItem(
      'dooknow.object-pins.v1:' + scope,
      JSON.stringify(['db:old', 'table:old', 'view:old', 'tool:old', 'tool-view:old:old']),
    );
  }, scope);
  const retired: string[] = [];
  page.on('request', (request) => {
    if (/^\/api\/studio\/(apps|tools|tables|dependencies|query)\b/.test(new URL(request.url()).pathname))
      retired.push(request.url());
  });
  for (const query of ['app=database&database=old&table=old', 'app=light-apps&run=old']) {
    await page.goto('/?view=apps&' + query);
    const catalog = page.locator('.notebook-home');
    await expect(catalog).toBeVisible();
    await expect(catalog.getByText(/Mini 数据库|轻应用|个人工具/)).toHaveCount(0);
  }
  await page.goto('/?view=apps');
  await page.getByRole('button', { name: '固定项目', exact: true }).click();
  await expect(page.getByRole('button', { name: /清除 .* 个不可用的入口/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.navigation-tools')).toBeHidden();
  const area = await switchStudio(page, '公开范围');
  await expect(page).toHaveURL((url) => !url.searchParams.has('run'));
  await expect(area.getByRole('button', { name: '刷新公开范围' })).toBeVisible();
  await expect(area.getByText('公开表单')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+k');
  await page.getByLabel('统一搜索', { exact: true }).fill('文件检查');
  await page.locator('#quick-results [role=option]').filter({hasText:'打开文件检查'}).click();
  await expect(page.getByRole('tab', {name:'文件检查'})).toHaveAttribute('aria-selected','true');
  await page.getByRole('button', { name: '检查引用、索引与附件' }).click();
  await expect(page.locator('.review-files')).toContainText('已检查');
  expect(retired).toEqual([]);
  expect(errors).toEqual([]);
});
test('studio opens projects and handles encrypted offline copies', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const area = await openStudio(page, '项目空间');
  await expect(area.getByText(/已同步/)).toBeVisible();
  await expect(area.getByText(/To Doo 暂不可用/)).toHaveCount(0);
  const tab = async (name: string) => area.getByRole('button', { name, exact: true }).click();
  await tab('新建项目');
  const naming = area.getByRole('dialog', {name:'新建项目'});
  await naming.getByLabel('项目名称').fill('工作台测试项目-' + crypto.randomUUID().slice(0,8));
  await naming.getByRole('button',{name:'创建项目'}).click();
  await expect(area.getByText(/已同步/)).toBeVisible();
  await tab('写进展');
  await expect(area.getByText('工作日志', { exact: true })).toBeVisible();
  await switchStudio(page, '排期与统计');
  await expect(area.getByText('两周甘特图与工作量')).toBeVisible();
  await switchStudio(page, '跨目录笔记');
  await expect(area.getByText(/选择目录 ·/)).toBeVisible();
  await switchStudio(page, '阅读中心');
  await expect(area.locator('.reading-view')).toBeVisible();
  const addSource = area.getByRole('button', { name: '添加资料', exact: true });
  if (await addSource.isVisible()) await addSource.click();
  await area.getByPlaceholder('https://').fill('https://example.org/' + crypto.randomUUID());
  await tab('稍后阅读');
  await expect(area.getByText(/已同步/)).toBeVisible();
  await switchStudio(page, '离线笔记');
  await area.getByPlaceholder(/独立离线口令/).fill('only-for-browser-test');
  await tab('创建离线笔记区');
  const source = area.getByLabel('选取离线笔记');
  await expect(source).toBeVisible();
  const csrf = (await (await page.request.get('/api/security/csrf')).json()).token;
  const folderPath = '00-Inbox';
  const result = await page.request.post('/api/notes', {
    headers: { origin: new URL(page.url()).origin, 'x-csrf-token': csrf },
    data: { folderPath, fileName: '离线-' + crypto.randomUUID() + '.md', content: '离线测试内容' },
  });
  expect(result.status()).toBe(201);
  const target = await result.json();
  await page.reload();
  await expectStudio(page, '离线笔记');
  await area.getByPlaceholder(/独立离线口令/).fill('only-for-browser-test');
  await tab('创建离线笔记区');
  await source.selectOption({ value: target.id });
  await tab('下载所选笔记');
  await expect(area.getByText('已加密保存到本机')).toBeVisible();
  await tab('锁定');
  await expect(area.getByRole('button', { name: '解锁离线笔记' })).toBeVisible();
  await switchStudio(page, '关系地图');
  await expect(area.getByText(/关系时间轴/)).toBeVisible();
  await switchStudio(page, '文档站');
  await expect(area.getByText('新建文档站')).toBeVisible();
  expect(errors).toEqual([]);
});

test('incoming clips require explicit confirmation and hide the URL fragment', async ({ page }) => {
  let saves = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/api/web-capture/save')) saves++;
  });
  const payload = new URLSearchParams({
    title: '分享剪藏样例',
    url: 'https://example.org/docs',
    text: '网页摘录内容',
  });
  await page.goto('/#clip?' + payload);
  const review = page.getByRole('dialog', { name: '保存网页' });
  await expect(review.getByText('网页摘录内容')).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(saves).toBe(0);
  await review.getByRole('button', { name: '保存到收集箱' }).click();
  await expect(review).toBeHidden();
  expect(saves).toBe(1);
});
test('autosave is scoped to the owner and conflicts can be merged without losing the remote paragraph', async ({
  page,
  baseURL,
}) => {
  const owner = await (await page.request.get('/api/auth/get-session')).json();
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  await page.addInitScript(
    (key) =>
      localStorage.setItem(
        key,
        JSON.stringify({ editorKind: 'source', mode: 'edit', autoSaveSeconds: 5 }),
      ),
    'dooknow.preferences.v1:' + encodeURIComponent(owner.user.id),
  );
  const post = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: crypto.randomUUID() + '.md',
      content: '起始段落\n\n保持不变\n\n结尾',
    },
  });
  const note = await post.json(),
    url = '/api/notes/' + note.id;
  await page.goto('/?note=' + note.id);
  const editor = page.locator('.cm-content[contenteditable=true]').first();
  await expect(editor).toContainText('起始段落');
  await editor.fill('第一次保存\n\n保持不变\n\n结尾');
  const get = async () => (await page.request.get(url)).json();
  await expect.poll(async () => (await get()).content, { timeout: 12000 }).toContain('第一次保存');
  await expect(page.locator('.save-state')).toContainText('已保存');
  const current = await get();
  const remote = await page.request.put(url, {
    headers,
    data: {
      expectedModifiedAt: current.modifiedAt,
      requestId: crypto.randomUUID(),
      content: current.content.replace('结尾', '新结尾'),
    },
  });
  expect(remote.ok()).toBe(true);
  await editor.fill('再次修改\n\n保持不变\n\n结尾');
  await page.keyboard.press('Control+s');
  await page.getByRole('button', { name: '逐段比较与合并' }).click();
  const changes = page.locator('.merge-note .pair');
  await expect(changes).toHaveCount(2);
  await changes.first().getByRole('radio').first().check();
  await changes.last().getByRole('radio').last().check();
  await page.getByRole('button', { name: '采用合并内容并保存' }).click();
  await expect.poll(async () => (await get()).content).toMatch(/再次修改[\s\S]*新结尾/);
});
test('open note tabs restore pinned identities and jump through the original navigation guard', async ({
  page,
  baseURL,
}) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  const create = async (label: string) =>
    (
      await page.request.post('/api/notes', {
        headers,
        data: {
          folderPath: '00-Inbox',
          fileName: label + '-' + crypto.randomUUID() + '.md',
          content: label,
        },
      })
    ).json();
  const a = await create('第一篇'),
    b = await create('第二篇');
  await page.goto('/?note=' + a.id);
  await expect(page.locator('.note-header h1')).toContainText('第一篇');
  await page.goto('/?note=' + b.id);
  const nav = page.getByRole('navigation', { name: '笔记标签页' });
  await nav.getByRole('button', { name: '固定标签', exact: true }).first().click();
  await page.reload();
  await expect(nav.getByRole('button', { name: '取消固定标签' })).toBeVisible();
  await nav.getByRole('button', { name: /第一篇/ }).click();
  await expect(page.locator('.note-header h1')).toContainText('第一篇');
});

test('Markdown and PDF reading annotations persist with their original locations', async ({
  page,
  baseURL,
}) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  const note = await (
    await page.request.post('/api/notes', {
      headers,
      data: {
        folderPath: '00-Inbox',
        fileName: '阅读-' + crypto.randomUUID() + '.md',
        content: '# 阅读笔记\n\n要记录的一段原文',
      },
    })
  ).json();
  await page.goto('/?note=' + note.id);
  await page.getByRole('button', { name: '阅读', exact: true }).click();
  const quote = page.locator('.preview-panel .markdown p').first();
  await expect(quote).toContainText('要记录的一段原文');
  await quote.evaluate((node) => {
    const selection = getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  page.once('dialog', (d) => d.accept('我的批注'));
  await page.getByRole('button', { name: '高亮与批注' }).click();
  await expect(page.getByText('已保存摘录', { exact: true })).toBeVisible();
  const result = await (await page.request.get('/api/studio/reading?source=' + note.id)).json();
  expect(result.quotes[0]).toMatchObject({
    text: '要记录的一段原文',
    comment: '我的批注',
    line: 3,
  });
  const buffer = pdf('Portable PDF source');
  const response = await page.request.post('/api/office/documents?folder=00-Inbox', {
    headers,
    multipart: {
      file: { name: crypto.randomUUID() + '.pdf', mimeType: 'application/pdf', buffer },
    },
  });
  expect(response.status()).toBe(201);
  const file = await response.json();
  await page.goto('/?file=' + file.id);
  await page.getByRole('button', { name: '文字与批注' }).click();
  const text = page.locator('.pdf-panel article');
  await expect(text).toContainText('Portable PDF source');
  await text.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  page.once('dialog', (d) => d.accept('页码来源'));
  await page.getByRole('button', { name: '高亮与批注' }).click();
  await expect(page.getByText('已保存摘录', { exact: true })).toBeVisible();
  const reading = await (await page.request.get('/api/studio/reading?source=' + file.id)).json();
  expect(reading.quotes[0]).toMatchObject({ comment: '页码来源', line: 1 });
});
test('imported EPUB contains only text and chapter bookmarks survive a second open', async ({
  page,
}) => {
  const { zipSync, strToU8 } = await import('fflate');
  const book = zipSync({
    'META-INF/container.xml': strToU8(
      '<container><rootfile full-path="OEBPS/book.opf"/></container>',
    ),
    'OEBPS/book.opf': strToU8(
      '<package><manifest><item id="first" href="1.xhtml"/><item id="second" href="2.xhtml"/></manifest><spine><itemref idref="first"/><itemref idref="second"/></spine></package>',
    ),
    'OEBPS/1.xhtml': strToU8(
      '<html><body><h1>第一节</h1><p>可阅读</p><script>throw Error()</script></body></html>',
    ),
    'OEBPS/2.xhtml': strToU8('<html><body><h1>第二节</h1><p>收藏章节</p></body></html>'),
  });
  const studio = await openStudio(page, '电子书与音视频');
  const input = studio.getByLabel('电子书', { exact: true });
  const file = { name: 'book.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(book) };
  await input.setInputFiles(file);
  await expect(studio.locator('.epub-body')).toContainText('可阅读');
  await expect(studio.locator('.epub-body script')).toHaveCount(0);
  await studio.getByLabel('章节', { exact: true }).selectOption({ index: 1 });
  await studio.getByRole('button', { name: '保存书签' }).click();
  await expect(studio.locator('.epub-body')).toContainText('收藏章节');
  await input.setInputFiles(file);
  await expect(studio.locator('.epub-body')).toContainText('收藏章节');
});

test('a document site publishes an approved snapshot and can be stopped without changing its source', async ({
  page,
  baseURL,
  browser,
}) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  const post = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: crypto.randomUUID() + '.md',
      content: '# 站点样例\n\n仅批准这段文字',
      requestId: crypto.randomUUID(),
    },
  });
  expect(post.status()).toBe(201);
  const n = await post.json();
  const studio = await openStudio(page, '文档站');
  await studio.getByRole('button', { name: '新建文档站' }).click();
  await studio.getByLabel('站点标题').fill('隔离文档站');
  await studio.getByLabel('选择文章').selectOption({ value: n.id });
  await studio.getByRole('button', { name: '添加文章副本' }).click();
  await studio.locator('summary').filter({ hasText: '草稿' }).first().click();
  await studio.getByRole('button', { name: '保存后立即生效' }).click();
  await studio.getByLabel('公开站点', { exact: true }).check();
  page.once('dialog', (d) => d.accept());
  await studio.getByRole('button', { name: '保存站点与发布安排' }).click();
  const visit = studio.getByRole('link', { name: '访问公开站点' });
  await expect(visit).toBeVisible();
  const url = new URL((await visit.getAttribute('href'))!, baseURL).href;
  const guest = await browser.newContext();
  try {
    const reader = await guest.newPage();
    await reader.goto(url);
    await reader.locator('article a').first().click();
    const article = reader.url();
    await expect(reader.locator('article')).toContainText('仅批准这段文字');
    const update = await page.request.put('/api/notes/' + n.id, {
      headers,
      data: {
        expectedModifiedAt: n.modifiedAt,
        requestId: crypto.randomUUID(),
        content: '后续私有编辑',
      },
    });
    expect(update.ok()).toBe(true);
    await reader.reload();
    await expect(reader.locator('article')).not.toContainText('后续私有编辑');
    page.once('dialog', (d) => d.accept());
    await studio.getByRole('button', { name: '立即关闭已发布站点' }).click();
    await expect(visit).toHaveCount(0);
    expect((await guest.request.get(article)).status()).toBe(404);
    expect((await (await page.request.get('/api/notes/' + n.id)).json()).content).toBe(
      '后续私有编辑',
    );
  } finally {
    await guest.close();
  }
});

test('quick actions create a dated calendar block in the configured time zone and return to its week', async ({
  page,
}) => {
  const settings = await (await page.request.get('/api/to-doo/settings')).json();
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page.keyboard.press('Control+Shift+k');
  await page.getByLabel('统一搜索', { exact: true }).fill('新建日程');
  await page.getByRole('option', { name: '新建日程 操作', exact: true }).click();
  const modal = page.getByRole('dialog', { name: '新建日程' });
  await expect(
    modal.getByText('按 ' + settings.timeZone + ' 时区添加到 To Doo 日历'),
  ).toBeVisible();
  await modal.getByLabel('日程标题').fill('周末方案审阅');
  await modal.getByLabel('日期', { exact: true }).fill('2032-05-08');
  await modal.getByLabel('开始时间').fill('14:15');
  await modal.getByLabel('时长（分钟）').fill('0');
  const create = modal.getByRole('button', { name: '创建日程' });
  await expect(create).toBeDisabled();
  await modal.getByLabel('时长（分钟）').fill('40');
  await create.click();
  await expect(page).toHaveURL(/date=2032-05-08/);
  await expect(page.locator('.todo-week-event').filter({ hasText: '周末方案审阅' })).toHaveCount(1);
  const state = await (
    await page.request.get('/api/to-doo/state?from=2032-05-08&to=2032-05-08')
  ).json();
  expect(state.timeBlocks.filter((item: any) => item.title === '周末方案审阅')).toEqual([
    expect.objectContaining({
      durationMinutes: 40,
      start: expect.objectContaining({
        date: '2032-05-08',
        time: '14:15',
        timeZone: settings.timeZone,
      }),
    }),
  ]);
  await page.keyboard.press('Control+Shift+k');
  await page.getByRole('combobox', { name: '统一搜索' }).fill('新建日程');
  await page.getByRole('option', { name: /新建日程 操作/ }).click();
  await expect(modal).toBeVisible();
});

test('task checklist sync verifies both sources and does not apply a stale completion', async ({
  page,
  baseURL,
}) => {
  const { token } = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': token };
  const quote = '- [ ] 确认本周会议记录';
  const original = '# 清单\n\n' + quote + '\n';
  const post = async (path: string, data: object) => {
    const response = await page.request.post(path, { headers, data });
    expect(response.ok(), String(response.status())).toBeTruthy();
    return response.json();
  };
  const { id } = await post('/api/notes', {
    folderPath: '00-Inbox',
    fileName: crypto.randomUUID() + '.md',
    content: original,
    requestId: crypto.randomUUID(),
  });
  const taskPage = async () => post('/api/to-doo/note-tasks', { noteId: id });
  const command = async (action: string, payload: object) =>
    post('/api/to-doo/commands', { action, payload, requestId: crypto.randomUUID() });
  await command('create_task', {
    title: '确认本周会议记录',
    source: { noteId: id, quote, startLineHint: 3 },
    noteRefs: [{ noteId: id, role: 'source' }],
  });
  const status = async (value: 'todo' | 'done') => {
    const [task] = (await taskPage()).items;
    await command('set_occurrence_status', {
      id: task.occurrence,
      expectedRevision: task.revision,
      status: value,
    });
  };
  await status('done');
  const link = async () => {
    await page.getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('button', { name: '关联任务', exact: true }).click();
  };
  const showChanges = async () => page.getByText(/同步勾选状态 · 1 处不一致/).click();
  const button = (name: string) =>
    page.getByRole('dialog', { name: '关联任务' }).getByRole('button', { name, exact: true });
  const read = async () => (await (await page.request.get('/api/notes/' + id)).json()).content;
  await page.goto('/?note=' + id);
  await link();
  await showChanges();
  await status('todo');
  await button('To Doo → 原文').click();
  await expect(page.getByText(/关联任务已更新/)).toBeVisible();
  expect(await read()).toBe(original);
  await status('done');
  await button('刷新').click();
  await showChanges();
  await button('To Doo → 原文').click();
  await expect.poll(read).toBe(original.replace('[ ]', '[x]'));
  await status('todo');
  await link();
  await showChanges();
  await button('原文 → To Doo').click();
  await expect.poll(async () => (await taskPage()).done).toBe(1);
  expect(await read()).toBe(original.replace('[ ]', '[x]'));
});

test('old bookmarks resolve to notes, file management and recognition without a dashboard', async ({page}) => {
  await page.goto('/?view=apps&tool=today');
  await expect(page.locator('.notebook-home')).toBeVisible();
  await expect(page).toHaveURL(url => !url.searchParams.has('tool'));
  for (const [suffix, tab] of [['', '文件检查'], ['&tool=transfer', '资料管理'], ['&tool=storage', '存储与整理']]) {
    await page.goto('/?view=apps&app=library'+suffix);
    await expect(page.getByRole('tab',{name:tab})).toHaveAttribute('aria-selected','true');
    await expect(page).toHaveURL(url => url.searchParams.get('view')==='settings' && url.searchParams.get('section')==='library');
  }
  await page.goto('/?view=apps&app=library&tool=ocr');
  await expectStudio(page,'图片识别');
  await page.getByRole('button',{name:'返回笔记'}).click();
  await expect(page.locator('.notebook-home')).toBeVisible();
});
