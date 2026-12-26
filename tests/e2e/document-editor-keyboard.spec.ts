import { test, expect } from '../support/browser-test';
import { openDocumentNote, saveDocument } from '../support/document-editor';

const indent = '\u3000\u3000';

test('手输序号可在句点后停留、继续输入小数或按 Tab 留空，保存后仍是正文', async ({
  page,
  context,
}) => {
  await openDocumentNote(page, context, '前文');
  const editor = page.getByRole('textbox', { name: '文档正文', exact: true });
  await editor.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('1.');
  await expect(editor.locator('p').last()).toHaveText('1.');
  await page.keyboard.type('5');
  await expect(editor.locator('p').last()).toHaveText('1.5');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Tab');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('第一项');
  await expect(editor.locator('p').last()).toHaveJSProperty(
    'textContent',
    '1.' + indent + '第一项',
  );
  await saveDocument(page);
  await page.reload();
  await expect(editor.locator('p').last()).toHaveJSProperty(
    'textContent',
    '1.' + indent + '第一项',
  );
});

test('空段落 Tab 缩进，Shift+Tab 退回，缩进后可以继续手输序号', async ({ page, context }) => {
  await openDocumentNote(page, context, '正文');
  const editor = page.getByRole('textbox', { name: '文档正文', exact: true });
  await editor.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const last = editor.locator('p').last();
  await expect(last).toHaveJSProperty('textContent', indent);
  await page.keyboard.press('Shift+Tab');
  await expect(last).toHaveJSProperty('textContent', '');
  await page.keyboard.press('Tab');
  await page.keyboard.type('2. ');
  await page.keyboard.insertText('第二项');
  await saveDocument(page);
  await page.reload();
  await expect(last).toHaveJSProperty('textContent', indent + '2. 第二项');
});

test('有序列表回车续项后可用 Tab 和 Shift+Tab 改变层级', async ({ page, context }) => {
  await openDocumentNote(page, context, '1. 父项');
  const editor = page.getByRole('textbox', { name: '文档正文', exact: true });
  await editor.locator('li p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(editor.locator('ol > li')).toHaveCount(2);
  await page.keyboard.press('Tab');
  await expect(editor.locator('ol ol li')).toHaveCount(1);
  await saveDocument(page);
  await page.reload();
  await editor.locator('ol ol li p').click();
  await page.keyboard.insertText('子项');
  await page.keyboard.press('Shift+Tab');
  await expect(editor.locator(':scope > ol > li')).toHaveCount(2);
  await page.keyboard.press('Tab');
  await saveDocument(page);
  await page.reload();
  await expect(editor.locator('ol ol li')).toHaveText('子项');
});

test('表格内 Tab 仍移动到下一格', async ({ page, context }) => {
  await openDocumentNote(page, context, '| A | B |\n| --- | --- |\n| 甲 | 乙 |');
  const editor = page.getByRole('textbox', { name: '文档正文', exact: true });
  await editor.locator('td p').first().click();
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('新');
  await expect(editor.locator('td').first()).toHaveJSProperty('textContent', '甲');
  await expect(editor.locator('td').last()).toContainText('新');
});
