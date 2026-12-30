import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { switchStudio } from '../support/studio-navigation';

test('项目资料返回原项目，历史前进后退可恢复选择，快捷操作优先于同名笔记', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const headers = { origin: baseURL!, 'x-csrf-token': csrf.token };
  const name = '项目空间-' + randomUUID().slice(0, 8);
  const created = await page.request.post('/api/notes', {
    headers,
    data: {
      folderPath: '00-Inbox',
      fileName: name + '.md',
      content: '# ' + name + '\n\n- [ ] 核对计划\n',
      requestId: randomUUID(),
    },
  });
  expect(created.ok()).toBe(true);
  const note = await created.json();
  const state = await (await page.request.get('/api/studio')).json();
  const project = randomUUID();
  const other = randomUUID();
  state.data.projects.push(
    { id: project, name, notes: [note.id], files: [], tasks: [], journal: [] },
    { id: other, name: name + '二', notes: [], files: [], tasks: [], journal: [] },
  );
  expect((await page.request.put('/api/studio', { headers, data: state })).ok()).toBe(true);
  await page.goto('/');
  await expect(page.locator('.notebook-home')).toBeVisible();
  const area = await switchStudio(page, '项目空间');
  const selector = area.getByLabel('项目', { exact: true });
  await selector.selectOption(other);
  await expect(page).toHaveURL((url) => url.searchParams.get('project') === other);
  await selector.selectOption(project);
  await expect(page).toHaveURL((url) => url.searchParams.get('project') === project);
  await area.locator('.project-lanes button.item').filter({ hasText: name }).first().click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('note') === note.id && !url.searchParams.has('project'),
  );
  await page.goBack();
  await expect(selector).toHaveValue(project);
  await page.goBack();
  await expect(selector).toHaveValue(other);
  await page.goForward();
  await expect(selector).toHaveValue(project);
  await page.reload();
  await expect(selector).toHaveValue(project);
  await area.locator('.back-apps').click();
  await expect(page.locator('.notebook-home')).toBeVisible();
  await page
    .locator(':is(.workspace-tabbar,.workspace-footer) button[title="项目空间"]:visible')
    .first()
    .click();
  await expect(selector).toHaveValue(project);
});
