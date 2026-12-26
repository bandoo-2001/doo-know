import { test, expect } from '../support/browser-test';
import { testPassword } from '../support/credentials';

test('another tab signs out only after warning and the offline editor can recover its encrypted changes', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(75000);
  const origin = new URL(baseURL!).origin;
  const password = 'temporary-offline-e2e';
  const draft = '仅在离线标签页输入的记录';
  const key = 'dooknow.offline.v1';
  // A new login here keeps the reusable fixture session intact for subsequent tests.
  async function login() {
    const session = await context.request.post('/api/auth/sign-in/username', {
      headers: { origin },
      data: { username: 'owner', password: testPassword },
    });
    expect(session.status()).toBe(200);
  }
  async function openOffline() {
    await page.goto('/?view=apps');
    await page.getByRole('button', { name: /个人工作台 · 项目空间/ }).click();
    await page.locator('.studio').getByRole('button', { name: '离线笔记', exact: true }).click();
  }
  const pane = page.locator('.offline-notes');
  async function unlock(button: string) {
    await pane.getByPlaceholder(/独立离线口令/).fill(password);
    await pane.getByRole('button', { name: button, exact: true }).click();
  }
  await login();
  const csrf = (await (await context.request.get('/api/security/csrf')).json()).token;
  const created = await context.request.post('/api/notes', {
    headers: { origin, 'x-csrf-token': csrf },
    data: {
      folderPath: '00-Inbox',
      fileName: crypto.randomUUID() + '.md',
      content: '原文保持未变',
      requestId: crypto.randomUUID(),
    },
  });
  expect(created.status()).toBe(201);
  const note = await created.json();
  await openOffline();
  await unlock('创建离线笔记区');
  await pane.getByLabel('选取离线笔记').selectOption({ value: note.id });
  await pane.getByRole('button', { name: '下载所选笔记' }).click();
  await expect(pane.getByText('已加密保存到本机', { exact: true })).toBeVisible();
  await pane.locator('summary').first().click();
  await pane.locator('textarea').fill(draft);
  const account = await context.newPage();
  await account.goto('/?view=settings&section=account');
  const logout = account.getByRole('button', { name: '退出当前设备', exact: true });
  const dialogs: string[] = [];
  account.on('dialog', async (dialog) => {
    dialogs.push(dialog.message());
    if (dialogs.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await logout.click();
  expect(dialogs[0]).toContain('其他页面有尚未保存的离线输入');
  await expect(pane.locator('textarea')).toHaveValue(draft);
  expect(await page.evaluate((key) => localStorage.getItem(key) !== null, key)).toBe(true);
  const signOut = account.waitForResponse((r) => r.url().endsWith('/api/auth/sign-out'));
  await logout.click();
  expect((await signOut).ok()).toBe(true);
  expect(dialogs).toHaveLength(2);
  await page.waitForFunction(
    (key) => localStorage.getItem(key) === null && !!sessionStorage.getItem(key + '.interrupted'),
    key,
  );
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key + '.interrupted'), key),
  ).not.toContain(draft);
  await expect(pane.locator('textarea')).toHaveCount(0);
  await login();
  await openOffline();
  await unlock('取回临时修改');
  await pane.locator('summary').first().click();
  await expect(pane.locator('textarea')).toHaveValue(draft);
  await pane.getByRole('button', { name: '本机保存', exact: true }).click();
  await expect(pane.getByText('已加密保存到本机', { exact: true })).toBeVisible();
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key + '.interrupted'), key),
  ).toBeNull();
  expect((await (await page.request.get('/api/notes/' + note.id)).json()).content).toBe(
    '原文保持未变',
  );
});
