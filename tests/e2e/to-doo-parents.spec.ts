import { test, expect } from '../support/browser-test';
import { readFile } from 'node:fs/promises';
test('completing the last native child closes the day and reopening keeps other children done', async ({
  page,
  context,
}) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const send = async (action: string, payload: unknown) => {
    const r = await page.request.post('/api/to-doo/commands', {
      headers: { origin: String(test.info().project.use.baseURL), 'x-csrf-token': csrf.token },
      data: { requestId: crypto.randomUUID(), action, payload },
    });
    expect(r.ok()).toBeTruthy();
    return (await r.json()).ids[0];
  };
  const listId = await send('save_entity', {
    kind: 'list',
    entity: { name: '备考日', autoCompleteParents: true },
  });
  const id = await send('create_task', { title: '今日计划', listId });
  for (const title of ['3.1　操作系统', '专项练习', '今日复盘'])
    await send('create_task', { title, listId, parentTaskId: id });
  await page.goto(
    '/?view=apps&app=to-doo&appSection=tasks&taskFilter=all&list=' + listId + '&task=' + id,
  );
  const panel = page.locator('.todo-primary-children');
  await expect(panel).toContainText('0/3');
  const boxes = panel.locator('input[type=checkbox]');
  await expect(boxes).toHaveCount(3);
  const statuses = async () => {
    const r = await (
      await page.request.get('/api/to-doo/state?taskIds=' + id + '&includeTree=true')
    ).json();
    return [
      r.occurrences.find((o: any) => o.taskId === id)?.status,
      r.occurrences.filter((o: any) => o.taskId !== id && o.status === 'done').length,
    ];
  };
  for (let i = 0; i < 3; i++) {
    await boxes.nth(i).click();
    await expect.poll(statuses).toEqual([i === 2 ? 'done' : 'todo', i + 1]);
    await expect(panel).toContainText(i + 1 + '/3');
  }
  await boxes.first().click();
  await expect.poll(statuses).toEqual(['todo', 2]);
  await expect(panel).toContainText('2/3');
});
