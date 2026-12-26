import { renderSharePage } from '../../apps/server/share-page';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test('lets a guest retry a temporary share read failure without treating the link as revoked', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  const created = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: `分享读取重试-${test.info().project.name}-${Date.now()}.md`,
      content: '# 周末阅读记录\n\n暂时失败后仍然能够打开同一篇分享笔记。',
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const note = await created.json();
  const shared = await page.request.post(`/api/notes/${note.id}/share`, { headers });
  expect(shared.ok()).toBe(true);
  const share = await shared.json();
  await context.clearCookies();
  // Simulate a server read failure, then exercise the real retry API.
  await page.route('**' + share.url, async (route) => {
    const shell = await page.request.get('/');
    await route.fulfill({
      status: 503,
      contentType: 'text/html',
      body: renderSharePage(await shell.text(), { kind: 'error' }, false),
    });
  });
  let attempts = 0;
  await page.route(`**/api/public/shares/${share.token}`, async (route) => {
    attempts++;
    await route.continue();
  });
  await page.goto(share.url);
  await expect(
    page.getByRole('heading', { name: '暂时无法读取分享笔记', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: '分享不存在或已取消', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: '重新加载', exact: true }).click();
  await expect(page.locator('.reader-title')).toHaveText('周末阅读记录');
  await expect(page.locator('.markdown')).toContainText('同一篇分享笔记');
  expect(attempts).toBe(1);
});

test('explains a missing share link separately from a temporary read failure', async ({ page }) => {
  await page.goto('/s/' + 'x'.repeat(43));
  await expect(
    page.getByRole('heading', { name: '分享不存在或已取消', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('请向笔记主人获取有效链接。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新加载', exact: true })).toHaveCount(0);
});

test('keeps the current shared fragment readable when the next fragment fails and can be retried', async ({
  page,
}) => {
  const token = 'y'.repeat(43);
  // The fixture has no real token. Serve the unseeded shell for the client fallback.
  await page.route('**/s/' + token, async (route) =>
    route.fulfill({ response: await page.request.get('/') }),
  );
  await page.route(`**/api/public/shares/${token}/meta`, (route) =>
    route.fulfill({ json: { editorMode: 'large', readState: 'ready', title: '项目阅读片段' } }),
  );
  let nextAttempts = 0;
  await page.route(`**/api/public/shares/${token}/read`, async (route) => {
    const cursor = route.request().postDataJSON().cursor;
    if (cursor && ++nextAttempts === 1) {
      await route.fulfill({ status: 503, json: { error: 'TEMPORARY_READ_FAILURE' } });
      return;
    }
    await route.fulfill({
      json: {
        kind: 'ready',
        data: {
          content: cursor
            ? '## 第二片段\n\n继续阅读后续的项目记录。'
            : '# 项目阅读片段\n\n当前片段应当保留。',
          modifiedAt: '1000000000',
          ...(cursor ? {} : { nextCursor: 'fixture-next-page' }),
        },
      },
    });
  });
  await page.goto('/s/' + token);
  await expect(page.locator('.markdown')).toContainText('当前片段应当保留');
  await page.getByRole('button', { name: '下一片段', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('下一片段读取失败');
  await expect(page.locator('.markdown')).toContainText('当前片段应当保留');
  await expect(page.getByRole('heading', { name: '分享不存在或已取消', exact: true })).toHaveCount(
    0,
  );
  await page.getByRole('button', { name: '下一片段', exact: true }).click();
  await expect(page.locator('.markdown')).toContainText('继续阅读后续的项目记录');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(nextAttempts).toBe(2);
});

test('分享正文可在禁用脚本时阅读，Vue 接管时不重复请求', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  const created = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: `SSR-${crypto.randomUUID()}.md`,
      content: '# 访客阅读\n\n## 会议\n\n**服务端正文**',
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const note = await created.json();
  const share = await (await page.request.post(`/api/notes/${note.id}/share`, { headers })).json();
  const guest = await browser.newPage({ javaScriptEnabled: false, baseURL });
  try {
    await guest.goto(share.url);
    await expect(guest).toHaveTitle('访客阅读 · DooKnow 分享');
    await expect(guest.locator('.reader-title')).toHaveText('访客阅读');
    await expect(guest.locator('.markdown strong')).toHaveText('服务端正文');
    await expect(guest.locator('.reader-toc a')).toHaveAttribute('href', '#heading-1');
  } finally {
    await guest.close();
  }
  await context.clearCookies();
  const reads: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/public/shares/')) reads.push(req.url());
  });
  await page.goto(share.url);
  await expect(page.locator('#app .markdown strong')).toHaveText('服务端正文');
  await expect(page.locator('.reader-title')).toHaveCount(1);
  expect(reads).toEqual([]);
});
