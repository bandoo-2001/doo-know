import { afterEach, beforeEach, expect, it } from 'vitest';
import { createToDooWorkbench } from '../apps/web/to-doo-workbench';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';

let fixture: Fixture;
let owner: Awaited<ReturnType<typeof loginFixtureOwner>>;
beforeEach(async () => {
  fixture = await createFixture();
  owner = await loginFixtureOwner(fixture);
});
afterEach(async () => fixture?.close());
const range = { view: 'stats', from: '2026-10-03', to: '2026-10-08', limit: 200 };
const warning = '操作已保存，但当前范围统计暂时无法核对，请刷新后查看。';
function workbench() {
  let failure: 'summary' | 'window' | 'load' | 'none' = 'summary';
  let hold: (() => Promise<void>) | undefined;
  const model = createToDooWorkbench(
    async (url, method = 'GET', payload) => {
      const params = new URL(url, 'http://fixture').searchParams;
      if (method === 'GET' && params.get('view') === 'stats') {
        const summary = params.get('kinds') === 'settings';
        const window = params.get('kind') === 'review';
        if (
          (failure === 'summary' && summary) ||
          (failure === 'window' && window) ||
          (failure === 'load' && !summary && !window)
        )
          throw new Error('读取服务暂不可用');
        if (hold && !summary && !window) await hold();
      }
      const response = await fixture.app.inject({
        method: method as 'GET' | 'POST',
        url,
        headers: owner,
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });
      if (response.statusCode >= 400) throw new Error(response.body.slice(0, 150));
      return response.json();
    },
    { workspace: true },
  );
  const save = async (name: string) =>
    model.execute({
      action: 'save_entity',
      payload: {
        kind: 'review',
        captureMetrics: true,
        entity: {
          name,
          from: range.from,
          to: range.to,
          content: '区间内容',
          capturedAt: new Date().toISOString(),
        },
      },
    });
  return {
    model,
    save,
    fail: (kind: typeof failure) => {
      failure = kind;
    },
    pause: (action: typeof hold) => {
      hold = action;
    },
  };
}

it('retains the failed summary warning until the same statistics range actually reloads', async () => {
  const { model, save, fail, pause } = workbench();
  await model.load(range);
  const initial = model.state.snapshot!.statistics;
  expect(await save('当前复盘')).toBeTruthy();
  expect(model.state.localWarning).toBe(warning);
  expect(model.state.snapshot!.statistics).toEqual(initial);
  fail('load');
  await model.load();
  expect(model.state.error).toContain('暂不可用');
  expect(model.state.localWarning).toBe(warning);
  fail('none');
  let release!: () => void;
  const outstanding = new Promise<void>((done) => {
    release = done;
  });
  pause(() => outstanding);
  const refresh = model.load();
  expect(model.state.localWarning).toBe(warning);
  release();
  await refresh;
  expect(model.state.localWarning).toBe('');
  expect(model.state.error).toBe('');
  expect(model.state.snapshot!.statistics).toMatchObject({ from: range.from, to: range.to });
  expect(model.state.snapshot!.reviews.map((r) => r.name)).toContain('当前复盘');
});

it('a late success cannot clear a newer warning and an unrelated warning survives refresh', async () => {
  const { model, save, fail, pause } = workbench();
  await model.load(range);
  await save('原范围');
  expect(model.state.localWarning).toBe(warning);
  fail('none');
  let release!: () => void;
  const outstanding = new Promise<void>((done) => {
    release = done;
  });
  pause(() => outstanding);
  const refresh = model.load();
  model.state.localWarning = '任务状态已保存，但最新记录暂时无法读取。';
  release();
  await refresh;
  expect(model.state.localWarning).toBe('任务状态已保存，但最新记录暂时无法读取。');
  fail('summary');
  await save('另一条复盘');
  expect(model.state.localWarning).toBe('任务状态已保存，但最新记录暂时无法读取。');
});

it('successful scoped readback of a subsequent write clears only an earlier summary problem', async () => {
  const { model, save, fail } = workbench();
  await model.load(range);
  await save('第一次复盘');
  expect(model.state.localWarning).toBe(warning);
  fail('none');
  await save('下一次复盘');
  expect(model.state.localWarning).toBe('');
  fail('window');
  await save('记录窗口读取失败');
  expect(model.state.localWarning).toContain('当前记录窗口暂时无法读取');
  fail('none');
  await model.load();
  expect(model.state.localWarning).toContain('当前记录窗口暂时无法读取');
});
