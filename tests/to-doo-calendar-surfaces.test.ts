import * as popupControls from '../apps/web/to-doo-controls';
import { readFileSync } from 'node:fs';
import { compileScript, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, expect, test, vi } from 'vitest';
import * as workbench from '../apps/web/to-doo-workbench';
import * as presentation from '../apps/web/to-doo-presentation';
import * as calendarLayout from '../apps/web/to-doo-calendar-layout';
import * as time from '../apps/web/to-doo-time';
import * as groups from '../apps/web/to-doo-task-groups';
import * as anniversaries from '../shared/to-doo-anniversaries';
import * as actionGuards from '../apps/web/to-doo-action-guard';
import { toDooEntitySchemas, type ToDooEntityMap } from '../shared/to-doo-contracts';

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).forEach((fn) => fn()));

function calendar(
  event: ToDooEntityMap['calendarEvent'] | null,
  timeZone = 'UTC',
  blocks: ToDooEntityMap['timeBlock'][] = [],
  options: { model?: unknown; confirm?: (message: string) => Promise<boolean> } = {},
) {
  const { descriptor } = parse(
    readFileSync(
      new URL('../apps/web/components/to-doo/ToDooCalendar.vue', import.meta.url),
      'utf8',
    ),
  );
  const script = compileScript(descriptor, { id: 'calendar-surfaces' });
  const compiled = ts.transpileModule(script.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const output = { exports: {} as any };
  new Function('require', 'module', 'exports', compiled)(
    (id: string) => {
      if (id.endsWith('/to-doo-calendar-layout')) return calendarLayout;
      if (id.endsWith('/to-doo-time')) return time;
      if (id === 'vue') return Vue;
      if (id.endsWith('/to-doo-workbench')) return workbench;
      if (id.endsWith('/to-doo-presentation')) return presentation;
      if (id.endsWith('/to-doo-task-groups')) return groups;
      if (id.endsWith('/to-doo-anniversaries')) return anniversaries;
      if (id.endsWith('/to-doo-action-guard')) return actionGuards;
      if (id.endsWith('/to-doo-controls')) return { ...popupControls, useToDooConfirm: () => options.confirm || (async () => false) };
      if (id === 'ant-design-vue' || id.endsWith('.vue')) return {};
      throw Error('Unexpected calendar dependency: ' + id);
    },
    output,
    output.exports,
  );
  const renderer = Vue.createRenderer<any, any>({
    createComment: () => ({}),
    createElement: () => ({}),
    createText: () => ({}),
    insert() {},
    remove() {},
    setText() {},
    setElementText() {},
    patchProp() {},
    parentNode: () => null,
    nextSibling: () => null,
  });
  const subject = { ...output.exports.default, render: () => null };
  const app = renderer.createApp(subject, {
    model: options.model || {
      state: Vue.reactive({
        snapshot: {
          settings: { timeZone },
          calendarEvents: event ? [event] : [],
          timeBlocks: blocks,
        },
      }),
      items: () => [],
    },
    date: '2026-11-02',
    view: 'week',
  });
  const instance = app.mount({});
  cleanup.push(() => app.unmount());
  return (instance.$ as any).setupState;
}

function event(overrides: Partial<ToDooEntityMap['calendarEvent']>) {
  return toDooEntitySchemas.calendarEvent.parse({
    id: 'external-event',
    revision: 'r1',
    createdAt: '2026-10-30T08:00:00Z',
    updatedAt: '2026-10-30T08:00:00Z',
    uid: 'calendar-event',
    title: '外部日历安排',
    readOnly: true,
    start: { date: '2026-11-02', time: null, timeZone: 'UTC' },
    ...overrides,
  });
}

test('a multi-day all-day event appears on every occupied date and excludes its end date', () => {
  const value = event({
    allDay: true,
    end: { date: '2026-11-05', time: null, timeZone: 'UTC' },
  });
  const view = calendar(value, 'Asia/Shanghai');
  expect(view.external('2026-11-01')).toEqual([]);
  expect(view.external('2026-11-02')).toEqual([value]);
  expect(view.external('2026-11-03')).toEqual([value]);
  expect(view.external('2026-11-04')).toEqual([value]);
  expect(view.external('2026-11-05')).toEqual([]);
  expect(view.weekEvents('2026-11-03')).toEqual([]);
});

test('an overnight event splits into clipped segments after conversion to the displayed timezone', () => {
  const value = event({
    start: { date: '2026-11-02', time: '15:00', timeZone: 'UTC' },
    end: { date: '2026-11-02', time: '17:00', timeZone: 'UTC' },
  });
  const view = calendar(value, 'Asia/Shanghai');
  expect(view.external('2026-11-02')).toEqual([value]);
  expect(view.external('2026-11-03')).toEqual([value]);
  expect(view.external('2026-11-04')).toEqual([]);
  expect(view.weekEvents('2026-11-02')).toEqual([
    expect.objectContaining({ time: '23:00', duration: 60, event: value }),
  ]);
  expect(view.weekEvents('2026-11-03')).toEqual([
    expect.objectContaining({ time: '00:00', duration: 60, event: value }),
  ]);
});

test('a timed event ending at midnight does not occupy the following day', () => {
  const view = calendar(
    event({
      start: { date: '2026-11-02', time: '23:00', timeZone: 'UTC' },
      end: { date: '2026-11-03', time: '00:00', timeZone: 'UTC' },
    }),
  );
  expect(view.weekEvents('2026-11-02')).toEqual([
    expect.objectContaining({ time: '23:00', duration: 60 }),
  ]);
  expect(view.external('2026-11-03')).toEqual([]);
});

test('a timed event spanning a full middle day uses that day’s midnight and duration', () => {
  const value = event({
    start: { date: '2026-11-02', time: '22:00', timeZone: 'UTC' },
    end: { date: '2026-11-04', time: '02:00', timeZone: 'UTC' },
  });
  const view = calendar(value);
  expect(view.weekEvents('2026-11-02')[0]).toMatchObject({ time: '22:00', duration: 120 });
  expect(view.weekEvents('2026-11-03')[0]).toMatchObject({ time: '00:00', duration: 1440 });
  expect(view.weekEvents('2026-11-04')[0]).toMatchObject({ time: '00:00', duration: 120 });
});

test('a fall-back event stays visible when its local end time precedes its local start time', () => {
  const value = event({
    start: { date: '2026-11-01', time: '05:30', timeZone: 'UTC' },
    end: { date: '2026-11-01', time: '06:15', timeZone: 'UTC' },
  });
  const view = calendar(value, 'America/New_York');
  expect(view.external('2026-11-01')).toEqual([value]);
  expect(view.weekEvents('2026-11-01')).toEqual([
    expect.objectContaining({ time: '01:30', duration: 45, event: value }),
  ]);
  expect(view.external('2026-11-02')).toEqual([]);
});

test('overnight clipping follows the actual length of a fall-back day', () => {
  const view = calendar(
    event({
      start: { date: '2026-11-01', time: '03:30', timeZone: 'UTC' },
      end: { date: '2026-11-01', time: '06:15', timeZone: 'UTC' },
    }),
    'America/New_York',
  );
  expect(view.weekEvents('2026-10-31')[0]).toMatchObject({ time: '23:30', duration: 30 });
  expect(view.weekEvents('2026-11-01')[0]).toMatchObject({ time: '00:00', duration: 135 });
});

test('a spring-forward event displays its actual elapsed duration', () => {
  const view = calendar(
    event({
      start: { date: '2027-03-14', time: '06:45', timeZone: 'UTC' },
      end: { date: '2027-03-14', time: '07:30', timeZone: 'UTC' },
    }),
    'America/New_York',
  );
  expect(view.weekEvents('2027-03-14')[0]).toMatchObject({ time: '01:45', duration: 45 });
});

function block(id: string, time: string | null, durationMinutes: number, extra = {}) {
  return toDooEntitySchemas.timeBlock.parse({
    id,
    revision: 'r1',
    createdAt: '2026-11-02T08:00:00Z',
    updatedAt: '2026-11-02T08:00:00Z',
    title: id,
    start: { date: '2026-11-02', time, timeZone: 'UTC' },
    durationMinutes,
    ...extra,
  });
}
test('month tooltips retain full overnight times and distinguish unspecified times from all-day dates', () => {
  const overnight = block('night', '23:30', 90);
  const view = calendar(null, 'UTC', [overnight]);
  expect(view.monthBlockLabel(overnight)).toContain('2026-11-02 23:30—2026-11-03 01:00');
  expect(view.monthBlockLabel(block('unspecified', null, 60))).toContain('未指定时刻');
  expect(view.monthBlockLabel(block('all-day', null, 1440, { allDay: true })))
    .toContain('2026-11-02 全天 至 2026-11-03（结束日期不含）');
  const mixed = event({
    start: { date: '2026-11-02', time: '11:00', timeZone: 'Asia/Shanghai' },
    end: { date: '2026-11-02', time: '04:00', timeZone: 'UTC' },
  });
  expect(view.monthExternalLabel(mixed)).toContain('2026-11-02 03:00—2026-11-02 04:00 · UTC · 只读');
  expect(view.monthExternalLabel(event({ allDay: false }))).toContain('未指定时刻');
  expect(view.monthExternalLabel(event({ allDay: false }))).not.toContain('全天');
});

test('month entries mix types by local time, put explicit all-day dates first, and preserve ties', () => {
  const blocks = [
    block('late', '18:00', 60),
    block('all-day', null, 1440, { allDay: true }),
    block('tie-first', '09:00', 60),
    block('tie-second', '09:00', 60),
    block('unspecified', null, 60),
  ];
  const events = [
    event({ id: 'morning', start: { date: '2026-11-02', time: '16:30', timeZone: 'Asia/Shanghai' }, end: { date: '2026-11-02', time: '09:00', timeZone: 'UTC' } }),
    event({ id: 'all-day', allDay: true, end: { date: '2026-11-03', time: null, timeZone: 'UTC' } }),
    event({ id: 'unspecified', end: { date: '2026-11-03', time: null, timeZone: 'UTC' } }),
  ];
  const item = (id: string, time: string | null, priority = 'none') => ({
    key: id, title: id, status: 'todo', task: { id, priority },
    occurrence: { id, due: { date: '2026-11-02', time, timeZone: 'UTC' } },
  } as unknown as workbench.ToDooItem);
  const items = [item('early', '07:00'), item('low-first', '09:00', 'low'), item('high-second', '09:00', 'high'), item('no-time', null)];
  const anniversary = toDooEntitySchemas.anniversary.parse({
    id: 'special', revision: 'r1', createdAt: '2026-11-02T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z', name: '纪念日', date: '2026-11-02',
  });
  const view = calendar(null, 'UTC', [], { model: {
    state: Vue.reactive({ snapshot: { settings: { timeZone: 'UTC', weekStartsOn: 1 }, timeBlocks: blocks, calendarEvents: events, anniversaries: [anniversary] } }),
    items: () => items,
  } });
  expect(view.monthEntries('2026-11-02').map((entry: { key: string }) => entry.key)).toEqual([
    'block:all-day', 'external:all-day', 'anniversary:special', 'deadline:early', 'external:morning',
    'block:tie-first', 'block:tie-second', 'deadline:low-first', 'deadline:high-second', 'block:late',
    'block:unspecified', 'deadline:no-time', 'external:unspecified',
  ]);
});

test('month entries sort overnight segments at the current day’s midnight', () => {
  const values = [
    block('morning', '01:00', 30, { start: { date: '2026-11-03', time: '01:00', timeZone: 'UTC' } }),
    block('overnight', '23:30', 120),
  ];
  const view = calendar(event({ start: { date: '2026-11-02', time: '23:45', timeZone: 'UTC' }, end: { date: '2026-11-03', time: '02:00', timeZone: 'UTC' } }), 'UTC', values);
  expect(view.monthEntries('2026-11-03').map((entry: { key: string }) => entry.key)).toEqual([
    'block:overnight', 'external:external-event', 'block:morning',
  ]);
});
test('ordinary overnight blocks are clipped on both days and retain the original entity for editing', () => {
  const original = block('overnight', '23:30', 90);
  const view = calendar(null, 'UTC', [original]);
  expect(view.weekEvents('2026-11-02')).toEqual([
    expect.objectContaining({ time: '23:30', duration: 30, block: original }),
  ]);
  expect(view.weekEvents('2026-11-03')).toEqual([
    expect.objectContaining({ time: '00:00', duration: 60, block: original }),
  ]);
  expect(view.blocks('2026-11-03')).toEqual([original]);
  expect(view.weekEvents('2026-11-04')).toEqual([]);
});
test('independent afternoon blocks get full width after an overlapping morning component', () => {
  const view = calendar(null, 'UTC', [
    block('first', '09:00', 60),
    block('second', '09:30', 60),
    block('later', '15:00', 30),
  ]);
  expect(view.weekEvents('2026-11-02').map((entry: any) => [entry.id, entry.lanes])).toEqual([
    ['first', 2],
    ['second', 2],
    ['later', 1],
  ]);
});
test('ordinary segments follow real spring and fall midnight boundaries', () => {
  const fall = block('fall', '03:30', 165, {
    start: { date: '2026-11-01', time: '03:30', timeZone: 'UTC' },
  });
  expect(calendar(null, 'America/New_York', [fall]).weekEvents('2026-11-01')[0]).toMatchObject({
    time: '00:00',
    duration: 135,
  });
  const spring = block('spring', '04:30', 180, {
    start: { date: '2027-03-14', time: '04:30', timeZone: 'UTC' },
  });
  expect(calendar(null, 'America/New_York', [spring]).weekEvents('2027-03-14')[0]).toMatchObject({
    time: '00:00',
    duration: 150,
  });
});

test('adjacent short blocks keep independent actual intervals and receive distinct readable display lanes', () => {
  const view = calendar(null, 'UTC', [
    block('first-short', '09:00', 5),
    block('second-short', '09:05', 5),
  ]);
  const entries = view.weekEvents('2026-11-02');
  expect(entries.map((entry: any) => entry.lanes)).toEqual([1, 1]);
  expect(entries.map((entry: any) => entry.displayLanes)).toEqual([2, 2]);
  expect(entries[0].displayLane).not.toBe(entries[1].displayLane);
});

function planFixture() {
  const plan = toDooEntitySchemas.plan.parse({
    id: 'plan', revision: 'r1', createdAt: '2026-11-02T08:00:00Z', updatedAt: '2026-11-02T08:00:00Z',
    name: '连续安排', includeDependents: true,
    changes: [{ occurrenceId: 'occ', expectedRevision: 'o1', start: { date: '2026-11-02', time: '09:00', timeZone: 'UTC' }, durationMinutes: 30 }],
    expectedRevisions: { 'task:task': 't1', 'task:linked': 't2', 'occurrence:occ': 'o1', 'occurrence:outside-calendar': 'o2' },
  });
  const model = {
    state: Vue.reactive({
      selectedTaskId: 'task', selectedOccurrenceId: 'occ', busy: false, pendingMutation: null,
      preview: plan as ToDooEntityMap['plan'] | null, notice: '', error: '',
      snapshot: { datasetId: 'calendar', settings: { timeZone: 'UTC' },
        occurrences: [{ id: 'occ', taskId: 'task' }] },
    }),
    items: () => [],
    taskDefinitions: () => [{ id: 'task', parentTaskId: null }, { id: 'linked', parentTaskId: null }],
    validateTaskDraft: vi.fn().mockReturnValue(true),
    prepareTaskAction: vi.fn().mockResolvedValue([]),
    saveTask: vi.fn().mockResolvedValue(true),
    dirty: vi.fn().mockReturnValue(false),
    execute: vi.fn().mockResolvedValue({ ids: [] }),
  };
  const confirm = vi.fn().mockResolvedValue(true);
  return { model, confirm, view: calendar(null, 'UTC', [], { model, confirm }) };
}

test('week lanes tolerate a plan-only snapshot and react when calendar collections arrive', () => {
  const { model, view } = planFixture();
  const day = '2026-11-02';
  expect(view.weekEvents(day)).toEqual([]);
  expect(view.weekLaneCounts[0]).toBe(1);
  Object.assign(model.state.snapshot, {
    timeBlocks: [block('morning', '09:00', 60)],
  });
  expect(view.weekEvents(day).map((item: { id: string }) => item.id)).toEqual(['morning']);
  Object.assign(model.state.snapshot, {
    calendarEvents: [
      event({
        start: { date: day, time: '09:15', timeZone: 'UTC' },
        end: { date: day, time: '09:45', timeZone: 'UTC' },
      }),
    ],
  });
  expect(view.weekLaneCounts[0]).toBe(2);
});

test('applying a clean plan checks all verified tasks, including linked tasks outside the calendar', async () => {
  const f = planFixture();
  const original = JSON.parse(JSON.stringify(f.model.state.preview));
  await f.view.applyPlan();
  expect(f.model.prepareTaskAction).toHaveBeenCalledWith(['task', 'linked'], false);
  expect(f.model.execute).toHaveBeenCalledWith({ action: 'apply_plan', payload: { plan: original } }, '安排已应用');
  expect(f.model.state.preview).toBeNull();
  expect(f.confirm).not.toHaveBeenCalled();
});

test('an affected hidden task draft blocks a calendar plan without silently saving it', async () => {
  const f = planFixture();
  f.model.prepareTaskAction.mockResolvedValue([{ key: 'linked@outside-calendar', taskId: 'linked', occurrenceId: 'outside-calendar', title: '联动任务', kind: 'task' }]);
  await f.view.applyPlan();
  expect(f.model.execute).not.toHaveBeenCalled();
  expect(f.model.saveTask).not.toHaveBeenCalled();
  expect(f.model.state.error).toContain('任务草稿');
  expect(f.model.state.preview).not.toBeNull();
});

test('saving the current draft requires a new preview instead of applying stale plan revisions', async () => {
  const f = planFixture();
  f.model.prepareTaskAction.mockResolvedValueOnce([{ key: 'task@occ', taskId: 'task', occurrenceId: 'occ', title: '任务', kind: 'task' }]).mockResolvedValueOnce([]);
  f.model.saveTask.mockImplementation(async () => {
    // A real task save clears the previous preview as part of accepting its command reply.
    f.model.state.preview = null;
    return true;
  });
  await f.view.applyPlan();
  expect(f.confirm).toHaveBeenCalledOnce();
  expect(f.model.saveTask).toHaveBeenCalledOnce();
  expect(f.model.execute).not.toHaveBeenCalled();
  expect(f.model.state.notice).toContain('重新生成并确认安排预览');
});

test.each(['replace', 'mutate', 'selection', 'deactivate'] as const)('a %s during preparation cannot redirect the frozen plan action', async (change) => {
  const f = planFixture();
  f.model.prepareTaskAction.mockImplementation(async () => {
    if (change === 'replace') f.model.state.preview = { ...f.model.state.preview!, id: 'new-plan' };
    if (change === 'mutate') f.model.state.preview!.changes[0].start.time = '15:00';
    if (change === 'selection') f.model.state.selectedOccurrenceId = 'another-period';
    if (change === 'deactivate') f.view.calendarActive = false;
    return [];
  });
  await f.view.applyPlan();
  expect(f.model.execute).not.toHaveBeenCalled();
});

test('invalid current input, cancelled save and failed save preserve a plan without applying it', async () => {
  for (const reason of ['invalid', 'cancel', 'failed']) {
    const f = planFixture();
    f.model.prepareTaskAction.mockResolvedValue([{ key: 'task@occ', taskId: 'task', occurrenceId: 'occ', title: '任务', kind: 'task' }]);
    if (reason === 'invalid') f.model.validateTaskDraft.mockReturnValue(false);
    if (reason === 'cancel') f.confirm.mockResolvedValue(false);
    if (reason === 'failed') f.model.saveTask.mockResolvedValue(false);
    await f.view.applyPlan();
    expect(f.model.execute).not.toHaveBeenCalled();
    expect(f.model.state.preview).not.toBeNull();
  }
});
