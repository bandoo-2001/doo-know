import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { showSidebar, closeSidebar } from '../support/settings-navigation';
import { testPassword } from '../support/credentials';

test('retrying a failed session check does not resubmit login credentials', async ({ page }) => {
  let attempts = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/auth/sign-in/username') attempts++;
  });
  await page.goto('/');
  const user = page.getByLabel('用户名', { exact: true });
  const password = page.getByLabel('密码', { exact: true });
  await user.fill(' owner ');
  await page.getByRole('button', { name: '显示密码' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: '隐藏密码' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await password.fill(testPassword);
  await page.route('**/api/auth/get-session', (route) => route.abort(), { times: 1 });
  await password.press('Enter');
  await expect(page.getByRole('alert')).toContainText('暂时无法确认会话');
  await expect(password).toHaveValue('');
  await page.getByRole('button', { name: '重新确认登录状态' }).click();
  await expect(page.getByRole('heading', { name: '我的知识库' })).toBeVisible();
  expect(attempts).toBe(1);
});

test.describe('notebook navigation', () => {
  test.beforeEach(async ({ context }) => {
    await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  });

  test('the home page uses only tree metadata, opens real notes and keeps favorites in sync', async ({
    page,
    baseURL,
  }, info) => {
    const csrf = await (await page.request.get('/api/security/csrf')).json();
    const name = '笔记首页-' + crypto.randomUUID() + '.md';
    const reply = await page.request.post('/api/notes', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf.token },
      data: {
        folderPath: '00-Inbox',
        fileName: name,
        content: '# 继续记录\n\n笔记首页测试。',
        requestId: crypto.randomUUID(),
      },
    });
    expect(reply.status()).toBe(201);
    const note = await reply.json();
    let reads = 0;
    page.on('request', (request) => {
      if (/^\/api\/(notes\/|collections)/.test(new URL(request.url()).pathname)) reads++;
    });
    await page.goto('/');
    const home = page.locator('.notebook-home');
    const open = home.getByRole('button', { name: '打开笔记 00-Inbox/' + name });
    await expect(open).toBeInViewport();
    expect(reads).toBe(0);
    if (info.project.name === 'mobile') {
      await expect(page.locator('.drawer-scrim')).toHaveCount(0);
      await expect(page.locator('.sidebar')).toHaveJSProperty('inert', true);
    }
    await home.getByRole('button', { name: '收藏 ' + name, exact: true }).click();
    await expect(home.getByRole('button', { name: '取消收藏 ' + name })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await home.getByRole('button', { name: '我的收藏' }).click();
    await open.click();
    await expect(page).toHaveURL(new RegExp('note=' + note.id));
    await expect(
      page.locator('.note-header').getByRole('button', { name: '取消收藏', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '返回笔记本' }).click();
    await home.getByRole('button', { name: '取消收藏 ' + name }).click();
    await expect(home.getByRole('button', { name: '收藏 ' + name, exact: true })).toBeEnabled();
    await home.getByRole('button', { name: '我的收藏' }).click();
    await expect(open).toHaveCount(0);
    await home.getByRole('button', { name: '查看全部收藏笔记' }).click();
    await expect(page).toHaveURL(/view=favorites/);
  });

  test('keyboard search preserves draft and editor shortcuts, and ignores composing Enter', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '快速记录', exact: true }).click();
    const editor = page.getByRole('textbox', { name: '文档正文', exact: true });
    await expect(editor).toBeEditable();
    await editor.click();
    await page.keyboard.insertText('只保留在草稿中');
    await page.keyboard.press('ControlOrMeta+Shift+f');
    const search = page.getByRole('textbox', { name: '搜索笔记与目录' });
    await expect(search).toBeFocused();
    await expect(page.locator('.editor-search')).toHaveCount(0);
    await search.fill('入门指南');
    const row = page.locator('.search-result').first();
    await expect(row).toContainText('入门指南');
    await search.dispatchEvent('keydown', { isComposing: true, key: 'Enter', bubbles: true });
    await expect(page.getByText('当前笔记尚未保存', { exact: true })).toHaveCount(0);
    await search.press('ArrowDown');
    await expect(row).toBeFocused();
    await row.press('Escape');
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('入门指南');
    await search.press('Enter');
    await expect(page.getByText('当前笔记尚未保存', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toContainText('只保留在草稿中');
    await search.press('Escape');
    await expect(search).toHaveValue('');
    await search.press('Escape');
    await expect(page.locator('.global-search-trigger')).toBeFocused();
    await closeSidebar(page);
    await editor.click();
    await page.keyboard.press('ControlOrMeta+f');
    await expect(page.getByLabel('查找内容', { exact: true })).toBeFocused();
  });

  test('a new search starts at the top and clearing it restores the directory scroll position', async ({
    page,
  }) => {
    await page.route('**/api/tree', (route) =>
      route.fulfill({
        json: Array.from({ length: 100 }, (_, i) => ({
          type: 'note',
          path: '条目' + i + '.md',
          name: '条目' + i + '.md',
          id: 'note-' + i,
        })),
      }),
    );
    await page.goto('/');
    await showSidebar(page);
    const tree = page.locator('.tree-scroll');
    await expect(tree.locator('.tree-row')).toHaveCount(100);
    await tree.evaluate((el) => (el.scrollTop = 1200));
    await page.keyboard.press('ControlOrMeta+Shift+f');
    const input = page.getByRole('textbox', { name: '搜索笔记与目录', exact: true });
    await input.fill('条目');
    await expect(tree.locator('.search-result').first()).toBeInViewport();
    await tree.evaluate((el) => (el.scrollTop = 640));
    await input.fill('条目9');
    await expect(tree.locator('.search-result').first()).toBeInViewport();
    await input.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(tree.locator('.search-result').nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await input.press('Escape');
    await expect(tree.locator('.tree-row')).toHaveCount(100);
    await expect.poll(() => tree.evaluate((el) => el.scrollTop)).toBe(1200);
  });

  test('folder filters stay local and reset after following a parent breadcrumb', async ({
    page,
  }) => {
    await page.goto('/?folder=' + encodeURIComponent('30-Knowledge/个人知识管理/方法'));
    const view = page.locator('.folder-view');
    const trigger = view.getByRole('button', { name: '筛选文件名' });
    await expect(view.getByText('入门指南.md', { exact: true })).toBeVisible();
    if (await trigger.isVisible()) await trigger.click();
    const input = view.getByLabel('筛选当前文件夹');
    await input.fill('不存在的文件');
    await expect(view.getByText('当前文件夹没有匹配项')).toBeVisible();
    await view.getByRole('button', { name: '显示全部内容' }).click();
    await input.fill('指南.MD');
    await expect(view.locator('.folder-entry-open')).toHaveText(['入门指南.md']);
    await input.press('Escape');
    await expect(input).toHaveValue('');
    await view.getByRole('button', { name: '打开目录 30-Knowledge/个人知识管理' }).click();
    await expect(view.getByRole('heading', { name: '个人知识管理', exact: true })).toBeVisible();
    await expect(view.locator('.folder-entry-open').filter({ hasText: '方法' })).toBeVisible();
    await view.getByRole('button', { name: '返回笔记本' }).click();
    await expect(page.locator('.notebook-home')).toBeVisible();
  });

  test('a narrow empty library offers a first note and reachable search in both themes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.route('**/api/tree', (route) => route.fulfill({ json: [] }));
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '写下第一篇笔记' })).toBeVisible();
    const trigger = page.getByRole('button', { name: '搜索知识库', exact: true });
    await trigger.click();
    const search = page.getByRole('combobox', { name: '统一搜索', exact: true });
    await expect(search).toBeFocused();
    await search.fill('   ');
    await expect(page.locator('.search-options')).toHaveCount(0);
    await search.press('Escape');
    await expect(trigger).toBeFocused();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(async (theme) => {
        const path = '/preferences.ts';
        (await import(path)).setEditorPreferences({ theme });
      }, theme);
      const home = page.locator('.workspace-empty');
      await expect.poll(() => home.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(home.getByRole('button', { name: '导入 Markdown' })).toBeInViewport();
    }
    await page.getByRole('button', { name: '创建第一篇笔记' }).click();
    await expect(page.getByRole('dialog', { name: '新建笔记' })).toBeVisible();
  });
});

test('collection layout switches keep the visible note and independent positions', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const items = Array.from({ length: 80 }, (_, i) => ({
    id: 'item' + i,
    path: '00-Inbox/示例' + i + '.md',
    name: '示例' + i + '.md',
    title: '示例' + i,
    summary: '列表切换时保留位置',
    summaryState: 'ready',
    updatedAt: new Date().toISOString(),
    favorite: true,
  }));
  await page.route('**/api/collections?*', (route) =>
    route.fulfill({
      json: {
        items,
        version: 'stable',
        total: items.length,
        nextCursor: null,
      },
    }),
  );
  await page.route('**/api/collections/status?*', (route) =>
    route.fulfill({ json: { version: 'stable', total: items.length } }),
  );
  await page.goto('/?view=recent');
  const list = page.locator('.collection-scroll');
  await expect(list.locator('.collection-card').first()).toBeVisible();
  await list.evaluate((el) => (el.scrollTop = 830));
  const visible = () =>
    list.locator('.collection-card').evaluateAll((els) => {
      const top = els[0]?.closest('.collection-scroll')!.getBoundingClientRect().top;
      return els
        .find((el) => el.getBoundingClientRect().bottom > top)
        ?.getAttribute('aria-posinset');
    });
  await expect.poll(visible).not.toBe('1');
  const position = await visible();
  await page.getByRole('button', { name: '切换为列表视图' }).click();
  await expect.poll(visible).toBe(position);
  await expect(page.locator('.collection-list')).toBeVisible();
  const nav = page.locator('.workspace-tabbar:visible, .workspace-footer:visible');
  await nav.getByRole('button', { name: '收藏', exact: true }).click();
  await expect(page.getByRole('list', { name: '收藏笔记卡片' })).toBeVisible();
  await nav.getByRole('button', { name: '最近', exact: true }).click();
  await expect(page.getByRole('button', { name: '切换为卡片视图' })).toBeVisible();
  await expect.poll(visible).toBe(position);
});
