import { test, expect } from '../support/browser-test';
import type { Response } from '@playwright/test';
import { readFile, writeFile, rm, mkdir, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { expandFolderPath } from '../support/notebook-tree';
import { showMainMenu, showSidebar } from '../support/settings-navigation';

test.use({ sourceEditorPreference: true });

async function isFinalMove(response: Response, path?: string) {
  const pathname = new URL(response.url()).pathname;
  if (response.request().method() !== 'POST' || !/^\/api\/notes\/[^/]+\/move$/.test(pathname)) return false;
  if (path && pathname !== path) return false;
  // The UI prepares required native previews and retries this same operation.
  if (response.status() === 409 && (await response.json()).code === 'DIAGRAM_PREVIEW_REQUIRED') return false;
  return true; // Unexpected failures remain terminal and fail the success assertion.
}

// Catch wrong-target operations, lost drafts, and menus unreachable on touch/keyboard.
test.beforeEach(async ({ page, context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.goto('/');
});

test('folder sorting keeps directories first and offers modified time without an empty placeholder', async ({ page }) => {
  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const folder = join(config.knowledgeRoot, '00-Inbox/folder-sort-fixture');
  const older = join(folder, 'Alpha.txt');
  const newer = join(folder, 'Zulu.txt');
  await mkdir(join(folder, 'Child'), { recursive: true });
  try {
    await writeFile(older, 'older file');
    await writeFile(newer, 'newer file');
    await utimes(older, 1_700_000_000, 1_700_000_000);
    await utimes(newer, 1_800_000_000, 1_800_000_000);
    await page.goto('/?folder=00-Inbox%2Ffolder-sort-fixture');
    const rows = page.locator('.folder-table .folder-entry-open');
    await expect(rows).toHaveText(['Child', 'Alpha.txt', 'Zulu.txt']);
    const sort = page.getByRole('combobox', { name: '文件夹排序', exact: true });
    await sort.selectOption('modified-desc');
    await expect(rows).toHaveText(['Child', 'Zulu.txt', 'Alpha.txt']);
    await sort.selectOption('modified-asc');
    await expect(rows).toHaveText(['Child', 'Alpha.txt', 'Zulu.txt']);
    await sort.selectOption('name-desc');
    await expect(rows).toHaveText(['Child', 'Zulu.txt', 'Alpha.txt']);
    await expect(page.locator('.folder-empty')).toHaveCount(0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('downloads a complete folder from its directory menu', async ({ page }) => {
  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const root = join(config.knowledgeRoot, '00-Inbox');
  const folder = join(root, 'folder-export-fixture');
  const external = join(root, 'folder-export-reference.bin');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(folder, 'nested/empty'), { recursive: true });
  await writeFile(join(folder, 'nested/ordinary.txt'), 'ordinary bytes');
  await writeFile(join(folder, 'readme.md'), '[资源](../folder-export-reference.bin)');
  await writeFile(external, 'outside bytes');
  try {
    await page.goto('/?folder=00-Inbox%2Ffolder-export-fixture');
    await expect(page.getByRole('heading', { name: 'folder-export-fixture', exact: true })).toBeVisible();
    await showSidebar(page);
    const sidebar = page.locator('#notebook-navigation');
    await sidebar.getByRole('button', { name: 'folder-export-fixture 的更多操作', exact: true }).click();
    const pending = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: '下载完整文件夹', exact: true }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe('folder-export-fixture.zip');
    const { openPromise } = await import('yauzl');
    const zip = await openPromise((await download.path())!, { lazyEntries: true });
    const entries: string[] = [];
    for await (const entry of zip.eachEntry()) entries.push(entry.fileName);
    expect(entries).toEqual(expect.arrayContaining([
      '00-Inbox/folder-export-fixture/nested/empty/',
      '00-Inbox/folder-export-fixture/nested/ordinary.txt',
      '00-Inbox/folder-export-fixture/readme.md',
      '00-Inbox/folder-export-reference.bin',
    ]));
  } finally {
    await Promise.all([rm(folder, { recursive: true, force: true }), rm(external, { force: true })]);
  }
});

test('renames a folder from the tree and rewrites a reference to a nested file', async ({ page }) => {
  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const root = join(config.knowledgeRoot, '00-Inbox');
  const original = join(root, 'folder-move-fixture');
  const target = join(root, 'folder-move-renamed');
  const referrer = join(root, 'FolderReferrer.md');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(join(original, 'nested'), { recursive: true });
  await writeFile(join(original, 'nested/attachment.txt'), 'original');
  await writeFile(referrer, '# Folder referrer\n\n[Attachment](folder-move-fixture/nested/attachment.txt)\n');
  try {
    await page.goto('/?folder=00-Inbox%2Ffolder-move-fixture');
    await expect(page.getByRole('heading', { name: 'folder-move-fixture', exact: true })).toBeVisible();
    await showSidebar(page);
    const sidebar = page.locator('#notebook-navigation');
    await sidebar.getByRole('button', { name: 'folder-move-fixture 的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '重命名或移动', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '重命名或移动文件夹' });
    await expect(dialog.getByRole('link', { name: 'Folder referrer', exact: true })).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: '同时更新引用链接' })).toBeChecked();
    await dialog.getByRole('textbox', { name: '文件夹名' }).fill('folder-move-renamed');
    await dialog.getByRole('button', { name: '保存位置' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'folder-move-renamed', exact: true })).toBeVisible();
    expect(new URL(page.url()).searchParams.get('folder')).toBe('00-Inbox/folder-move-renamed');
    expect(await readFile(join(target, 'nested/attachment.txt'), 'utf8')).toBe('original');
    expect(await readFile(referrer, 'utf8')).toContain('(folder-move-renamed/nested/attachment.txt)');
  } finally {
    await Promise.all([rm(original, { recursive: true, force: true }), rm(target, { recursive: true, force: true }), rm(referrer)]);
  }
});

test('locates a malformed link and retries the folder move with cross-library references', async ({ page }) => {
  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const root = join(config.knowledgeRoot, '00-Inbox');
  const folder = join(root, 'DooKnow-Web'), parent = join(root, 'Doo');
  const file = '交付与验收记录.md';
  const content = '# 交付\n\n[验收](../../../../projects/docs/验收记录.md#截图)\n';
  await mkdir(folder);
  await mkdir(parent);
  try {
    await writeFile(join(folder, file), content.replace('验收记录.md', 'bad%ZZ.md'));
    await page.goto('/?folder=00-Inbox%2FDooKnow-Web');
    await expect(page.getByRole('heading', { name: 'DooKnow-Web', exact: true })).toBeVisible();
    await showSidebar(page);
    await page.locator('#notebook-navigation')
      .getByRole('button', { name: 'DooKnow-Web 的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '重命名或移动', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '重命名或移动文件夹' });
    await dialog.locator('[aria-label="目标目录"]').click();
    await dialog.getByRole('combobox', { name: '目标目录' }).fill('00-Inbox/Doo');
    await page.locator('.directory-tree-popup:visible').getByTitle('Doo', { exact: true }).click();
    const save = dialog.getByRole('button', { name: '保存位置' });
    await save.click();
    const alert = dialog.getByRole('alert');
    await expect(alert).toContainText('00-Inbox/DooKnow-Web/' + file);
    await expect(alert).toContainText('第 3 行');
    await expect(alert).toContainText('百分号编码无效');
    await expect(alert).not.toContainText('UNSUPPORTED_REFERENCE');
    const opened = page.context().waitForEvent('page');
    await alert.getByRole('link', { name: '打开出错笔记' }).click();
    const source = await opened;
    await expect(source).toHaveURL(/\?note=.+#L3$/);
    await expect(source.locator('.cm-activeLine')).toContainText('bad%ZZ.md');
    await source.close();
    await writeFile(join(folder, file), content);
    await save.click();
    await expect(dialog).toBeHidden();
    expect(await readFile(join(parent, 'DooKnow-Web', file), 'utf8'))
      .toBe(content.replace('../../../../projects', '../../../../../projects'));
  } finally {
    await rm(folder, { recursive: true, force: true });
    await rm(parent, { recursive: true, force: true });
  }
});

test('chooses a full archive from the tree and shows saved references before moving its attachment', async ({ page }) => {
  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const target = join(config.knowledgeRoot, '00-Inbox/引用文件.xlsx');
  const renamed = join(config.knowledgeRoot, '00-Inbox/renamed-resource.xlsx');
  const source = join(config.knowledgeRoot, '00-Inbox/引用示例.md');
  await writeFile(target, 'workbook original');
  await writeFile(source, '# 引用示例\n\n[表格](引用文件.xlsx)\n');
  try {
    await page.goto('/?folder=00-Inbox');
    await expect(page.getByRole('heading', { name: '00-Inbox', exact: true })).toBeVisible();
    await showSidebar(page);
    await expandFolderPath(page, '00-Inbox');
    await page.getByRole('button', { name: '引用示例.md 的更多操作', exact: true }).first().click();
    const menu = page.getByRole('menu', { name: '引用示例.md 的操作' });
    await expect(menu.getByRole('menuitem', { name: '下载原文件', exact: true })).toBeVisible();
    const pending = page.waitForEvent('download');
    await menu.getByRole('menuitem', { name: '下载完整文档', exact: true }).click();
    expect((await pending).suggestedFilename()).toBe('引用示例.zip');
    await page.locator('#notebook-navigation').getByRole('button', { name: '引用文件.xlsx 的更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '重命名或移动', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '重命名或移动文件' });
    await expect(dialog.getByRole('link', { name: '引用示例', exact: true })).toBeVisible();
    await expect(dialog.getByText('00-Inbox/引用示例.md', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('checkbox', { name: '同时更新引用链接' })).toBeChecked();
    await dialog.getByRole('textbox', { name: '文件名', exact: true }).fill('renamed-resource.xlsx');
    await dialog.getByRole('button', { name: '保存位置' }).click();
    await expect(dialog).toBeHidden();
    expect(await readFile(renamed, 'utf8')).toBe('workbook original');
    expect(await readFile(source, 'utf8')).toContain('[表格](renamed-resource.xlsx)');
  } finally {
    await Promise.all([rm(target, { force: true }), rm(renamed, { force: true }), rm(source)]);
  }
});

test('opens the selected path, remembers expanded folders and pages through ordinary filenames', async ({ page }) => {
  const folder = '30-Knowledge/个人知识管理/方法';
  await page.goto('/?folder=' + encodeURIComponent(folder));
  const heading = page.getByRole('heading', { name: '方法', exact: true });
  await expect(heading).toBeVisible();
  await showSidebar(page);
  const sidebar = page.locator('#notebook-navigation');
  const top = sidebar.getByRole('button', { name: '收起 30-Knowledge', exact: true });
  const middle = sidebar.getByRole('button', { name: '收起 个人知识管理', exact: true });
  await expect(middle).toBeVisible();
  await top.click();
  await expect(middle).toBeHidden();
  await sidebar.getByRole('button', { name: '展开 30-Knowledge', exact: true }).click();
  await expect(middle).toBeVisible();
  await sidebar.getByRole('button', { name: '展开 方法', exact: true }).click();
  await page.reload();
  await expect(heading).toBeVisible();
  await showSidebar(page);
  await expect(sidebar.getByRole('button', { name: '入门指南.md', exact: true })).toBeVisible();

  const config = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const names = Array.from({ length: 25 }, (_, i) => `local-match-${String(i).padStart(2, '0')}.bin`);
  await Promise.all(names.map((name) => writeFile(join(config.knowledgeRoot, '00-Inbox', name), name)));
  try {
    await sidebar.getByRole('button', { name: '刷新目录', exact: true }).click();
    await page.route('**/api/search/advanced', (route) => route.fulfill({
      status: 503, json: { code: 'TOKENIZER_UNAVAILABLE' },
    }));
    await page.keyboard.press('ControlOrMeta+Shift+f');
    await sidebar.getByRole('textbox', { name: '搜索笔记与目录', exact: true }).fill('local-match');
    const last = sidebar.getByRole('button', { name: /local-match-24\.bin/ });
    const more = sidebar.getByRole('button', { name: '加载更多搜索结果', exact: true });
    await expect(more).toBeVisible();
    await expect(last).toBeHidden();
    await expect(sidebar.getByText(/内容搜索组件还未准备好/)).toBeVisible();
    await more.click();
    await expect(last).toBeVisible();
  } finally {
    await Promise.all(names.map((name) => rm(join(config.knowledgeRoot, '00-Inbox', name))));
  }
});

test('folder menus create in the clicked folder without changing the open note', async ({
  page,
  context,
}) => {
  await expandFolderPath(page, '30-Knowledge/个人知识管理/方法');
  await page.getByRole('button', { name: '入门指南.md', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  const url = page.url();
  const sidebar = page.getByRole('button', { name: '打开侧栏', exact: true });
  if (
    (await sidebar.isVisible()) &&
    !(await page.locator('#notebook-navigation').getAttribute('class'))?.includes('open')
  )
    await sidebar.click();
  const row = page
    .locator('.tree-row')
    .filter({ has: page.getByTitle('00-Inbox', { exact: true }) });
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '00-Inbox 的操作' });
  await expect(menu).toBeVisible();
  expect(page.url()).toBe(url);
  await menu.getByRole('menuitem', { name: '新建笔记', exact: true }).click();
  const name = `menu-created-${crypto.randomUUID()}`;
  await page.getByRole('textbox', { name: '文件名', exact: true }).fill(name);
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText(name);
  const tree = await (await page.request.get('/api/tree')).json();
  expect(
    tree
      .find((entry: any) => entry.path === '00-Inbox')
      .children.some((entry: any) => entry.path === `00-Inbox/${name}.md`),
  ).toBe(true);

  if (
    (await sidebar.isVisible()) &&
    !(await page.locator('#notebook-navigation').getAttribute('class'))?.includes('open')
  )
    await sidebar.click();
  await row.getByRole('button', { name: '00-Inbox 的更多操作', exact: true }).click();
  await menu.getByRole('menuitem', { name: '新建子文件夹', exact: true }).click();
  await page.getByRole('textbox', { name: '文件夹名', exact: true }).fill('menu-child');
  await page.getByRole('button', { name: '创建', exact: true }).click();
  await expect(page.getByText('文件夹已创建', { exact: true })).toBeVisible();
  const updated = await (await page.request.get('/api/tree')).json();
  expect(
    updated
      .find((entry: any) => entry.path === '00-Inbox')
      .children.some((entry: any) => entry.path === '00-Inbox/menu-child'),
  ).toBe(true);
  await expandFolderPath(page, '00-Inbox');
  const childMore = page.getByRole('button', { name: 'menu-child 的更多操作', exact: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await childMore.click();
  await page.getByRole('menuitem', { name: '复制路径', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('00-Inbox/menu-child');
  await childMore.click();
  const childMenu = page.getByRole('menu', { name: 'menu-child 的操作' });
  await expect(childMenu.getByRole('menuitem', { name: '导入 Markdown', exact: true })).toHaveCount(0);
  const chooser = page.waitForEvent('filechooser');
  await childMenu.getByRole('menuitem', { name: '上传文件', exact: true }).click();
  await (await chooser).setFiles({
    name: 'menu-import.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Imported from menu'),
  });
  await expect(page.getByRole('status').filter({ hasText: '已上传 1 个文件' })).toBeVisible();
  const imported = await (await page.request.get('/api/tree')).json();
  expect(
    imported
      .find((entry: any) => entry.path === '00-Inbox')
      .children.find((entry: any) => entry.path === '00-Inbox/menu-child')
      .children.some((entry: any) => entry.type === 'note' && entry.path === '00-Inbox/menu-child/menu-import.md'),
  ).toBe(true);
});

test('note menus preserve drafts and rename or delete the target only after confirmation', async ({
  page,
}) => {
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const response = await page.request.post('/api/notes', {
    headers: { origin: JSON.parse(await readFile('.local/e2e-config.json', 'utf8')).origin, 'x-csrf-token': csrf.token },
    data: {
      folderPath: '00-Inbox',
      fileName: 'menu-target.md',
      content: '# Target',
      requestId: crypto.randomUUID(),
    },
  });
  expect(response.status()).toBe(201);
  const target = await response.json();
  await page.reload();
  await expandFolderPath(page, '00-Inbox');
  await expandFolderPath(page, '30-Knowledge/个人知识管理/方法');
  await page.getByRole('button', { name: '入门指南.md', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page).toHaveURL(/note=/);
  const originalUrl = page.url();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('保留这段草稿');
  const sidebar = page.getByRole('button', { name: '打开侧栏', exact: true });
  if (
    (await sidebar.isVisible()) &&
    !(await page.locator('#notebook-navigation').getAttribute('class'))?.includes('open')
  )
    await sidebar.click();
  const more = page.getByRole('button', { name: 'menu-target.md 的更多操作', exact: true });
  await more.click();
  const downloadOther = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '下载原文件', exact: true }).click();
  expect((await downloadOther).suggestedFilename()).toBe('menu-target.md');
  expect(page.url()).toBe(originalUrl);
  await expect(page.locator('.cm-content')).toContainText('保留这段草稿');
  await more.click();
  await page.getByRole('menuitem', { name: '移入回收站', exact: true }).click();
  await expect(
    page.getByText('离开前，请选择如何处理当前编辑内容。', { exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('保留这段草稿');
  expect(page.url()).toBe(originalUrl);
  expect((await page.request.get('/api/notes/' + target.id)).status()).toBe(200);

  await more.click();
  await page.getByRole('menuitem', { name: '重命名或移动', exact: true }).click();
  await page.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(page.getByText('重命名或移动笔记', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '文件名', exact: true }).fill('menu-renamed.md');
  const moveResponse = page.waitForResponse((response) =>
    isFinalMove(response, `/api/notes/${target.id}/move`),
  );
  await page.getByRole('button', { name: '确认移动', exact: true }).click();
  expect((await moveResponse).ok()).toBe(true);
  await expect(page.getByText('笔记已整理，历史和分享链接保持关联', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp('note=' + target.id));
  if (
    (await sidebar.isVisible()) &&
    !(await page.locator('#notebook-navigation').getAttribute('class'))?.includes('open')
  )
    await sidebar.click();
  await expect(page.getByRole('button', { name: 'menu-renamed.md', exact: true })).toBeVisible();
  expect((await (await page.request.get('/api/notes/' + target.id)).json()).relativePath).toBe(
    '00-Inbox/menu-renamed.md',
  );

  await page.getByRole('button', { name: 'menu-renamed.md 的更多操作', exact: true }).click();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '下载原文件', exact: true }).click();
  expect((await downloadEvent).suggestedFilename()).toBe('menu-renamed.md');
  await page.getByRole('button', { name: 'menu-renamed.md 的更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '移入回收站', exact: true }).click();
  await expect(page.getByText('移入回收站？', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  expect((await page.request.get('/api/notes/' + target.id)).status()).toBe(200);
  await page.getByRole('button', { name: 'menu-renamed.md 的更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '移入回收站', exact: true }).click();
  await page.getByRole('button', { name: '移入回收站', exact: true }).click();
  await expect(
    page.locator('.tree-scroll').getByRole('button', { name: 'menu-renamed.md', exact: true }),
  ).toBeHidden();
  expect((await page.request.get('/api/notes/' + target.id)).status()).toBe(404);
});

test('menu works with keyboard and fits a small touch viewport', async ({ page }, info) => {
  await showSidebar(page);
  const more = page.getByRole('button', { name: '00-Inbox 的更多操作', exact: true });
  await more.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: '00-Inbox 的操作' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  const newNote = menu.getByRole('menuitem', { name: '新建笔记', exact: true });
  const newFolder = menu.getByRole('menuitem', { name: '新建子文件夹', exact: true });
  await page.keyboard.press('ArrowDown');
  await expect(newNote).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(newFolder).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(newNote).toBeFocused();
  await page.keyboard.press('End');
  await expect(menu.getByRole('menuitem', { name: '移入回收站', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await page.setViewportSize({ width: 390, height: 480 });
  await showSidebar(page);
  await more.click();
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(box.y + box.height).toBeLessThanOrEqual(480);
  await page.screenshot({ path: info.outputPath('tree-menu.png'), animations: 'disabled' });
  await page.getByRole('button', {name:'返回知识库首页',exact:true}).click({position:{x:8,y:8}});
  await expect(menu).toBeHidden();
});

for (const action of ['delete', 'move', 'open'] as const) {
  test(`a delayed navigation cannot retarget tree action ${action}`, async ({ page }) => {
    const csrf = await (await page.request.get('/api/security/csrf')).json();
    const notes: { id: string }[] = [];
    for (const name of [`race-${action}-a.md`, `race-${action}-b.md`]) {
      const response = await page.request.post('/api/notes', {
        headers: { origin: JSON.parse(await readFile('.local/e2e-config.json', 'utf8')).origin, 'x-csrf-token': csrf.token },
        data: {
          folderPath: '00-Inbox',
          fileName: name,
          content: '# ' + name,
          requestId: crypto.randomUUID(),
        },
      });
      expect(response.status()).toBe(201);
      notes.push(await response.json());
    }
    await page.goto('/?note=' + notes[0].id);
    await expect(page.locator('.cm-content')).toBeVisible();
    const sidebar = page.getByRole('button', { name: '打开侧栏', exact: true });
    if (await sidebar.isVisible()) await sidebar.click();
    await expandFolderPath(page, '00-Inbox');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let requested!: () => void;
    const started = new Promise<void>((resolve) => {
      requested = resolve;
    });
    await page.route(`**/api/notes/${notes[1].id}/meta`, async (route) => {
      requested();
      await gate;
      await route.continue();
    });
    await page.getByRole('button', { name: `race-${action}-b.md`, exact: true }).click();
    await started;
    await page.getByRole('button', { name: `race-${action}-a.md 的更多操作`, exact: true }).click();
    const label = action === 'delete' ? '移入回收站' : action === 'move' ? '重命名或移动' : '打开';
    await page.getByRole('menuitem', { name: label, exact: true }).click();
    if (action !== 'open')
      await expect(
        page.getByText(action === 'delete' ? '移入回收站？' : '重命名或移动笔记', { exact: true }),
      ).toBeVisible();
    const loaded = page.waitForResponse((response) =>
      response.url().endsWith(`/api/notes/${notes[1].id}/assets`),
    );
    release();
    await loaded;
    // Let the complete note load settle, not just the metadata request.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    if (action === 'delete') {
      const deleted = page.waitForRequest(
        (request) => request.method() === 'DELETE' && request.url().includes('/api/notes/'),
      );
      await page.getByRole('button', { name: '移入回收站', exact: true }).click();
      expect((await deleted).url()).toBe(new URL(`/api/notes/${notes[0].id}`, page.url()).href);
    } else if (action === 'move') {
      await page.getByRole('textbox', { name: '文件名', exact: true }).fill('race-move-renamed.md');
      const moved = page.waitForResponse(
        (response) => isFinalMove(response),
      );
      await page.getByRole('button', { name: '确认移动', exact: true }).click();
      const response = await moved;
      expect(response.url()).toBe(new URL(`/api/notes/${notes[0].id}/move`, page.url()).href);
      expect(response.ok()).toBe(true);
      await expect(page.getByText('重命名或移动笔记', { exact: true })).toBeHidden();
    } else {
      await expect(page).toHaveURL(new RegExp('note=' + notes[0].id));
      await expect(page.locator('.cm-content')).toContainText('race-open-a.md');
    }
    expect((await page.request.get('/api/notes/' + notes[1].id)).status()).toBe(200);
  });
}

test('Open from a retained note menu returns from trash without losing its draft', async ({
  page,
}) => {
  await expandFolderPath(page, '30-Knowledge/个人知识管理/方法');
  await page.getByRole('button', { name: '入门指南.md', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page).toHaveURL(/note=/);
  const originalUrl = page.url();
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('返回时保留草稿');
  await showMainMenu(page);
  await page.locator('.footer-tools').getByRole('button', { name: '回收站', exact: true }).click();
  await expect(page.locator('.trash-workspace')).toBeVisible();
  await showSidebar(page);
  await page.getByRole('button', { name: '入门指南.md 的更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '打开', exact: true }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('.cm-content')).toContainText('返回时保留草稿');
  expect(page.url()).toBe(originalUrl);
});

test('a queued directory scroll does not dismiss a newly opened menu, but subsequent scrolling does', async ({
  page,
}, info) => {
  const { knowledgeRoot } = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const names = Array.from(
    { length: 40 },
    (_, index) => `queued-scroll-${info.project.name}-${String(index).padStart(2, '0')}.md`,
  );
  try {
    await Promise.all(
      names.map((name) => writeFile(join(knowledgeRoot, '00-Inbox', name), '# Scroll fixture')),
    );
    await page.reload();
    await expandFolderPath(page, '00-Inbox');
    await page.evaluate(
      (label) => {
        const scroller = document.querySelector<HTMLElement>('.tree-scroll')!;
        const button = [...document.querySelectorAll<HTMLButtonElement>('.tree-more')].find(
          (item) => item.getAttribute('aria-label') === label,
        )!;
        scroller.scrollTop = scroller.scrollHeight;
        // The scroll event is delivered after this click, while the item's geometry is unchanged.
        button.click();
      },
      `${names.at(-1)} 的更多操作`,
    );
    const menu = page.getByRole('menu', { name: `${names.at(-1)} 的操作`, exact: true });
    await expect(menu).toBeVisible();
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await expect(menu).toBeVisible();
    await page.locator('.tree-scroll').evaluate((el) => {
      el.scrollTop -= 50;
    });
    await expect(menu).toBeHidden();
  } finally {
    await Promise.all(
      names.map((name) => rm(join(knowledgeRoot, '00-Inbox', name), { force: true })),
    );
  }
});


test('a committed move keeps waiting for its delayed receipt beyond the default request deadline', async ({
  page,
}, info) => {
  // The deliberate 17 s receipt hold is additional to setup and real server work.
  test.setTimeout(90000);
  const { origin, knowledgeRoot } = JSON.parse(await readFile('.local/e2e-config.json', 'utf8'));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const suffix = crypto.randomUUID();
  const originalName = `delayed-receipt-${suffix}.md`;
  const movedName = `delayed-receipt-moved-${suffix}.md`;
  const referenceName = `delayed-receipt-reference-${suffix}.md`;
  const content = '# Delayed receipt target\n\nKeep this content and identity.\n';
  const create = async (fileName: string, noteContent: string) => {
    const response = await page.request.post('/api/notes', {
      headers: { origin, 'x-csrf-token': csrf.token },
      data: { folderPath: '00-Inbox', fileName, content: noteContent, requestId: crypto.randomUUID() },
    });
    expect(response.status()).toBe(201);
    return response.json();
  };
  const target = await create(originalName, content);
  // An incoming link makes the real move journal update more than one document.
  const reference = await create(referenceName, `# Reference\n\n[Target](${originalName})\n`);
  await page.goto('/?note=' + target.id);
  await expect(page.locator('.cm-content')).toContainText('Keep this content and identity.');
  await showSidebar(page);
  await expandFolderPath(page, '00-Inbox');
  await page.getByRole('button', { name: `${originalName} 的更多操作`, exact: true }).click();
  await page.getByRole('menuitem', { name: '重命名或移动', exact: true }).click();
  const dialog = page.locator('.dialog-card').filter({ hasText: '重命名或移动笔记' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: '文件名', exact: true }).fill(movedName);
  const confirm = dialog.getByRole('button', { name: '确认移动', exact: true });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let received!: () => void;
  const receiptReady = new Promise<void>((resolve) => { received = resolve; });
  const routeErrors: unknown[] = [];
  let requests = 0, requestedAt = 0;
  let receipt: any;
  const waitUntil = async (deadline: number) => {
    for (;;) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.ceil(remaining)));
    }
  };
  const releaseReceipt = async () => {
    if (requestedAt) await waitUntil(requestedAt + 17000);
    release();
  };
  await page.route(`**/api/notes/${target.id}/move`, async (route) => {
    requests++;
    requestedAt = performance.now();
    try {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      receipt = await response.json();
      received();
      await gate;
      await route.fulfill({ response });
    } catch (error) {
      routeErrors.push(error);
      received();
    }
  });
  try {
    await confirm.click();
    await receiptReady;
    expect(routeErrors).toEqual([]);
    expect(receipt).toMatchObject({ id: target.id, moved: true, relativePath: `00-Inbox/${movedName}` });
    // The actual server has committed, although its successful response is held.
    await expect(readFile(join(knowledgeRoot, '00-Inbox', originalName), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(knowledgeRoot, '00-Inbox', movedName), 'utf8')).toBe(content);
    expect(await readFile(join(knowledgeRoot, '00-Inbox', referenceName), 'utf8')).toBe(`# Reference\n\n[Target](${movedName})\n`);
    expect(await (await page.request.get('/api/notes/' + target.id)).json()).toMatchObject({ id: target.id, relativePath: `00-Inbox/${movedName}` });
    expect(await (await page.request.get('/api/notes/' + reference.id)).json()).toMatchObject({ id: reference.id, relativePath: `00-Inbox/${referenceName}` });
    // Use native elapsed time: replacing JS timers does not advance AbortSignal.timeout.
    await waitUntil(requestedAt + 16500);
    const pending = {
      elapsedMs: performance.now() - requestedAt,
      confirmDisabled: await confirm.isDisabled(),
      dialogVisible: await dialog.isVisible(),
      alerts: await dialog.getByRole('alert').allTextContents(),
      requests,
      receipt,
    };
    await info.attach('held-move-receipt', { body: JSON.stringify(pending, null, 2), contentType: 'application/json' });
    expect(pending.elapsedMs).toBeGreaterThanOrEqual(16500);
    expect(pending.confirmDisabled).toBe(true);
    expect(pending.dialogVisible).toBe(true);
    expect(pending.alerts).toEqual([]);
    expect(requests).toBe(1);
    await releaseReceipt();
    await expect(page.getByText('笔记已整理，历史和分享链接保持关联', { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp('note=' + target.id));
    expect(await (await page.request.get('/api/notes/' + target.id)).json()).toMatchObject({ id: target.id, relativePath: `00-Inbox/${movedName}` });
    expect(await readFile(join(knowledgeRoot, '00-Inbox', movedName), 'utf8')).toBe(content);
    expect(requests).toBe(1);
  } finally {
    await releaseReceipt();
    await page.unrouteAll({ behavior: 'wait' });
    expect(routeErrors).toEqual([]);
  }
});
