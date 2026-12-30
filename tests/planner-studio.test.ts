import { habitInsight, habitTrend } from '../apps/web/to-doo-habit-insights';
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFixture, loginFixtureOwner } from './support/fixture';
import {
  toDooEntitySchemas as schemas,
  type ToDooSnapshot,
  type ToDooDateTime,
} from '../shared/to-doo-contracts';
import {
  schedule,
  planningRows,
  workload,
  projectWorkload,
  calendarBusy,
  dayOffset,
  formatTime,
  parseTime,
  validDay,
} from '../apps/web/studio/planning';
import { studioCalendarConflict } from '../apps/server/to-doo/studio-planning';

const day = '2027-01-05';
const now = day + 'T00:00:00.000Z';
const base = (id: string) => ({ id, revision: 'rev' + id, createdAt: now, updatedAt: now });
const dateTime = (time: string | null, date = day, timeZone = 'UTC'): ToDooDateTime => ({
  date,
  time,
  timeZone,
});
const task = (id: string, extra: Record<string, unknown> = {}) =>
  schemas.task.parse({ ...base(id), title: id, ...extra });
const occur = (id: string, taskId: string, extra: Record<string, unknown> = {}) =>
  schemas.occurrence.parse({
    ...base(id),
    taskId,
    cycleKey: 'once',
    scheduleRevision: 'rev',
    ...extra,
  });
const event = (id: string, extra: Record<string, unknown> = {}) =>
  schemas.calendarEvent.parse({
    ...base(id),
    title: id,
    uid: id,
    start: dateTime('09:00'),
    end: dateTime('10:00'),
    ...extra,
  });
const block = (id: string, extra: Record<string, unknown> = {}) =>
  schemas.timeBlock.parse({ ...base(id), start: dateTime('09:00'), durationMinutes: 60, ...extra });
const data = (extra: Partial<ToDooSnapshot> = {}) =>
  ({
    settings: schemas.settings.parse({ ...base('settings'), timeZone: 'UTC' }),
    tasks: [task('work')],
    occurrences: [occur('execute', 'work')],
    calendarEvents: [],
    timeBlocks: [],
    focusSessions: [],
    habitEntries: [],
    habits: [],
    ...extra,
  }) as ToDooSnapshot;
const options = { day, from: 540, until: 1080, includeFollowers: true };

describe('workbench calendar projection', () => {
  it('respects midnight boundaries, cross-zone intervals, all-day spans, and date-only placeholders', () => {
    const state = data({
      timeBlocks: [
        block('slot', { start: dateTime(null), occurrenceId: 'execute', durationMinutes: 45 }),
      ],
      calendarEvents: [
        event('overnight', { start: dateTime('23:00', '2027-01-04'), end: dateTime('09:30') }),
        event('fixed', {
          start: dateTime('17:30', day, 'Asia/Shanghai'),
          end: dateTime('18:00', day, 'Asia/Shanghai'),
        }),
        event('floating', {
          start: { ...dateTime('10:00', day, 'Asia/Shanghai'), timeMode: 'floating' },
          end: null,
        }),
        event('excluded', { sourceStatus: 'CANCELLED' }),
      ],
    });
    expect(calendarBusy(state, day).map((b) => b.id)).toEqual(['overnight', 'fixed', 'floating']);
    const result = schedule(state, options);
    expect(result.changes).toMatchObject([
      {
        blockId: 'slot',
        expectedBlockRevision: 'revslot',
        durationMinutes: 45,
        start: { time: '10:30' },
      },
    ]);
    expect(studioCalendarConflict(result.changes, state.calendarEvents, 'UTC')).toBe(false);
    state.calendarEvents.push(
      event('multi', {
        start: dateTime(null, '2027-01-04'),
        end: dateTime(null, '2027-01-06'),
        allDay: true,
      }),
    );
    expect(studioCalendarConflict(result.changes, state.calendarEvents, 'UTC')).toBe(true);
    expect(schedule(state, options).changes).toHaveLength(0);
  });
  it('does not create non-existent clock slots during DST transitions', () => {
    const state = data();
    state.settings.timeZone = 'America/New_York';
    const result = schedule(state, { ...options, day: '2027-03-14', from: 120, until: 240 });
    expect(result.changes[0].start.time).toBe('03:00');
  });
  it('rejects invalid work windows, prioritizes deadlines and respects late opt-in', () => {
    expect(validDay('2027-02-29')).toBe(false);
    expect(validDay('2028-02-29')).toBe(true);
    expect(dayOffset('2028-02-29', 1)).toBe('2028-03-01');
    expect(formatTime(parseTime('08:05'))).toBe('08:05');
    expect(schedule(data(), { ...options, until: 300 }).changes).toHaveLength(0);
    const state = data({
      tasks: [task('high', { priority: 'high' }), task('soon'), task('late')],
      occurrences: [
        occur('a', 'high'),
        occur('b', 'soon', { due: dateTime('11:00') }),
        occur('c', 'late', { due: dateTime('09:15') }),
      ],
    });
    const result = schedule(state, { ...options, now: Date.parse(day + 'T09:02:00Z') });
    expect(result.changes.map((c) => [c.occurrenceId, c.start.time])).toEqual([
      ['b', '09:15'],
      ['a', '09:45'],
    ]);
    expect(result.skipped[0].reason).toContain('截止');
    expect(
      schedule(state, { ...options, allowLate: true, only: 'c' }).changes[0]?.occurrenceId,
    ).toBe('c');
  });
  it('follows dependencies with lag, never bypasses an ambiguous predecessor or cycle', () => {
    const state = data({
      tasks: [task('a'), task('b', { dependencies: [{ taskId: 'a', lagMinutes: 22 }] })],
      occurrences: [occur('c', 'a'), occur('d', 'b')],
    });
    const result = schedule(state, options);
    expect(result.changes.map((c) => [c.occurrenceId, c.start.time])).toEqual([
      ['c', '09:00'],
      ['d', '10:00'],
    ]);
    expect(schedule(state, { ...options, taskIds: new Set(['b']) }).changes).toHaveLength(0);
    expect(planningRows(state)[0].after[0].id).toBe('b');
    state.tasks[0].dependencies.push({ taskId: 'b', lagMinutes: 0 });
    expect(schedule(state, options).skipped.every((item) => item.reason.includes('循环'))).toBe(
      true,
    );
    state.tasks[0].dependencies = [];
    state.occurrences.push(occur('e', 'a'));
    expect(schedule(state, options).changes.map((c) => c.occurrenceId)).not.toContain('d');
  });
  it('resolves the current recurring predecessor independently of future open periods', () => {
    const state = data({
      tasks: [task('a'), task('b', { dependencies: [{ taskId: 'a', lagMinutes: 30 }] })],
      occurrences: [
        occur('old', 'a', {
          status: 'done',
          completedAt: day + 'T09:00:00Z',
          cycleKey: 'series:' + day,
        }),
        occur('next', 'a', { cycleKey: 'series:2027-01-06', scheduledDate: '2027-01-06' }),
        occur('b1', 'b', { cycleKey: 'series:' + day }),
      ],
    });
    expect(schedule(state, options).changes).toMatchObject([
      { occurrenceId: 'b1', start: { time: '09:30' } },
    ]);
  });
  it('rolls up linked projects once per execution with corrections and exclusions', () => {
    const session = (id: string, extra: Record<string, unknown>) =>
      schemas.focusSession.parse({
        ...base(id),
        mode: 'pomodoro',
        occurrenceId: 'execute',
        status: 'finished',
        segments: [{ start: now, end: day + 'T00:03:00.000Z' }],
        ...extra,
      });
    const state = data({
      tasks: [task('work', { estimateMinutes: 18 })],
      occurrences: [
        occur('execute', 'work', { status: 'done' }),
        occur('ignore', 'work', { status: 'skipped' }),
      ],
      focusSessions: [
        session('actual', {}),
        session('corrected', { correctedMinutes: 20 }),
        session('break', { mode: 'break' }),
        session('removed', { deletedAt: now }),
      ],
    });
    const rows = planningRows(state);
    expect(workload(rows)).toMatchObject({
      estimate: 18,
      actual: 23,
      count: 1,
      completed: 1,
      variance: 5,
    });
    expect(
      projectWorkload(rows, [{ id: 'id', name: '项目', tasks: ['work', 'work'] }])[0],
    ).toMatchObject({ estimate: 18, actual: 23, count: 1 });
  });
  it('distinguishes ordinary check-in days, quantity totals, pauses and estimates', () => {
    const habit = schemas.habit.parse({
      ...base('h'),
      name: '阅读',
      frequency: 'weekly',
      startDate: '2026-12-01',
      goalMode: 'quantity',
      target: 120,
      unit: '分钟',
      pausedDates: ['2027-01-06'],
    });
    const entries = ['2027-01-04', '2027-01-05', '2027-01-05', '2027-01-06'].map((date, i) =>
      schemas.habitEntry.parse({
        ...base('e' + i),
        habitId: 'h',
        localDate: date,
        occurredAt: now,
        amount: 15,
      }),
    );
    const insight = habitInsight(habit, entries, day);
    expect(insight.summary.amount).toBe(45);
    expect(insight.remaining).toBe(75);
    expect(insight.recordedStreak).toBe(2);
    expect(insight.estimate).toBeLessThan(120);
    expect(habitTrend(entries, 'h', day).recent).toBe(2);
  });
});

it('validates the same snapshot at apply, refuses new calendar conflicts and replays a committed plan once', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const post = (url: string, payload: Record<string, unknown>) =>
      f.app.inject({ url, method: 'POST', headers, payload });
    const load = async () =>
      (
        await f.app.inject({
          url: '/api/to-doo/state?kinds=task,occurrence,timeBlock,calendarEvent',
          headers,
        })
      ).json<ToDooSnapshot>();
    const create = await post('/api/to-doo/commands', {
      requestId: randomUUID(),
      action: 'create_task',
      payload: { title: '排期事项' },
    });
    expect(create.statusCode).toBe(200);
    const state = await load();
    const target = dayOffset(state.now.slice(0, 10), 1);
    const changes = schedule(state, { ...options, day: target }).changes;
    expect(changes).toHaveLength(1);
    const review = async (s: ToDooSnapshot) =>
      post('/api/studio/planning/preview', {
        requestId: randomUUID(),
        datasetId: s.datasetId,
        version: s.version,
        changes,
      });
    const response = await review(state);
    expect(response.statusCode, response.body).toBe(200);
    const apply = (s: ToDooSnapshot, plan: unknown, requestId: string) =>
      post('/api/studio/planning/apply', {
        requestId,
        datasetId: s.datasetId,
        version: s.version,
        plan,
      });
    const cn = await post('/api/to-doo/commands', {
      requestId: randomUUID(),
      action: 'save_entity',
      payload: {
        kind: 'calendarEvent',
        entity: {
          id: 'meeting',
          uid: 'meeting',
          title: '会面',
          start: changes[0].start,
          end: null,
        },
      },
    });
    expect(cn.statusCode, cn.body.slice(0, 120)).toBe(200);
    expect((await apply(state, response.json().preview, randomUUID())).statusCode).toBe(409);
    const fresh = await load();
    expect((await review(fresh)).statusCode).toBe(409);
    changes[0].start.time = '10:00';
    const ready = await review(fresh);
    expect(ready.statusCode, ready.body).toBe(200);
    const id = randomUUID(),
      plan = ready.json().preview;
    const saved = await apply(fresh, plan, id);
    expect(saved.statusCode, saved.body).toBe(200);
    const replayed = await apply(fresh, plan, id);
    expect(replayed.statusCode, replayed.body).toBe(200);
    expect(replayed.json().replayed).toBe(true);
    expect((await load()).timeBlocks).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it('rescheduling a date-only predecessor preserves its identity and applies lag to the new end time', () => {
  const state = data({
    tasks: [
      task('a'),
      task('b', { dependencies: [{ taskId: 'a', lagMinutes: 15 }], priority: 'high' }),
    ],
    occurrences: [occur('a1', 'a'), occur('b1', 'b')],
    timeBlocks: [
      block('untimed', { occurrenceId: 'a1', start: dateTime(null), durationMinutes: 45 }),
    ],
  });
  const result = schedule(state, options);
  expect(result.changes.map((c) => [c.occurrenceId, c.blockId, c.start.time])).toEqual([
    ['a1', 'untimed', '09:00'],
    ['b1', undefined, '10:00'],
  ]);
});

it('does not silently add a second block when the original sits beyond the loaded window', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const command = (action: string, payload: unknown) =>
      f.app.inject({
        url: '/api/to-doo/commands',
        headers,
        method: 'POST',
        payload: { requestId: randomUUID(), action, payload },
      });
    const first = await command('create_task', { title: '远期安排' });
    const snapshot = first.json().snapshot as ToDooSnapshot;
    const occurrence = snapshot.occurrences[0];
    const future = dayOffset(snapshot.now.slice(0, 10), 250);
    const linked = await command('save_entity', {
      kind: 'timeBlock',
      entity: {
        occurrenceId: occurrence.id,
        start: { date: future, time: '10:00', timeZone: snapshot.settings.timeZone },
        durationMinutes: 30,
      },
    });
    expect(linked.statusCode, linked.body.slice(0, 150)).toBe(200);
    const current = (
      await f.app.inject({
        headers,
        url: '/api/to-doo/state?kinds=task,occurrence,timeBlock,calendarEvent',
      })
    ).json<ToDooSnapshot>();
    expect(current.timeBlocks).toHaveLength(0);
    const changes = schedule(current, {
      ...options,
      day: dayOffset(snapshot.now.slice(0, 10), 1),
    }).changes;
    expect(changes).toHaveLength(1);
    const preview = await f.app.inject({
      headers,
      url: '/api/studio/planning/preview',
      method: 'POST',
      payload: {
        requestId: randomUUID(),
        version: current.version,
        datasetId: current.datasetId,
        changes,
      },
    });
    expect(preview.statusCode).toBe(409);
    expect(preview.body).toContain('已有其他时间安排');
  } finally {
    await f.close();
  }
});
