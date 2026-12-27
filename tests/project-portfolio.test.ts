import { expect, it } from 'vitest';
import { projectPortfolio } from '../apps/web/studio/project-portfolio';
import { toDooEntitySchemas as schemas, type ToDooSnapshot } from '../shared/to-doo-contracts';
import type { Project } from '../apps/web/studio/project-agenda';

const project = (id: string): Project => ({
  id,
  name: id,
  notes: [],
  files: [],
  tasks: [],
  journal: [],
});
const at = '2026-01-07T17:01:00Z';
const base = (id: string) => ({ id, revision: 'rev-' + id, createdAt: at, updatedAt: at });
it('project overview uses workspace days, current periods, and distinguishes missing activity', () => {
  const rows = (taskId: string, id: string, day: string, time: string | null, extra = {}) =>
    schemas.occurrence.parse({
      ...base(id),
      taskId,
      cycleKey: id,
      scheduleRevision: 'schedule',
      due: { date: day, time, timeZone: 'UTC' },
      ...extra,
    });
  const snapshot = {
    settings: schemas.settings.parse({ ...base('settings'), timeZone: 'Asia/Shanghai' }),
    tasks: ['work', 'archived'].map((id) =>
      schemas.task.parse({
        ...base(id),
        title: id,
        ...(id === 'archived' ? { archivedAt: at } : {}),
      }),
    ),
    occurrences: [
      rows('work', 'late', '2026-01-07', '16:30'),
      rows('work', 'later', '2026-01-07', '18:30'),
      rows('work', 'today', '2026-01-08', null),
      rows('work', 'cancel', '2026-01-05', null, { status: 'cancelled' }),
      rows('work', 'done', '2026-01-07', null, {
        status: 'done',
        completedAt: '2026-01-05T20:00:00Z',
      }),
      rows('archived', 'old', '2026-01-05', null),
    ],
    timeBlocks: [],
    focusSessions: [],
  } as unknown as ToDooSnapshot;
  const a = project('project-a');
  a.tasks = ['work', 'archived', 'missing'];
  a.journal = [{ at: '2026-01-02T01:00:00Z', text: '手写记录' }];
  const [active, empty] = projectPortfolio([a, project('empty')], [], snapshot, new Date(at));
  expect(active.next?.occurrence).toBe('late');
  expect(active.overdue.map((row) => row.occurrence)).toEqual(['late']);
  expect(active.open).toBe(3);
  expect(active.idleDays).toBe(2);
  expect(active.lastDay).toBe('2026-01-06');
  expect(empty.idleDays).toBeUndefined();
  expect(empty.next).toBeUndefined();
});
