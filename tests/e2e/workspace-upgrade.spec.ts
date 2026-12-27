import { test, expect } from '../support/browser-test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { pdf } from '../support/pdf-sample';
test.use({ sourceEditorPreference: true });
test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const studio = async (page: Page) => (await page.request.get('/api/studio')).json();
async function headers(page: Page) {
  const resp = await page.request.get('/api/security/csrf');
  return { origin: new URL(resp.url()).origin, 'x-csrf-token': (await resp.json()).token };
}
test('跨页修改自动合并，遇到同一条记录的冲突可自行决定', async ({ page }) => {
  const auth = await headers(page),
    state = await studio(page),
    id = randomUUID();
  const project = {
    id,
    name: '冲突联调' + id.slice(0, 4),
    notes: [],
    files: [],
    tasks: [],
    journal: [],
  };
  state.data.projects.push(project);
  expect((await page.request.put('/api/studio', { headers: auth, data: state })).ok()).toBe(true);
  await page.goto('/?view=apps&app=projects&project=' + id);
  await button(page, '写进展').click();
  const log = page.getByLabel('工作日志内容', { exact: true });
  await log.fill('第一条本地进展');
  const remote = await studio(page);
  remote.data.reading.unshift({
    id: randomUUID(),
    name: '其他标签页的阅读进度',
    source: 'https://example.invalid/book',
    progress: 36,
    quotes: [],
  });
  expect((await page.request.put('/api/studio', { headers: auth, data: remote })).ok()).toBe(true);
  const saved = page.waitForResponse(
    (r) => r.url().endsWith('/api/studio') && r.request().method() === 'PUT' && r.ok(),
  );
  await button(page, '添加日志').click();
  await saved;
  const next = await studio(page);
  const row = next.data.projects.find((p: any) => p.id === id);
  expect(next.data.reading[0].progress).toBe(36);
  expect(row.journal).toHaveLength(1);
  await button(page, '编辑日志').click();
  await log.fill('本地更正');
  row.journal[0].text = '远端更正';
  expect((await page.request.put('/api/studio', { headers: auth, data: next })).ok()).toBe(true);
  await button(page, '保存日志修改').click();
  const notice = page.locator('.studio-recovery');
  await expect(notice).toBeInViewport();
  await expect(notice).toContainText('本地更正');
  await expect(notice).toContainText('远端更正');
  await page.reload();
  await expect(notice).toContainText('本地更正');
  page.once('dialog', (d) => d.accept());
  await button(page, '冲突用本页').click();
  await expect(notice).toBeHidden();
  expect((await studio(page)).data.projects.find((p: any) => p.id === id).journal[0].text).toBe(
    '本地更正',
  );
});
test('搜索、固定项目、快捷任务恢复和日历排期返回', async ({ page }, info) => {
  const auth = await headers(page),
    state = await studio(page),
    id = randomUUID(),
    name = '待查项目' + id.slice(0, 5);
  state.data.projects.push({ id, name, notes: [], files: [], tasks: [], journal: [] });
  expect((await page.request.put('/api/studio', { headers: auth, data: state })).ok()).toBe(true);
  await page.goto('/?view=apps');
  await button(page, '固定项目或工具').click();
  await page
    .getByRole('button', { name: new RegExp(name) })
    .first()
    .click();
  await page.goto('/?view=apps&tool=today');
  await button(page, name).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('project') === id);
  await expect(page.getByLabel('项目', { exact: true })).toHaveValue(id);
  await page.keyboard.press('Control+Shift+k');
  const input = page.getByLabel('统一搜索', { exact: true });
  await input.fill('设置');
  await expect(page.locator('#quick-results [role=option]').first()).toContainText('打开设置');
  await input.fill(name);
  await expect(page.locator('#quick-results [role=option]').first()).toContainText('打开' + name);
  await input.fill('习惯');
  await input.press('Enter');
  await expect(page).toHaveURL((url) => url.searchParams.get('appSection') === 'habits');
  await page.goto('/?view=apps&tool=today');
  await button(page, '新建任务').click();
  const draft = page.getByLabel('新任务标题', { exact: true });
  await draft.fill('未提交标题');
  page.once('dialog', (d) => d.accept());
  await page.locator('.ant-modal-close').click();
  await page.reload();
  await expect(page.locator('.studio')).toBeVisible();
  await page.keyboard.press('Control+Shift+k');
  await expect(draft).toHaveValue('未提交标题');
  page.once('dialog', (d) => d.accept());
  await button(page, '放弃草稿').click();
  await page.setViewportSize({
    width: info.project.name === 'mobile' ? 667 : 768,
    height: info.project.name === 'mobile' ? 375 : 1024,
  });
  await page.goto('/?view=apps&app=to-doo&appSection=calendar&calendarView=week&date=2026-05-14');
  await expect(page.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
  await button(page, '排期与统计').click();
  await expect(page.getByLabel('计划日期', { exact: true })).toHaveValue('2026-05-14');
  await button(page, '任务与日历').click();
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('appSection') === 'calendar' &&
      url.searchParams.get('calendarView') === 'week' &&
      url.searchParams.get('date') === '2026-05-14',
  );
});
test('只读参考侧栏从笔记和 PDF 带出处摘录，保留原稿', async ({ page }, info) => {
  const auth = await headers(page);
  const create = async (name: string, content: string) => {
    const res = await page.request.post('/api/notes', {
      headers: auth,
      data: { fileName: name + randomUUID().slice(0, 6) + '.md', folderPath: '00-Inbox', content },
    });
    expect(res.ok()).toBe(true);
    return res.json();
  };
  const note = await create('对照主文', '# 主文\n\n原始段落。\n');
  const other = await create('对照来源', '# 来源\n\n参考段落甲。\n');
  const f = await page.request.post('/api/office/documents?folder=00-Inbox', {
    headers: auth,
    multipart: {
      file: {
        name: 'ref-' + randomUUID() + '.pdf',
        mimeType: 'application/pdf',
        buffer: pdf('Read only PDF'),
      },
    },
  });
  expect(f.ok()).toBe(true);
  await page.goto('/?note=' + note.id);
  const editor = page.locator('.cm-content');
  await expect(editor).toBeVisible();
  await editor.fill('# 主文\n\n未保存的内容。');
  const open = async () => {
    await button(page, '更多操作').click();
    await button(page, '对照阅读').click();
      await expect(page.getByRole('dialog',{name:'笔记操作'})).toBeHidden();
  };
  await open();
  const chooser = page.getByLabel('选择参考资料');
  await chooser.selectOption(other.id);
  const selectText = async (sel: string) => {
    const el = page.locator(sel).first();
    await el.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(range);
    });
    await button(page, '插入摘录与来源').click();
  };
  await selectText('.reference-text p');
  await expect(editor).toContainText('参考段落甲');
  await expect(editor).toContainText('#L3');
  if (info.project.name === 'mobile') await open();
  await chooser.selectOption((await f.json()).id);
  await expect(page.locator('.reference-body article')).toContainText('Read only PDF');
  await selectText('.reference-body article');
  await expect(editor).toContainText('#page=1');
  await expect(editor).toContainText('未保存的内容');
  expect((await (await page.request.get('/api/notes/' + other.id)).json()).content).toBe(
    other.content,
  );
});

test('轻应用模型设置保留需求，资料管理卡片可触达，同步保留来源', async ({ page }, info) => {
  await page.goto('/?view=apps&app=light-apps');
  const title = page.getByLabel('工具需求');
  const text = '记录车辆保养';
  await title.fill(text);
  await expect(page.locator('.studio-head .status')).toHaveText('正在编辑');
  await button(page, '配置 AI 模型').click();
  await expect(page).toHaveURL((url) => url.searchParams.get('section') === 'ai');
  await page
    .locator('.settings-page-heading')
    .getByRole('button', { name: '返回轻应用', exact: true })
    .click();
  await expect(title).toHaveValue(text);
  await title.clear();
  await page.goto('/?view=apps&app=library&tool=transfer');
  await expect(page.locator('.settings-action-card').first()).toHaveCSS('display', 'grid');
  await page.goto('/?view=settings&section=git');
  await button(page, '自动同步与隐私范围').click();
  await button(page, '返回设置').click();
  await expect(page).toHaveURL((url) => url.searchParams.get('section') === 'git');
});
test('从库内图片取回文字，回到原编辑器并保留输入', async ({ page }) => {
  const auth = await headers(page);
  const response = await page.request.post('/api/notes', {
    headers: auth,
    data: {
      fileName: '文字识别' + randomUUID().slice(0, 6) + '.md',
      folderPath: '00-Inbox',
      content: '# 摘录\n',
      requestId: randomUUID(),
    },
  });
  const note = await response.json();
  const upload = await page.request.post('/api/notes/' + note.id + '/assets', {
    headers: auth,
    multipart: {
      file: {
        name: 'source.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 160;
            canvas.height = 50;
            canvas.getContext('2d')!.fillText('OCR sample', 15, 28);
            return canvas.toDataURL().split(',')[1];
          }),
          'base64',
        ),
      },
    },
  });
  expect(upload.ok()).toBe(true);
  const asset = await upload.json();
  const latest = await (await page.request.get('/api/notes/' + note.id)).json();
  const content = '# 摘录\n\n![参考](' + asset.markdownPath + ')\n';
  expect(
    (
      await page.request.put('/api/notes/' + note.id, {
        headers: auth,
        data: { content, expectedModifiedAt: latest.modifiedAt, requestId: randomUUID() },
      })
    ).ok(),
  ).toBe(true);
  await page.route('**/api/studio/ocr', (route) =>
    route.fulfill({ json: { text: '记得核对图片识别的文字' } }),
  );
  await page.goto('/?note=' + note.id);
  const editor = page.locator('.cm-content');
  await editor.fill(content + '尚未保存的修改');
  await button(page, '更多操作').click();
  await button(page, '识别图片文字').click();
  await page.locator('.image-pick button').first().click();
  await button(page, '插回原笔记').click();
  await expect(editor).toBeVisible();
  await expect(editor).toContainText('记得核对图片识别的文字');
  await expect(editor).toContainText('尚未保存的修改');
  expect((await (await page.request.get('/api/notes/' + note.id)).json()).content).toEqual(content);
});
test('收集箱批量分流可撤销并逐条确认关联任务', async ({ page }) => {
  const auth = await headers(page),
    prefix = '联动' + randomUUID().slice(0, 6);
  const ids: string[] = [];
  for (const suffix of ['准备资料', '核对细节']) {
    const r = await page.request.post('/api/notes', {
      headers: auth,
      data: {
        folderPath: '00-Inbox',
        fileName: prefix + suffix + '.md',
        content: '# 资料',
        requestId: randomUUID(),
      },
    });
    ids.push((await r.json()).id);
  }
  await page.goto('/?view=apps&tool=inbox');
  await page.getByLabel('搜索收集箱').fill(prefix);
  const select = page.getByLabel('全选当前显示项');
  await select.check();
  const search = page.getByLabel('搜索收集箱');
  await search.fill(prefix + '准备资料');
  const batch = page.locator('.inbox-view .batch-actions');
  await expect(batch).toContainText('另有 1 项未显示');
  await batch.getByRole('button', { name: '仅保留当前显示项' }).click();
  await expect(batch).toContainText('已选 1');
  await search.fill(prefix);
  await expect(select).toHaveJSProperty('indeterminate', true);
  await select.click();
  await expect(batch).toContainText('已选 2');
  await button(page, '批量稍后阅读').click();
  const matching = async () =>
    (await studio(page)).data.reading.filter((r: any) => ids.includes(r.source)).length;
  await expect.poll(matching).toBe(2);
  page.once('dialog', (d) => d.accept());
  await button(page, '撤销上次分流').click();
  await expect.poll(matching).toBe(0);
  await select.check();
  await button(page, '生成任务草稿').click();
  const dialog = page.getByRole('dialog', { name: '新建收集箱任务' });
  await expect(dialog).toContainText('还剩 2 条');
  await button(page, '创建任务').click();
  await expect(dialog).toContainText('还剩 1 条');
  await button(page, '创建任务').click();
  await expect(page).toHaveURL((url) => url.searchParams.get('app') === 'to-doo');
  const tasks = (await (await page.request.get('/api/to-doo/state?kind=task&limit=1000')).json())
    .tasks;
  expect(
    tasks
      .filter((t: any) => t.title.includes(prefix))
      .flatMap((t: any) => t.noteRefs.map((r: any) => r.noteId))
      .sort(),
  ).toEqual(ids.sort());
});
