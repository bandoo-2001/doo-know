import { expect, it } from 'vitest';
import { toDooEntitySchemas as schemas, type ToDooSnapshot } from '../shared/to-doo-contracts';

const now = new Date('2027-01-05T00:30:00.000Z');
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

it('resolves linked lists from current tasks and keeps explicit task links independent', async () => {
  const { projectTaskIds } = await import('../apps/web/studio/project-agenda');
  const task = (id: string, listId: string, extra = {}) =>
    schemas.task.parse({ ...base(id), title: id, listId, ...extra });
  const project = { tasks: ['explicit'], listIds: ['study'] };
  const current = [
    task('explicit', 'study'),
    task('live', 'study'),
    task('other', 'work'),
    task('archived', 'study', { archivedAt: now.toISOString() }),
    task('deleted', 'study', { deletedAt: now.toISOString() }),
  ];
  expect([...projectTaskIds(project, current)]).toEqual(['explicit', 'live']);
  expect([
    ...projectTaskIds(
      project,
      current.map((t) => ({ ...t, listId: 'work' })),
    ),
  ]).toEqual(['explicit']);
  expect(project.tasks).toEqual(['explicit']);
});
