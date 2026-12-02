import { readFile } from 'node:fs/promises';
import { expect, test } from '../support/browser-test';
import { openToDooDirectory } from '../support/to-doo-navigation';

test('right-clicking a list opens its actions without selecting it', async ({ context, page }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
  const name = '右键测试清单';
  let nav = await openToDooDirectory(page);
  await nav.locator('button[aria-label="新建清单"]').click();
  const create = page.getByRole('dialog', { name: '新建清单', exact: true });
  await create.getByLabel('清单名称').fill(name);
  await create.getByRole('button', { name: '保存', exact: true }).click();
  await expect(create).toBeHidden();

  nav = await openToDooDirectory(page);
  let row = nav.getByRole('button', { name, exact: true });
  const currentUrl = page.url();
  await row.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: name + '清单操作' });
  await expect(menu).toBeVisible();
  expect(page.url()).toBe(currentUrl);
  await menu.getByRole('menuitem', { name: '编辑清单', exact: true }).click();
  const edit = page.getByRole('dialog', { name: '编辑清单', exact: true });
  await expect(edit.getByLabel('清单名称')).toHaveValue(name);
  await edit.getByRole('button', { name: '关闭编辑' }).click();
  await expect(edit).toBeHidden();

  nav = await openToDooDirectory(page);
  row = nav.getByRole('button', { name, exact: true });
  const parentId = await row.locator('..').getAttribute('data-list-id');
  expect(parentId).toBeTruthy();
  await row.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '新建子清单', exact: true }).click();
  await expect(create.getByRole('combobox', { name: '上级清单', exact: true })).toBeVisible();
  await expect(create.getByText(name, { exact: true })).toBeVisible();
  await create.getByLabel('清单名称').fill('右键测试子清单');
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith('/api/to-doo/commands'),
  );
  await create.getByRole('button', { name: '保存', exact: true }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON().payload.entity.parentId).toBe(parentId);
  await expect(create).toBeHidden();
});
