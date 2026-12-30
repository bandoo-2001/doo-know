import { readFile } from 'node:fs/promises';
import { test, expect } from '../support/browser-test';

test('calendar uses the title row and the task reader scrolls long descriptions in one pane', async ({
  page,
  context,
  isMobile,
}, info) => {
  test.setTimeout(90000);
  await context.addCookies(JSON.parse(await readFile('.local/e2e-cookies.json', 'utf8')));
  const csrf = await (await page.request.get('/api/security/csrf')).json();
  async function seed(action: string, payload: Record<string, unknown>) {
    const response = await page.request.post('/api/to-doo/commands', {
      headers: { origin: String(info.project.use.baseURL), 'x-csrf-token': csrf.token },
      data: { action, payload, requestId: crypto.randomUUID() },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).ids[0] as string;
  }
  await seed('save_entity', {
    kind: 'habit',
    entity: {
      name: '每日阅读',
      unit: '页',
      target: 5,
      frequency: 'daily',
      startDate: '2026-12-01',
    },
  });
  const description = Array.from(
    { length: 30 },
    (_, i) => '章节 ' + (i + 1) + '　阅读、练习与复盘',
  ).join('\n');
  const title = '系统架构设计师备考　操作系统、网络模型与子网练习';
  const task = await seed('create_task', { title, description });
  const prefix = '/?view=apps&app=to-doo&taskFilter=all&appSection=';
  const heading = page.locator('.todo-page-heading');
  const widths = isMobile ? [320, 390, 844] : [768, 1024, 1440];
  const height = isMobile ? 844 : 900;
  const buttonHeight = isMobile ? 36 : 32;
  await page.setViewportSize({ width: widths[0], height });
  await page.goto(prefix + 'calendar&date=2026-12-29&calendarView=month');
  const period = heading.locator('.todo-calendar-toolbar h2');
  await expect(period).toBeVisible();
  await expect(page.locator('.todo-calendar-habits')).toHaveCount(0);
  for (const width of widths) {
    await page.setViewportSize({ width, height });
    const titleBox = (await heading.locator('h1').boundingBox())!;
    const periodBox = (await period.boundingBox())!;
    expect(
      Math.abs(titleBox.y + titleBox.height / 2 - periodBox.y - periodBox.height / 2),
    ).toBeLessThan(2);
    const controls = await heading.locator('.ant-btn:visible').evaluateAll((buttons) =>
      buttons.map((button) => {
        const r = button.getBoundingClientRect();
        return { left: r.left, right: r.right, y: r.y, height: r.height };
      }),
    );
    expect(controls.length).toBeGreaterThanOrEqual(7);
    for (const rect of controls) {
      expect(rect.left).toBeGreaterThanOrEqual(0);
      expect(rect.right).toBeLessThanOrEqual(width);
      expect(rect.height).toBe(buttonHeight);
      if (width >= 844)
        expect(Math.abs(rect.y + rect.height / 2 - titleBox.y - titleBox.height / 2)).toBeLessThan(
          2,
        );
    }
    expect(await heading.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await heading.getByRole('button', { name: '下一周期' }).click();
  await expect(period).toContainText('2027 年 1 月');
  await heading.getByRole('button', { name: '显示内容' }).click();
  await expect(page.getByLabel('跳转日期', { exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '习惯', exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: isMobile ? 320 : 1440, height: isMobile ? 568 : 900 });
  await page.goto(prefix + 'tasks&task=' + task);
  const detail = page.getByRole('complementary', { name: '任务详情', exact: true });
  const body = detail.locator('.todo-detail-body');
  const text = detail.getByRole('textbox', { name: '任务说明' });
  await expect(text).toHaveValue(description);
  await expect
    .poll(() => text.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(1);
  expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(detail.getByRole('button', { name: '保存任务', exact: true })).toBeInViewport();
  await expect(detail.getByRole('button', { name: '编辑任务提醒' })).toBeInViewport();
  await detail.getByRole('button', { name: '关闭任务详情', exact: true }).click();
  await expect(detail).toBeHidden();
  await expect(heading.getByRole('button', { name: '新建任务', exact: true })).toBeVisible();
  for (const button of await heading.locator('.ant-btn:visible').all()) {
    expect((await button.boundingBox())!.height).toBe(buttonHeight);
  }
  expect(await heading.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const capture = page.locator('.todo-quick-add');
  await capture.getByLabel('快速添加任务').fill('明天的复盘');
  const today = await capture.getByRole('button', { name: '计划到今天' }).boundingBox();
  const tomorrow = await capture.getByRole('button', { name: '计划到明天' }).boundingBox();
  expect(today!.y).toBeCloseTo(tomorrow!.y, 0);
  const priority = capture.locator('.todo-quick-priority .todo-task-value-label > span');
  await expect(priority).toHaveText('无优先级');
  expect(await priority.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await capture.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});
