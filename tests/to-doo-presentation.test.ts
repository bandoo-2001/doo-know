import { describe, expect, test } from 'vitest';
import { createToDooWorkbench } from '../apps/web/to-doo-workbench';
import { toDooEntitySchemas } from '../shared/to-doo-contracts';
import * as presentation from '../apps/web/to-doo-presentation';
import {
  toDooQuickFilter,
  toDooAdditionalFilters,
  prepareToDooQuickDraft,
  toDooDraftPayload,
  toDooDateLabel,
} from '../apps/web/to-doo-presentation';

test.each([
  ['month', 1, { from: '2026-09-28', to: '2026-11-08' }],
  ['week', 1, { from: '2026-10-26', to: '2026-11-01' }],
  ['week', 0, { from: '2026-10-25', to: '2026-10-31' }],
  ['timeline', 1, { from: '2026-10-30', to: '2026-11-26' }],
] as const)(
  'calendar data covers the entire %s display with week start %s',
  (view, weekStartsOn, expected) => {
    expect((presentation as any).toDooCalendarRange('2026-10-30', view, weekStartsOn)).toEqual(
      expected,
    );
  },
);

describe('daily task navigation', () => {
  test('the scope does not count as an extra filter and additional conditions stay inspectable', () => {
    const today = '2026-10-29';
    const filter = { ...toDooQuickFilter({}, 'today', today), query: '方案', tagIds: ['work'] };
    expect(toDooAdditionalFilters(filter, 'today', today)).toEqual({
      query: '方案',
      tagIds: ['work'],
    });
    expect(filter.from).toBe(today);
    expect(
      toDooAdditionalFilters({ listIds: ['work'], priorities: ['high'] }, 'all', today, 'work'),
    ).toEqual({ priorities: ['high'] });
    expect(toDooAdditionalFilters({ statuses: ['done'] }, 'today', today)).toEqual({
      statuses: ['done'],
    });
    const listToday = { ...toDooQuickFilter({}, 'today', today), listIds: ['work'] };
    expect(toDooAdditionalFilters(listToday, 'today', today, 'work')).toEqual(
      toDooQuickFilter({}, 'today', today),
    );
  });
  test('leaving trash for today resets incompatible filters while retaining search and tags', () => {
    expect(
      toDooQuickFilter(
        {
          includeDeleted: true,
          includeArchived: true,
          taskScope: 'trash',
          dueBefore: '2026-10-01',
          unscheduled: true,
          query: '方案',
          tagIds: ['work'],
        },
        'today',
        '2026-10-29',
      ),
    ).toEqual({
      query: '方案',
      tagIds: ['work'],
      from: '2026-10-29',
      to: '2026-10-29',
      includeUndatedSubtasks: true,
      statuses: ['todo', 'doing', 'blocked'],
    });
  });
  test('all clears builtin date and status constraints without mutating the source', () => {
    const today = toDooQuickFilter({}, 'today', '2026-10-29');
    expect(toDooQuickFilter(today, 'all', '2026-10-29')).toEqual({});
    expect(toDooQuickFilter(today, 'upcoming', '2026-10-29').includeUndatedSubtasks).toBeUndefined();
    const source = {
      from: '2026-10-29',
      to: '2026-11-04',
      statuses: ['done' as const],
      listIds: ['work'],
    };
    expect(toDooQuickFilter(source, 'all', '2026-10-29')).toEqual({ listIds: ['work'] });
    expect(source.from).toBe('2026-10-29');
    expect(toDooQuickFilter({}, 'upcoming', '2026-10-29').to).toBe('2026-11-04');
  });
  test('trash and archive use explicit server scopes that clear when leaving the view', () => {
    const trash = toDooQuickFilter({}, 'trash', '2026-11-17');
    expect(trash).toEqual({ includeDeleted: true, taskScope: 'trash' });
    const archived = toDooQuickFilter(trash, 'archived', '2026-11-17');
    expect(archived).toEqual({ includeArchived: true, taskScope: 'archived' });
    expect(toDooQuickFilter(archived, 'all', '2026-11-17')).toEqual({});
    expect(toDooAdditionalFilters(trash, 'trash', '2026-11-17')).toEqual({});
  });
});

describe('inline task capture', () => {
  const draft = () => ({
    ...createToDooWorkbench(async () => undefined).newTaskDraft(undefined, 'work'),
  });
  test('today capture inherits the selected list and plans a task without adding a deadline', () => {
    const value = draft();
    value.title = '写方案';
    const prepared = prepareToDooQuickDraft(value, '2026-10-29', [], '2026-10-29');
    const payload = toDooDraftPayload(prepared, 'Asia/Shanghai');
    expect(payload).toMatchObject({
      title: '写方案',
      listId: 'work',
      due: null,
      plan: { date: '2026-10-29', timeZone: 'Asia/Shanghai' },
    });
    expect(value.planDate).toBe('');
  });
  test('an explicit tomorrow overrides today and preserves recurrence identity and existing detail fields', () => {
    const value = draft();
    Object.assign(value, {
      title: '明天 每天 写方案',
      description: '保留说明',
      criteria: '保留完成标准',
    });
    const prepared = prepareToDooQuickDraft(value, '2026-10-29', [], '2026-10-29');
    const payload = toDooDraftPayload(prepared, 'Asia/Shanghai');
    expect(payload).toMatchObject({
      title: '写方案',
      description: '保留说明',
      criteria: '保留完成标准',
      plan: { date: '2026-10-30' },
      recurrence: { id: value.recurrenceId, frequency: 'daily', timeZone: 'Asia/Shanghai' },
    });
  });
  test('a plain inbox capture stays unscheduled and an explicit deadline stays separate from the plan', () => {
    const value = draft();
    value.title = '周五前交稿';
    value.dueDate = '2026-10-30';
    expect(
      toDooDraftPayload(prepareToDooQuickDraft(value, '2026-10-29', []), 'Asia/Shanghai'),
    ).toMatchObject({ plan: null, due: { date: '2026-10-30' } });
  });
  test('an explicitly cleared plan remains unscheduled even inside Today after restoring its draft', () => {
    const value = draft();
    Object.assign(value, { title: '稍后安排', planDate: '', planDateCleared: true });
    const restored = JSON.parse(JSON.stringify(value));
    expect(
      toDooDraftPayload(prepareToDooQuickDraft(restored, '2026-10-29', [], '2026-10-29'), 'UTC')
        .plan,
    ).toBeNull();
  });
  test('literal capture intent survives full-editor preparation and draft restoration', () => {
    const value = draft();
    Object.assign(value, {
      title: '明天 每天 #工作 阅读', literalTitle: true,
      planDate: '2026-11-02', description: '保留手动安排',
    });
    const tags = [toDooEntitySchemas.tag.parse({
      id: 'work', name: '工作', revision: 'r1',
      createdAt: '2026-10-29T08:00:00Z', updatedAt: '2026-10-29T08:00:00Z',
    })];
    const fullEditor = prepareToDooQuickDraft(value, '2026-10-29', tags, '2026-10-29');
    const restored = prepareToDooQuickDraft(JSON.parse(JSON.stringify(fullEditor)), '2026-10-30', tags, '2026-10-30');
    expect(toDooDraftPayload(restored, 'Asia/Shanghai')).toMatchObject({
      title: value.title, description: value.description,
      plan: { date: '2026-11-02' }, recurrence: null, tagIds: [],
    });
    expect(restored.literalTitle).toBe(true);
  });
  test('literal input still inherits its task scope default without parsing title words', () => {
    const value = draft();
    Object.assign(value, { title: '明天 每天 阅读', literalTitle: true });
    expect(toDooDraftPayload(prepareToDooQuickDraft(value, '2026-10-29', [], '2026-10-29'), 'UTC')).toMatchObject({
      title: value.title, plan: { date: '2026-10-29' }, recurrence: null,
    });
  });
});

test('date labels are short and use the supplied user-local day', () => {
  expect(toDooDateLabel('', '2026-10-29')).toBe('');
  expect(toDooDateLabel('2026-10-29', '2026-10-29')).toBe('今天');
  expect(toDooDateLabel('2026-10-30', '2026-10-29')).toBe('明天');
  expect(toDooDateLabel('2027-01-01', '2026-10-29')).toBe('2027年1月1日');
});

test('new task seed is applied only to a fresh parent/list draft and payloads retain creation fields', () => {
  const model = createToDooWorkbench(async () => undefined);
  const seed = {
    initialStatus: 'doing',
    priority: 'high',
    planDate: '2026-10-30',
    tagIds: ['work'],
  } as const;
  const draft = model.newTaskDraft(undefined, 'work', seed as any);
  expect(draft).toMatchObject(seed);
  expect(draft.planTime).toBe('');
  expect(draft.estimate).toBe('');
  Object.assign(draft, {
    title: '我的草稿',
    priority: 'low',
    planDate: '',
    planDateCleared: true,
    reminders: [{ id: 'reminder', anchor: 'due', offsetMinutes: -15, allDayTime: '08:00' }],
    frequency: 'daily',
  });
  expect(
    model.newTaskDraft(undefined, 'work', { priority: 'high', planDate: '2026-10-31' } as any),
  ).toBe(draft);
  expect(draft).toMatchObject({
    title: '我的草稿',
    priority: 'low',
    planDate: '',
    planDateCleared: true,
  });
  expect(toDooDraftPayload(draft, 'UTC')).toMatchObject({
    priority: 'low',
    initialStatus: 'doing',
    reminders: [{ id: 'reminder', anchor: 'due', offsetMinutes: -15 }],
    recurrence: { frequency: 'daily' },
    plan: null,
  });
});

test('a pristine composer placeholder accepts the explicit context when opened from a board column', () => {
  const model = createToDooWorkbench(async () => undefined);
  const placeholder = model.newTaskDraft();
  const seeded = model.newTaskDraft(undefined, undefined, {
    initialStatus: 'doing',
    priority: 'high',
    planDate: '2026-10-30',
  } as any);
  expect(seeded).toBe(placeholder);
  expect(seeded).toMatchObject({
    initialStatus: 'doing',
    priority: 'high',
    planDate: '2026-10-30',
  });
  expect(model.hasNewTaskDraft()).toBe(false);
});

test('task creation serializes fixed and floating clocks independently and omits a clock from date-only fields', () => {
  const draft = createToDooWorkbench(async () => undefined).newTaskDraft();
  Object.assign(draft, {
    title: '核对日期与时区',
    dueDate: '2026-12-16',
    dueTime: '08:30',
    dueTimeMode: 'floating',
    dueTimeZone: 'Europe/London',
    planDate: '2026-12-15',
    planTime: '22:30',
    planTimeMode: 'fixed',
    planTimeZone: 'America/New_York',
    frequency: 'daily',
    recurrenceTimeMode: 'floating',
    recurrenceTimeZone: 'Asia/Tokyo',
  });
  expect(toDooDraftPayload(draft, 'Asia/Shanghai')).toMatchObject({
    due: { date: '2026-12-16', time: '08:30', timeZone: 'Asia/Shanghai', timeMode: 'floating' },
    plan: { date: '2026-12-15', time: '22:30', timeZone: 'America/New_York' },
    recurrence: { time: '22:30', timeZone: 'Asia/Shanghai', timeMode: 'floating' },
  });

  draft.dueTime = '';
  draft.planTime = '';
  const allDay = toDooDraftPayload(draft, 'Asia/Shanghai');
  expect(allDay.due).toEqual({ date: '2026-12-16', time: null, timeZone: 'Asia/Shanghai' });
  expect(allDay.plan).toEqual({ date: '2026-12-15', time: null, timeZone: 'Asia/Shanghai' });
  expect(allDay.recurrence).not.toHaveProperty('timeMode');
});

test('repetition inherits the timed deadline when a plan lacks a time', () => {
  const draft = createToDooWorkbench(async () => undefined).newTaskDraft();
  Object.assign(draft, {
    dueDate: '2026-12-16',
    dueTime: '09:00',
    dueTimeMode: 'floating',
    planDate: '2026-12-15',
    frequency: 'daily',
  });
  const rule = () => toDooDraftPayload(draft, 'Asia/Shanghai').recurrence;
  expect(rule()).toMatchObject({
    anchorDate: '2026-12-16',
    time: '09:00',
    timeZone: 'Asia/Shanghai',
    timeMode: 'floating',
  });

  draft.recurrenceTimeZone = 'Europe/London';
  expect(rule()).toMatchObject({ anchorDate: '2026-12-16', time: '09:00', timeZone: 'Europe/London' });
  expect(rule()).not.toHaveProperty('timeMode');

  draft.recurrenceTimeZone = '';
  draft.dueTimeMode = 'fixed';
  draft.dueTimeZone = 'America/New_York';
  expect(rule()).toMatchObject({ anchorDate: '2026-12-16', time: '09:00', timeZone: 'America/New_York' });

  draft.planTime = '18:15';
  draft.planTimeZone = 'Asia/Tokyo';
  expect(rule()).toMatchObject({ anchorDate: '2026-12-15', time: '18:15', timeZone: 'Asia/Tokyo' });
});

test('every supported effective direct filter is visible in a readable summary', () => {
  const summary = (presentation as any).toDooFilterSummary({
    query: '报告',
    listIds: ['work'],
    tagIds: ['tag'],
    statuses: ['blocked'],
    priorities: ['high'],
    importance: 'important',
    from: '2026-11-01',
    to: '2026-11-03',
    dueBefore: '2026-10-30',
    unscheduled: true,
    hasEvidence: false,
    includeDeleted: true,
    includeArchived: true,
    leafOnly: true,
    group: { operator: 'and', conditions: [{ field: 'priority', operator: 'is', value: 'high' }] },
  });
  expect(summary.join(' · ')).toMatch(
    /报告.*work.*tag.*受阻.*高.*重要.*2026-11-01.*2026-11-03.*2026-10-30.*未安排.*无成果.*回收.*归档.*叶.*优先级/,
  );
});

test('empty saved-view arrays follow the workbench request normalization and do not claim active conditions', async () => {
  const requests: string[] = [];
  const model = createToDooWorkbench(async (url) => {
    requests.push(url);
    return undefined;
  });
  const saved = { listIds: [], tagIds: [], statuses: [], priorities: [] };
  model.state.filter = saved;
  await model.load({ filter: saved });
  expect(JSON.parse(new URL(requests[0]!, 'http://local').searchParams.get('filter')!)).toEqual({});
  expect(presentation.toDooFilterSummary(saved)).toEqual([]);
  expect(
    presentation.toDooFilterSummary(
      { listIds: ['work'], tagIds: ['red'] },
      { lists: [{ id: 'work', name: '工作' }], tags: [{ id: 'red', name: '紧急' }] },
    ),
  ).toEqual(['清单：工作', '标签：紧急']);
});

test('a pristine task placeholder accepts review context while real draft input stays intact', () => {
  const model = createToDooWorkbench(async () => undefined);
  const empty = model.newTaskDraft();
  const source = '来自复盘「阅读回顾」';
  const next = model.newTaskDraft(undefined, null, { description: source });
  expect(next.description).toBe(source);
  expect(next.recurrenceId).toBe(empty.recurrenceId);
  next.title = '保留已输入的下一步';
  expect(
    model.newTaskDraft(undefined, null, { title: '另一个任务', description: '另一篇复盘' }),
  ).toBe(next);
  expect(next.title).toBe('保留已输入的下一步');
  expect(next.description).toBe(source);
  const scheduled = model.newTaskDraft(undefined, 'work', { planDate: '2030-05-17' });
  scheduled.planDate = '2030-05-18';
  expect(model.newTaskDraft(undefined, 'work', { description: '不覆盖已改日期' })).toBe(scheduled);
  expect(scheduled.planDate).toBe('2030-05-18');
});
