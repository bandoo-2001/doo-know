import { fillToDooDate } from '../support/to-doo-ant-controls';
import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';
import { localDate, addDays } from '../../packages/core/to-doo/recurrence';
import { isolateHabitTestReminderOverlays } from '../support/to-doo-habit-fixture';

test.beforeEach(async ({ context }) => {
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
});

test('四个主入口直达，桌面与手机分别固定', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile';
  await page.setViewportSize({ width: mobile ? 320 : 1440, height: 860 });
  await page.goto('/');
  const menu=page.locator(mobile ? '.workspace-tabbar' : '.rail-notes-navigation');
  for (const [name,app] of [['项目空间','projects'],['阅读中心','reading']]) {
    await menu.locator('button[title="'+name+'"]').click();
    await expect(page).toHaveURL(url=>url.searchParams.get('app')===app);
    await expect(page.locator('.studio-head .status')).toHaveText('已同步');
    await expect(page.locator('.studio h1')).toHaveText(name);
    await page.locator('.studio .back-apps').click();
    await expect(page.locator('.notebook-home')).toBeVisible();
  }
  const options=async()=>{
    await menu.getByRole('button',{name:mobile?'更多导航':'更多',exact:true}).click();
    if(mobile) await page.getByRole('button',{name:'导航设置',exact:true}).click();
    return page.locator('.navigation-tools');
  };
  const tools=await options();
  await tools.getByRole('button',{name:mobile?'知识图谱':'固定知识图谱',exact:true}).click();
  await expect(tools.getByRole('button',{name:mobile?'知识图谱':'取消固定知识图谱',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.reload();
  await expect(menu.getByRole('button',{name:'知识图谱',exact:true})).toBeVisible();
  if (mobile) {
    await options();
    await tools.getByRole('button',{name:'项目空间',exact:true}).click();
    await expect(menu.getByRole('button',{name:'项目空间',exact:true})).toBeVisible();
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});

test('多笔记溢出时保持当前标签可见，横滚和关闭不改变编辑内容', async ({ page, baseURL }, info) => {
  test.setTimeout(90000);
  const mobile = info.project.name === 'mobile';
  await page.setViewportSize({ width: mobile ? 320 : 1024, height: 820 });
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const suffix = crypto.randomUUID().slice(0, 8);
  const labels = ['项目规划', '学习资料', '年度工作复盘', '需求分析', '文档中心', '阅读摘录'];
  for (const label of labels) {
    const fileName = label + '-资料整理与后续行动清单-' + suffix + '.md';
    const result = await page.request.post('/api/notes', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf.token },
      data: { folderPath: '00-Inbox', fileName, content: '# ' + label },
    });
    expect(result.status()).toBe(201);
    await page.goto('/?note=' + (await result.json()).id);
    await expect(page.locator('.note-header h1')).toContainText(label);
  }
  const nav = page.getByRole('navigation', { name: '笔记标签页' });
  const active = nav.locator('[aria-current="page"]');
  await expect(active).toHaveAttribute('title', /00-Inbox\/阅读摘录.+\.md/);
  await expect(active).not.toContainText('.md');
  await expect(active).toBeInViewport({ ratio: 0.98 });
  const start = nav.getByRole('button', { name: '向左滚动标签' });
  const end = nav.getByRole('button', { name: '向右滚动标签' });
  await expect(start).toBeEnabled();
  await start.click();
  await expect(end).toBeEnabled();
  await expect(page.locator('.note-header h1')).toContainText('阅读摘录');
  await end.click();
  await expect(active).toBeInViewport({ ratio: 0.98 });
  await nav.locator('.current').getByRole('button', { name: '关闭标签' }).click();
  await expect(page.locator('.note-header h1')).toContainText('文档中心');
  await expect(active).toBeInViewport({ ratio: 0.98 });
});

test('单条习惯充分利用容器宽度，切换日期和浏览历史时不写入记录', async ({
  page,
  context,
  baseURL,
}, info) => {
  await isolateHabitTestReminderOverlays(context);
  const mobile = info.project.name === 'mobile';
  await page.setViewportSize({ width: mobile ? 320 : 1920, height: 920 });
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  const data = await (await page.request.get('/api/to-doo/state?limit=200')).json();
  const timeZone = data.settings.timeZone;
  const today = localDate(new Date(data.now), timeZone);
  const previous = addDays(today, -7);
  const name = '定量阅读 ' + crypto.randomUUID().slice(0, 6);
  const save = async (kind: string, entity: Record<string, unknown>) => {
    const result = await page.request.post('/api/to-doo/commands', {
      headers: { origin: baseURL!, 'x-csrf-token': csrf.token },
      data: { requestId: crypto.randomUUID(), action: 'save_entity', payload: { kind, entity } },
    });
    expect(result.ok(), await result.text()).toBe(true);
    return (await result.json()).ids[0];
  };
  const listId = await save('list', { name, kind: 'list' });
  await save('habit', {
    name,
    listId,
    startDate: addDays(today, -20),
    timeZone,
    goalMode: 'quantity',
    target: 20,
    unit: '页',
    reminders: [],
  });
  await page.goto('/?view=apps&app=to-doo&appSection=habits&appPage=today&list=' + listId);
  const cards = page.locator('.todo-habit-cards');
  await expect(cards).toHaveAttribute('aria-busy', 'false');
  const row = cards.getByRole('article');
  await expect(row).toHaveCount(1);
  expect((await row.boundingBox())!.width).toBeGreaterThanOrEqual(
    (await cards.boundingBox())!.width - 2,
  );
  const week = page.getByRole('region', { name: '按日期查看习惯' });
  await expect(week.locator('.todo-habit-week-days button')).toHaveCount(7);
  let writes = 0;
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      r.url().endsWith('/api/to-doo/commands') &&
      r.postDataJSON()?.action === 'checkin_habit'
    )
      writes++;
  });
  await page.locator('.todo-habit-date-browser summary').click();
  const picker = page.getByLabel('选择习惯日期');
  await fillToDooDate(picker, previous);
  await expect(week.locator('[aria-pressed=true]')).toHaveAttribute(
    'aria-label',
    '查看 ' + previous + ' 的习惯',
  );
  await expect(week.getByRole('button', { name: '查看下一周习惯' })).toBeEnabled();
  await expect(cards).toHaveAttribute('aria-busy', 'false');
  const tabs = page.getByLabel('习惯视图', { exact: true });
  await tabs.getByText('历史', { exact: true }).click();
  await page.getByRole('button', { name: '上一周', exact: true }).click();
  await tabs.getByText('今天', { exact: true }).click();
  await expect(week.locator('[aria-pressed=true]')).toHaveAttribute(
    'aria-label',
    '查看 ' + previous + ' 的习惯',
  );
  await page.getByRole('button', { name: '回到今天', exact: true }).click();
  await expect(week.locator('[aria-pressed=true]')).toHaveAttribute('aria-current', 'date');
  expect(writes).toBe(0);
  expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  ).toBeLessThanOrEqual(1);
});
