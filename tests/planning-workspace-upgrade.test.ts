import { expect, it } from 'vitest';
import { readWorkspaceRoute } from '../apps/web/navigation';
import { schedule } from '../apps/web/studio/planning';
import { toDooEntitySchemas as schemas, type ToDooSnapshot } from '../shared/to-doo-contracts';

const day = '2027-01-05';
const stamp = day + 'T00:00:00.000Z';
const base = (id: string) => ({ id, revision: 'rev-' + id, createdAt: stamp, updatedAt: stamp });

function fixture() {
  return {
    settings: schemas.settings.parse({ ...base('settings'), timeZone: 'UTC' }),
    tasks: [
      schemas.task.parse({ ...base('design'), title: '审阅草图' }),
      schemas.task.parse({
        ...base('review'),
        title: '审核',
        dependencies: [{ taskId: 'design' }],
      }),
      schemas.task.parse({ ...base('other'), title: '整理会务' }),
    ],
    occurrences: [
      ['sketch', 'design'],
      ['later', 'design'],
      ['follow', 'review'],
      ['unrelated', 'other'],
    ].map(([id, taskId]) =>
      schemas.occurrence.parse({ ...base(id), taskId, cycleKey: id, scheduleRevision: 'current' }),
    ),
    timeBlocks: [],
    calendarEvents: [],
    focusSessions: [],
  } as unknown as ToDooSnapshot;
}
const options = { day, from: 540, until: 1080, includeFollowers: true };

it('the selected execution period excludes sibling occurrences and unrelated tasks', () => {
  const input = fixture();
  const plan = schedule(input, { ...options, occurrenceIds: new Set(['sketch']) });
  expect(plan.changes.map((c) => c.occurrenceId)).toEqual(['sketch']);
  expect(schedule(input, { ...options, occurrenceIds: new Set() }).changes).toHaveLength(0);
  expect(
    schedule(input, {
      ...options,
      occurrenceIds: new Set(['unrelated']),
      taskIds: new Set(['design']),
    }).changes,
  ).toHaveLength(0);
});

it('a dependency is scheduled only if both periods are selected', () => {
  const input = fixture();
  input.occurrences = input.occurrences.filter((o) => o.id !== 'later');
  const pending = schedule(input, { ...options, occurrenceIds: new Set(['follow']) });
  expect(pending.changes).toHaveLength(0);
  expect(pending.skipped).toHaveLength(1);
  const linked = schedule(input, { ...options, occurrenceIds: new Set(['follow', 'sketch']) });
  expect(linked.changes.map((c) => c.occurrenceId)).toEqual(['sketch', 'follow']);
});

it('only graph routes consume a valid graph note id', () => {
  const read = (query: string) => readWorkspaceRoute('https://example.invalid/?view=apps&' + query);
  expect(read('app=graph&tool=relations&graphNote=id_1')).toMatchObject({
    graphNote: 'id_1',
    tool: 'relations',
  });
  expect(read('app=graph&graphNote=id_1')).toMatchObject({ graphNote: 'id_1' });
  expect(read('app=graph&graphNote=notes%2Fsecret')).not.toHaveProperty('graphNote');
  expect(read('app=projects&graphNote=id_1')).not.toHaveProperty('graphNote');
});
