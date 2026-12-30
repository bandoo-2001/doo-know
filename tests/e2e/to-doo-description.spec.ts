import { test, expect } from '../support/browser-test';
import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';

const tasks = '/?view=apps&app=to-doo&appSection=tasks&taskFilter=all';
const sample = [
  '**第 1、2 周　12 月 29 日**',
  '录播 91 分钟，练习 20 分钟，复盘 9 分钟。',
  '### 观看顺序',
  '- 操作系统概述　`4:40`\n- 网络模型与协议　`40:32`\n- IP 地址及子网　`44:50`',
  '**练习**　画出网络分层模型，做一道子网划分题。',
  '> 难点可改为原速，记下需要回看的课号和时间。',
  '- [ ] 复盘三个进程状态\n- [x] 整理笔记',
  '[课程资料](https://example.org/lesson/3)',
].join('\n\n');
const detail = (page: Page) => page.getByRole('complementary', { name: '任务详情', exact: true });
async function openTask(page: Page, description: string) {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const response = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
    data: {
      requestId: crypto.randomUUID(),
      action: 'create_task',
      payload: { title: '操作系统概述、网络模型与子网', description },
    },
  });
  expect(response.ok()).toBe(true);
  const id = (await response.json()).ids[0];
  await page.goto(tasks + '&task=' + id);
  await expect(detail(page)).toBeVisible();
  return id;
}
async function selectText(input: Locator, text: string) {
  await input.evaluate((el, text) => {
    (el as HTMLElement).focus();
    if (el instanceof HTMLTextAreaElement) {
      const start = el.value.indexOf(text);
      if (start === -1) throw Error('missing textarea text');
      el.setSelectionRange(start, start + text.length);
      return;
    }
    const it = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let next = it.nextNode(); next; next = it.nextNode()) {
      const start = (next.textContent || '').indexOf(text);
      if (start === -1) continue;
      const range = document.createRange();
      range.setStart(next, start);
      range.setEnd(next, start + text.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw Error('missing rich text');
  }, text);
}
test.beforeEach(async ({ page, context, isMobile }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.setViewportSize(isMobile ? { width: 320, height: 640 } : { width: 1440, height: 900 });
});
test('task Markdown is readable, source-preserving, selectable and saved only on request', async ({
  page,
  isMobile,
}, info) => {
  const id = await openTask(page, sample);
  const panel = detail(page),
    rich = panel.locator('.todo-description-rich');
  const save = panel.getByRole('button', { name: '保存任务', exact: true });
  const source = panel.getByRole('button', { name: '编辑 Markdown 源码' });
  const tools = page.getByRole('toolbar', { name: '任务说明格式' });
  const submitted: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/to-doo/commands') && request.method() === 'POST')
      submitted.push(request.postDataJSON().action);
  });
  await expect(rich.locator('h3')).toHaveText('观看顺序');
  await expect(rich.locator('a')).toHaveAttribute('href', 'https://example.org/lesson/3');
  await expect(rich.locator('code')).toHaveCount(3);
  await expect(rich.getByRole('checkbox')).toHaveCount(2);
  await expect(rich.getByRole('checkbox').last()).toBeChecked();
  const item = rich.locator('li[data-checked]').first();
  const labelBox = (await item.locator('p').boundingBox())!;
  const checkBox = (await item.getByRole('checkbox').boundingBox())!;
  expect(
    Math.abs(labelBox.y + labelBox.height / 2 - checkBox.y - checkBox.height / 2),
  ).toBeLessThan(4);
  await expect(rich.locator('blockquote')).toContainText('课号');
  await expect(save).toBeDisabled();
  await expect(tools).toHaveCount(0);
  await page.screenshot({
    path: info.outputPath('description.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await source.click();
  await expect(panel.getByRole('textbox', { name: '任务说明' })).toHaveValue(sample);
  await panel.getByRole('button', { name: '切换到排版视图' }).click();
  await expect(save).toBeDisabled();
  await selectText(rich, '网络模型与协议');
  await expect(tools).toBeInViewport({ ratio: 1 });
  await tools.getByRole('button', { name: '段落格式' }).click();
  const menu = page.getByRole('menu', { name: '段落格式' });
  await expect(menu.getByRole('menuitemradio')).toHaveCount(8);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: info.outputPath('blocks.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(panel).toBeVisible();
  await selectText(rich, '画出网络分层模型');
  await expect(tools).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: info.outputPath('tools.png'),
    scale: 'css',
    animations: 'disabled',
  });
  await tools.getByRole('button', { name: '高亮' }).click();
  await expect(rich.locator('mark')).toHaveText('画出网络分层模型');
  await rich.getByRole('checkbox').first().click();
  await expect(rich.getByRole('checkbox').first()).toBeChecked();
  expect(submitted).toEqual([]);
  await save.click();
  await expect(save).toBeDisabled();
  await expect
    .poll(async () => {
      const data = await (await page.request.get('/api/to-doo/state?taskIds=' + id)).json();
      return data.tasks.find((t: any) => t.id === id)?.description;
    })
    .toContain('==画出网络分层模型==');
  expect(submitted).toEqual(['update_task']);
  const { user } = await (await page.request.get('/api/auth/get-session')).json();
  await page.evaluate(
    (id) =>
      localStorage.setItem(
        'dooknow.preferences.v1:' + encodeURIComponent(id),
        JSON.stringify({ theme: 'dark' }),
      ),
    user.id,
  );
  await page.reload();
  await expect(rich.locator('mark')).toHaveText('画出网络分层模型');
  await expect(rich.getByRole('checkbox').first()).toBeChecked();
  await expect(rich.locator('h3')).toHaveText('观看顺序');
  await expect(save).toBeDisabled();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  if (isMobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: info.outputPath('formatted-dark.png'),
    scale: 'css',
    animations: 'disabled',
  });
  expect(await panel.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
});
test('plain task upgrades on selection, supports heading and link, can undo and validates the link destination', async ({
  page,
}) => {
  const original = '阅读课程资料';
  await openTask(page, original);
  const panel = detail(page);
  const text = panel.getByRole('textbox', { name: '任务说明' });
  const tools = page.getByRole('toolbar', { name: '任务说明格式' });
  await expect(text).toHaveValue(original);
  await selectText(text, '课程资料');
  await tools.getByRole('button', { name: '加粗' }).click();
  await expect(text.locator('strong')).toHaveText('课程资料');
  await text.press('Control+z');
  await expect(text.locator('strong')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '保存任务', exact: true })).toBeDisabled();
  await selectText(text, original);
  await tools.getByRole('button', { name: '段落格式' }).click();
  await page.getByRole('menuitemradio', { name: '二级标题' }).click();
  await expect(text.locator('h2')).toHaveText(original);
  await selectText(text, '课程资料');
  await tools.getByRole('button', { name: '链接', exact: true }).click();
  const link = page.getByRole('dialog', { name: '设置链接' });
  await link.getByLabel('链接地址').fill('javascript:alert(1)');
  await link.getByLabel('应用链接').click();
  await expect(link.getByRole('alert')).toBeVisible();
  await link.getByLabel('链接地址').fill('https://example.org/course');
  await link.getByLabel('链接地址').press('Enter');
  await expect(text.locator('a')).toHaveAttribute('href', 'https://example.org/course');
  await panel.getByRole('button', { name: '编辑 Markdown 源码' }).click();
  await expect(text).toHaveValue('## 阅读[课程资料](https://example.org/course)');
});
test('new tasks support Markdown and always preserve unsupported markup as text', async ({
  page,
}) => {
  await page.goto(tasks);
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const panel = detail(page);
  const text = panel.getByRole('textbox', { name: '任务说明' });
  await panel.getByLabel('任务标题', { exact: true }).fill('知识回顾');
  await text.fill('# 计划\n\n- [ ] 验证');
  await text.blur();
  await expect(text.locator('h1')).toHaveText('计划');
  await panel.getByRole('button', { name: '编辑 Markdown 源码' }).click();
  const raw =
    '**安全**\n\n<img src="https://example.org/not-requested">\n\n[链接](javascript:void(0))';
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('not-requested')) requests.push(r.url());
  });
  await text.fill(raw);
  await panel.getByRole('button', { name: '切换到排版视图' }).click();
  await expect(panel.getByRole('status').filter({ hasText: '保留 Markdown 原文' })).toBeVisible();
  await expect(text).toHaveValue(raw);
  expect(requests).toEqual([]);
});
test('task editor keeps the cursor while clearing the description and saves the new checklist with Ctrl+Enter', async ({
  page,
}) => {
  const id = await openTask(page, '**学习内容**：系统设计');
  const panel = detail(page);
  const text = panel.locator('.todo-description-rich');
  await text.click();
  for (const shortcut of ['Meta+a', 'Control+a']) {
    await text.press(shortcut);
    await expect
      .poll(() => text.evaluate(() => window.getSelection()?.toString()))
      .toBe('学习内容：系统设计');
    await text.press('ArrowRight');
  }
  await text.press('Control+a');
  await text.press('Backspace');
  await expect(text).toBeFocused();
  await expect(text).toHaveText('');
  await page.keyboard.insertText('列出关键约束');
  await selectText(text, '列出关键约束');
  await page.getByRole('toolbar', { name: '任务说明格式' }).getByLabel('段落格式').click();
  await page.getByRole('menuitemradio', { name: '检查项' }).click();
  await expect(text.getByRole('checkbox')).toHaveCount(1);
  await text.press('Control+Enter');
  await expect
    .poll(async () => {
      const snapshot = await (await page.request.get('/api/to-doo/state?taskIds=' + id)).json();
      return snapshot.tasks.find((task: any) => task.id === id)?.description;
    })
    .toBe('- [ ] 列出关键约束');
});

test('manual format menu is usable on an empty task and a task switch clears the floating toolbar', async ({
  page,
}) => {
  const panel = detail(page);
  await openTask(page, '');
  await panel.getByRole('button', { name: '＋ 添加说明' }).click();
  await panel.getByRole('button', { name: '文字格式' }).click();
  const tools = page.getByRole('toolbar', { name: '任务说明格式' });
  await tools.getByRole('button', { name: '段落格式' }).click();
  await page.getByRole('menuitemradio', { name: '引用' }).click();
  await expect(panel.locator('blockquote')).toBeVisible();
  await page.keyboard.insertText('复盘要点');
  await expect(panel.locator('blockquote')).toHaveText('复盘要点');
  await selectText(panel.locator('.todo-description-rich'), '复盘要点');
  await expect(tools).toBeVisible();
  await panel.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await expect(tools).toHaveCount(0);
});
