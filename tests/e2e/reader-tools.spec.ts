import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test('visitor can adjust reading size, compare edits and export without saving', async ({
  page,
  context,
  browser,
}, info) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const origin = String(info.project.use.baseURL);
  const headers = { origin, 'x-csrf-token': csrf.token };
  const content = '# 阅读工具\n\n原文内容';
  const created = await page.request.post('/api/notes', {
    headers,
    data: { folderPath: '00-Inbox', fileName: crypto.randomUUID() + '.md', content },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const share = await page.request.post('/api/notes/' + id + '/share', {
    headers,
    data: { permission: 'edit', expiresAt: null },
  });
  expect(share.ok()).toBe(true);
  const guest = await browser.newPage();
  try {
    await guest.goto(origin + (await share.json()).url);
    await guest.getByRole('button', { name: '增大字号' }).click();
    await expect(guest.locator('article .markdown').first()).toHaveCSS('font-size', '18px');
    await guest.getByRole('button', { name: '编辑笔记' }).click();
    await guest.getByRole('button', { name: 'Markdown 源码', exact: true }).click();
    await guest.locator('.cm-content').fill('# 阅读工具\n\n草稿内容');
    await guest.getByRole('button', { name: '核对修改' }).click();
    await expect(guest.locator('.compare')).toContainText('草稿内容');
    await expect(guest.locator('.compare')).toContainText('原文内容');
    const download = guest.waitForEvent('download');
    await guest.getByRole('button', { name: '下载草稿' }).click();
    expect(await readFile(await (await download).path(), 'utf8')).toContain('草稿内容');
    expect((await (await page.request.get('/api/notes/' + id)).json()).content).toBe(content);
  } finally {
    await guest.close();
  }
});
