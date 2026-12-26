import { expect, type Page, type BrowserContext } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { showDocument } from './editor-navigation';
export async function openDocumentNote(
  page: Page,
  context: BrowserContext,
  content = '# 标题\n\n原文段落。\n',
) {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrfResponse = await page.request.get('/api/security/csrf');
  const csrf = await csrfResponse.json();
  const response = await page.request.post('/api/notes', {
    headers: { origin: new URL(csrfResponse.url()).origin, 'x-csrf-token': csrf.token },
    data: { folderPath: '00-Inbox', fileName: `doc-${crypto.randomUUID()}.md`, content },
  });
  expect(response.status()).toBe(201);
  const note = await response.json();
  await page.goto('/?note=' + note.id);
  await showDocument(page);
  return note;
}
export async function saveDocument(page: Page) {
  await page.locator('.toolbar').getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.save-state')).toContainText('已保存');
}

export async function showMoreEditingTools(page: Page) {
  const trigger = page.getByRole('button', { name: '更多编辑工具', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  const panel = page.getByRole('dialog', { name: '更多编辑工具', exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

export async function formatButton(page: Page, name: string) {
  const toolbar = page.getByRole('toolbar', { name: /^(正文格式|Markdown 格式)$/ });
  const options = { name, exact: true } as const;
  const direct = toolbar.getByRole('button', options);
  if (await direct.count()) return direct;
  return (await showMoreEditingTools(page)).getByRole('button', options);
}

export async function insertTable(page: Page, rows = 3, columns = 3) {
  await page
    .getByRole('toolbar', { name: '正文格式', exact: true })
    .getByRole('button', { name: '插入表格', exact: true })
    .click();
  const chooser = page.getByRole('dialog', { name: '插入表格', exact: true });
  await chooser.getByRole('spinbutton', { name: '表格行数', exact: true }).fill(String(rows));
  await chooser.getByRole('spinbutton', { name: '表格列数', exact: true }).fill(String(columns));
  await chooser.getByRole('button', { name: '插入表格', exact: true }).click();
  await expect(chooser).toBeHidden();
}
