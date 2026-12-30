import { readFile } from 'node:fs/promises';
import type { Locator } from '@playwright/test';
import { test, expect } from '../support/browser-test';
import { openToDooDirectory } from '../support/to-doo-navigation';

test('list drag reorders, nests a branch, rejects cycles and returns it to the root', async ({
  page,
  context,
  isMobile,
}, info) => {
  test.setTimeout(90000);
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const id = crypto.randomUUID();
  const data = [
    { id: 'a' + id, name: '工作' },
    { id: 'b' + id, name: '学习' },
    { id: 'c' + id, name: '生活' },
    { id: 'd' + id, name: '阅读', parentId: 'b' + id },
  ];
  const created = await page.request.post('/api/to-doo/commands', {
    headers: { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token },
    data: {
      requestId: crypto.randomUUID(),
      action: 'import_entities',
      payload: {
        entities: data.map((entity) => ({ kind: 'list', entity: { ...entity, orderKey: '0000' } })),
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  await page.goto('/?view=apps&app=to-doo&appSection=tasks&taskFilter=all');
  const nav = await openToDooDirectory(page);
  const row = (name: string) => nav.locator('[data-list-id="' + name + id + '"]');
  const order = () =>
    nav
      .locator('[data-list-id$="' + id + '"]')
      .evaluateAll((nodes) => nodes.map((el) => el.getAttribute('data-list-id')![0]).join(''));
  await expect.poll(order).toEqual('abdc');
  const startUrl = page.url();
  let writes = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/to-doo/commands')) writes++;
  });
  if (!isMobile) {
    for (const part of ['.todo-nav-list-select', '.todo-nav-list-more', '.todo-nav-list-toggle']) {
      await row('b').locator(part).hover();
      await expect(row('b').locator(part)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(row('b')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    }
  }
  async function drag(from: Locator, to: Locator, ratio: number) {
    const handle = from.locator(isMobile ? '.todo-list-icon' : '.todo-nav-list-name');
    await handle.click({ trial: true });
    const a = (await handle.boundingBox())!,
      b = (await to.boundingBox())!;
    const x = a.x + a.width / 2,
      y = a.y + a.height / 2;
    const tx = b.x + b.width / 2,
      ty = b.y + b.height * ratio;
    if (isMobile) {
      const client = await context.newCDPSession(page);
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      });
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: tx, y: ty }],
      });
      return async () => {
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await client.detach();
      };
    }
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(tx, ty, { steps: 5 });
    return () => page.mouse.up();
  }
  const reorder = await drag(row('a'), row('b'), 0.94);
  await expect(row('b')).toHaveAttribute('data-list-drop', 'after');
  await reorder();
  await expect.poll(order).toEqual('bdac');
  const nest = await drag(row('b'), row('a'), 0.5);
  await expect(row('a')).toHaveAttribute('data-list-drop', 'inside');
  await page.screenshot({
    path: info.outputPath('nest.png'),
    animations: 'disabled',
    scale: 'css',
  });
  await nest();
  const depth = (name: string) =>
    row(name).evaluate((el) => el.style.getPropertyValue('--todo-list-depth'));
  await expect.poll(() => depth('d')).toBe('2');
  expect(page.url()).toBe(startUrl);
  await page.reload();
  await openToDooDirectory(page);
  await expect.poll(() => depth('d')).toBe('2');
  const invalid = await drag(row('a'), row('d'), 0.5);
  await expect(page.locator('.todo-list-drag-hint')).toContainText('不能移入自己的子清单');
  await invalid();
  const cancel = await drag(row('b'), row('c'), 0.5);
  await page.keyboard.press('Escape');
  await cancel();
  await expect(page.locator('.todo-list-drag-hint')).toBeHidden();
  expect(writes).toBe(2);
  const root = await drag(
    row('b'),
    nav.locator('.todo-navigation-lists .todo-nav-section-heading'),
    0.5,
  );
  await expect(page.locator('.todo-list-drag-hint')).toContainText('移到顶层');
  await root();
  await expect.poll(order).toBe('acbd');
  await expect.poll(() => depth('d')).toBe('1');
  // Returning a branch appends it after *all* roots, including earlier tests' lists.
  // Verify the real adjacent swap and keep the descendant with its parent.
  const roots = () => nav.locator('.todo-nav-list-row').evaluateAll((rows) =>
    rows.filter((row) => (row as HTMLElement).style.getPropertyValue('--todo-list-depth') === '0')
      .map((row) => row.getAttribute('data-list-id')),
  );
  const expected = await roots();
  const index = expected.indexOf('b' + id);
  expect(index).toBeGreaterThan(0);
  [expected[index - 1], expected[index]] = [expected[index], expected[index - 1]];
  await row('b').locator('.todo-nav-list-select').press('Alt+ArrowUp');
  await expect.poll(roots).toEqual(expected);
  await page.reload();
  await openToDooDirectory(page);
  await expect.poll(roots).toEqual(expected);
  await expect.poll(() => depth('d')).toBe('1');
  await expect(nav.locator('[data-list-id="b' + id + '"] + [data-list-id="d' + id + '"]')).toHaveCount(1);
  expect(writes).toBe(4);
});
