import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect } from '../support/browser-test';
import {
  authenticateVisualContext,
  seedToDooVisual,
  VISUAL_NOW,
  VISUAL_ORIGIN,
} from '../support/to-doo-visual-fixture';
import { expandToDooGroup } from '../support/to-doo-ant-controls';
import { openToDooDetailProperty } from '../support/to-doo-detail-controls';
import { openToDooFocusHistory } from '../support/to-doo-navigation';

const phase = process.env.DOOKNOW_AUDIT_PHASE || 'after';
if (!['before', 'after'].includes(phase)) throw Error('Expected audit phase before or after');
const output = process.env.DOOKNOW_AUDIT_OUTPUT
  ? resolve(process.env.DOOKNOW_AUDIT_OUTPUT)
  : resolve('docs/design/to-doo/audit-fixes-2026-11-03', phase);
const scenes = [
  ['overview', 'overview'],
  ['tasks', 'tasks'],
  ['board', 'board'],
  ['matrix', 'matrix'],
  ['calendar-month', 'calendar'],
  ['calendar-week', 'calendar'],
  ['timeline', 'timeline'],
  ['focus', 'focus'],
  ['habits', 'habits'],
  ['anniversaries', 'anniversaries'],
  ['stats', 'stats'],
  ['notifications', 'notifications'],
  ['settings', 'settings'],
  ['settings-connections', 'settings'],
  ['settings-data', 'settings'],
  ['task-detail', 'tasks'],
  ['task-dialog', 'tasks'],
  ['habit-dialog', 'habits'],
  ['schedule-dialog', 'calendar'],
  ['anniversary-dialog', 'anniversaries'],
  ['review-dialog', 'stats'],
  ['outcome-dialog', 'tasks'],
] as const;
let seed: Awaited<ReturnType<typeof seedToDooVisual>>;
let preferenceKey: string;
test.beforeAll(async ({ browser }) => {
  await mkdir(output, { recursive: true });
  const context = await browser.newContext({ baseURL: VISUAL_ORIGIN });
  try {
    await authenticateVisualContext(context);
    const session = await context.request.get('/api/auth/get-session');
    expect(session.ok()).toBe(true);
    const { user } = await session.json();
    expect(user.id).toBeTruthy();
    preferenceKey = 'dooknow.preferences.v1:' + encodeURIComponent(user.id);
    seed = await seedToDooVisual(await context.newPage());
  } finally {
    await context.close();
  }
});
test.beforeEach(async ({ context, page }) => {
  test.setTimeout(45000);
  await authenticateVisualContext(context);
  await page.clock.install({ time: new Date(VISUAL_NOW) });
});
const baselineDevices = [
  { id: 'desktop', width: 1440, height: 1000, theme: 'light' },
  { id: 'phone', width: 390, height: 844, theme: 'dark' },
] as const;
const devices =
  phase === 'after'
    ? [
        ...baselineDevices,
        { id: 'desktop-dark', width: 1440, height: 1000, theme: 'dark' as const },
        { id: 'phone-light', width: 390, height: 844, theme: 'light' as const },
      ]
    : baselineDevices;
for (const device of devices) {
  for (const [id, section] of scenes)
    test(`audit ${phase} ${device.id} ${id}`, async ({ page }) => {
      const captures: Record<string, unknown>[] = [];
      await page.setViewportSize({ width: device.width, height: device.height });
      const params = new URLSearchParams({
        view: 'apps',
        app: 'to-doo',
        appSection: section,
        taskFilter: 'all',
        date: '2026-10-30',
      });
      if (id === 'calendar-week') params.set('calendarView', 'week');
      if (id === 'calendar-month' || id === 'schedule-dialog') params.set('calendarView', 'month');
      if (id === 'task-detail' || id === 'outcome-dialog') {
        params.set('task', seed.taskId);
        params.set('occurrence', seed.occurrenceId);
      }
      await page.goto('/?' + params);
      const app = page.getByRole('region', { name: 'To Doo 行动工作空间', exact: true });
      await expect(app).toBeVisible();
      await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
      await page.evaluate(
        async ({ key, theme }) => {
          const preferences = JSON.parse(localStorage.getItem(key) || '{}');
          localStorage.setItem(key, JSON.stringify({ ...preferences, theme }));
          await document.fonts.ready;
        },
        { key: preferenceKey, theme: device.theme },
      );
      // Load the persisted theme from the first frame. Live provider transitions can
      // leave a compositor screenshot partially painted despite correct DOM bounds.
      await page.reload();
      await expect(app).toBeVisible();
      await expect(app.locator('.todo-main')).toHaveAttribute('aria-busy', 'false');
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator('html')).toHaveAttribute('data-theme', device.theme);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      if (id === 'focus') await openToDooFocusHistory(page);
      if (id === 'settings') await expandToDooGroup(app, '日期与提醒');
      if (id === 'settings-connections')
        await app.getByRole('tab', { name: '提醒与连接', exact: true }).click();
      if (id === 'settings-data')
        await app.getByRole('tab', { name: '数据与恢复', exact: true }).click();
      const actions: Record<string, string> = {
        'task-dialog': '新建任务',
        'habit-dialog': '＋ 新建习惯',
        'schedule-dialog': '＋ 预留时间',
        'anniversary-dialog': '＋ 新建纪念日',
        'review-dialog': '＋ 写一篇复盘',
      };
      if (actions[id]) await app.getByRole('button', { name: actions[id], exact: true }).click();
      if (id === 'outcome-dialog') {
        const detail = app.getByRole('complementary', { name: '任务详情', exact: true });
        await expect(detail).toBeVisible();
        const results = await openToDooDetailProperty(page, 'results');
        await results.getByRole('button', { name: '创建成果笔记并关联', exact: true }).click();
      }
      const operationNames: Record<string, string> = {
        'habit-dialog': '新建习惯',
        'schedule-dialog': '新建时间安排',
        'anniversary-dialog': '新建纪念日',
        'review-dialog': '新建复盘',
        'outcome-dialog': '创建成果笔记',
      };
      const operation = operationNames[id]
        ? page.getByRole('dialog', { name: operationNames[id], exact: true })
        : id === 'task-dialog' || id === 'task-detail'
          ? app.getByRole('complementary', { name: '任务详情', exact: true })
          : undefined;
      async function assertOperation() {
        if (!operation) return;
        await expect(operation).toBeVisible();
        if (id === 'task-dialog' || id === 'task-detail') {
          await expect(operation.getByLabel('任务标题', { exact: true })).toBeVisible();
          if (id === 'task-dialog')
            await expect(
              operation.getByRole('button', { name: '创建任务', exact: true }),
            ).toBeVisible();
          else
            await expect(operation.getByLabel('任务标题', { exact: true })).toHaveValue(
              '整理项目的下一步',
            );
        } else if (id === 'outcome-dialog') {
          await expect(
            operation.getByRole('textbox', { name: '成果正文（Markdown）', exact: true }),
          ).toBeVisible();
          await expect(
            operation.getByRole('button', { name: '创建并关联成果笔记', exact: true }),
          ).toBeVisible();
        } else {
          const uniqueLabel = id === 'schedule-dialog' ? '安排标题' : '名称';
          await expect(operation.getByLabel(uniqueLabel, { exact: true })).toBeVisible();
          await expect(operation.getByRole('button', { name: '保存', exact: true })).toBeVisible();
          if (id === 'habit-dialog')
            await expect(operation.getByLabel('开始日期', { exact: true })).toBeVisible();
          if (id === 'anniversary-dialog')
            await expect(operation.getByLabel('日期', { exact: true })).toBeVisible();
          if (id === 'review-dialog')
            await expect(operation.getByLabel('结束日期', { exact: true })).toBeVisible();
        }
      }
      await assertOperation();
      // Visibility alone can succeed during Ant's entrance transform. Finish finite motions
      // before capture and keep animations enabled so screenshot cannot fast-forward callbacks.
      // Re-query running finite motions instead of awaiting a stale/paused animation's
      // finished promise (the focus scene can retain one indefinitely).
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                document.getAnimations().filter((animation) => {
                  const end = animation.effect?.getComputedTiming().endTime;
                  return (
                    animation.playState === 'running' &&
                    typeof end === 'number' &&
                    Number.isFinite(end)
                  );
                }).length,
            ),
          { timeout: 10000 },
        )
        .toBe(0);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      await assertOperation();
      if (device.width <= 700 && !operation)
        await expect(
          app.getByRole('navigation', { name: 'To Doo 快捷导航', exact: true }),
        ).toBeInViewport();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(overflow, id + ' outer page overflow').toBeLessThanOrEqual(1);
      await page.mouse.move(1, 1);
      const file = `${device.id}-${id}.png`;
      let stableCapture: Buffer | undefined;
      await expect(async () => {
        const first = await page.screenshot({ animations: 'allow', fullPage: false });
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        const second = await page.screenshot({ animations: 'allow', fullPage: false });
        expect(
          second.equals(first),
          'two consecutive settled viewport captures have identical pixels',
        ).toBe(true);
        stableCapture = second;
      }).toPass({ timeout: 10000 });
      await writeFile(resolve(output, file), stableCapture!);
      await assertOperation();
      if (device.width <= 700 && !operation)
        await expect(
          app.getByRole('navigation', { name: 'To Doo 快捷导航', exact: true }),
        ).toBeInViewport();
      captures.push({
        consecutiveCapturePixelsStable: true,
        operation: operation
          ? {
              role: operationNames[id] ? 'dialog' : 'complementary',
              name: operationNames[id] || '任务详情',
              visibleAfterCapture: await operation.isVisible(),
              bounds: await operation.boundingBox(),
            }
          : null,
        id,
        file,
        overflow,
        device: device.id,
        width: device.width,
        height: device.height,
        theme: device.theme,
      });
      await writeFile(
        resolve(output, `${device.id}-${id}.json`),
        JSON.stringify(
          {
            fixedTime: VISUAL_NOW,
            head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
            captures,
          },
          null,
          2,
        ) + '\n',
      );
    });
}
