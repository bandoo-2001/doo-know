import { describe, expect, it } from 'vitest';
import { toDooEntitySchemas as schemas, type ToDooSnapshot } from '../shared/to-doo-contracts';
import { studioDay } from '../apps/web/studio/today';

const now = new Date('2027-01-05T00:30:00.000Z');
const day = '2027-01-05';
function base(id: string) {
  return { id, revision: 'rev-' + id, createdAt: now.toISOString(), updatedAt: now.toISOString() };
}
function state(extra: Partial<ToDooSnapshot>) {
  return {
    settings: schemas.settings.parse({ ...base('settings'), timeZone: 'UTC' }),
    habits: [],
    habitEntries: [],
    tasks: [],
    occurrences: [],
    timeBlocks: [],
    calendarEvents: [],
    ...extra,
  } as ToDooSnapshot;
}

describe('today workbench', () => {
  it('keeps individual planned instances and converts local, overnight and all-day dates', () => {
    const start = { date: '2027-01-04', time: '23:45', timeZone: 'UTC' };
    const occurrence = (id: string, extra: object = {}) =>
      schemas.occurrence.parse({
        ...base(id),
        taskId: 'task',
        cycleKey: id,
        scheduleRevision: 'rev',
        ...extra,
      });
    const data = state({
      tasks: [schemas.task.parse({ ...base('task'), title: '测试计划' })],
      occurrences: [
        occurrence('overnight'),
        occurrence('dateOnly'),
        occurrence('converted', { due: { ...start, timeZone: 'America/New_York' } }),
        occurrence('tomorrow', { due: { ...start, date: day, timeZone: 'America/New_York' } }),
        occurrence('done', { status: 'done', scheduledDate: day }),
      ],
      timeBlocks: [
        schemas.timeBlock.parse({
          ...base('block'),
          occurrenceId: 'overnight',
          start,
          durationMinutes: 60,
        }),
        schemas.timeBlock.parse({
          ...base('reserved'),
          occurrenceId: 'dateOnly',
          start: { date: day, time: null, timeZone: 'UTC' },
        }),
      ],
      calendarEvents: [
        schemas.calendarEvent.parse({
          ...base('holiday'),
          uid: 'holiday',
          title: '假期',
          start: { date: day, time: null, timeZone: 'UTC' },
          allDay: true,
        }),
      ],
    });
    const result = studioDay(data, now);
    expect(result.today).toBe(day);
    expect(result.due.map((x) => x.id)).toEqual(['overnight', 'dateOnly', 'converted']);
    expect(result.schedule).toMatchObject([
      { title: '测试计划', time: '00:00' },
      { title: '假期', time: '全天' },
    ]);
  });
  it('uses each habit clock and skips pauses, non-scheduled and deleted entries', () => {
    const habit = (id: string, extra: object = {}) =>
      schemas.habit.parse({ ...base(id), name: id, startDate: '2027-01-01', ...extra });
    const data = state({
      habits: [
        habit('pause', { pausedDates: [day] }),
        habit('monday', { weekdays: [1] }),
        habit('local'),
        habit('west', { timeZone: 'America/Los_Angeles', weekdays: [1] }),
      ],
      habitEntries: [
        schemas.habitEntry.parse({
          ...base('entry'),
          habitId: 'local',
          localDate: day,
          amount: 1,
          occurredAt: now.toISOString(),
          deletedAt: now.toISOString(),
        }),
      ],
    });
    expect(studioDay(data, now).habits).toMatchObject([
      { name: 'local', date: day, status: '待打卡' },
      { name: 'west', date: '2027-01-04', status: '待打卡' },
    ]);
  });
});

it('loads linked appointments outside the default time window without rewriting the planner snapshot', async () => {
  const { loadAgendaLinks, projectAgenda } = await import('../apps/web/studio/project-agenda');
  const original = { ...state({}), version: 'v1', datasetId: 'A' };
  const project = {
    id: 'p',
    name: '远期',
    tasks: [],
    notes: [],
    files: [],
    calendar: ['block:linked', 'event:unavailable'],
    journal: [],
  };
  const block = schemas.timeBlock.parse({
    ...base('linked'),
    start: { timeZone: 'UTC', date: '2035-03-09', time: '08:45' },
  });
  const result = await loadAgendaLinks(original, [project], async (url) => {
    expect(new URL(url, 'http://localhost').searchParams.get('ids')).toBe('linked,unavailable');
    return { ...original, timeBlocks: [block] };
  });
  expect(original.timeBlocks).toEqual([]);
  const agenda = projectAgenda(project, result);
  expect(agenda.appointments).toMatchObject([
    { key: 'block:linked', date: '2035-03-09', time: '08:45' },
  ]);
  expect(agenda.unavailable).toEqual(['event:unavailable']);
  await expect(
    loadAgendaLinks(original, [project], async () => ({ ...original, datasetId: 'B' })),
  ).rejects.toThrow('已变化');
  await expect(
    loadAgendaLinks(original, [project], async () => ({ ...original, version: 'v2' })),
  ).rejects.toThrow('已变化');
});
