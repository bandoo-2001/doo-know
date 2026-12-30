import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../packages/core/db';
import { noteService } from '../packages/core/notes';
import { createToDooService } from '../packages/core/to-doo/service';

let root: string;
let db: ReturnType<typeof openDatabase>;
let service: ReturnType<typeof createToDooService>;
const command = (action: string, payload: unknown) =>
  service.command({ requestId: randomUUID(), action, payload });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'to-doo-domain-regressions-'));
  const config = {
    knowledgeRoot: join(root, 'knowledge'),
    dataRoot: join(root, 'data'),
    origin: 'http://localhost:3010',
    secret: 'test-only-secret',
  };
  await mkdir(config.knowledgeRoot);
  db = openDatabase(config.dataRoot);
  service = createToDooService(config, db, noteService(config, db));
});

afterEach(async () => {
  vi.useRealTimers();
  service?.close();
  if (db?.open) db.close();
  await rm(root, { recursive: true, force: true });
});

const list = (autoCompleteParents = true) =>
  command('save_entity', { kind: 'list', entity: { name: 'Study', autoCompleteParents } }).ids[0];
const task = (listId: string, parentTaskId?: string, fields = {}) =>
  command('create_task', { title: 'Class', listId, parentTaskId, ...fields }).ids[0];
const rows = (taskId: string) =>
  service.snapshot({ all: true }).occurrences.filter((o) => o.taskId === taskId);
const status = (id: string, value = 'done', index = 0) => {
  const o = rows(id)[index];
  return command('set_occurrence_status', {
    id: o.id,
    expectedRevision: o.revision,
    status: value,
  });
};

it('requires opt-in and waits for all siblings, including the last practice', () => {
  const off = list(false),
    manual = task(off);
  status(task(off, manual));
  expect(rows(manual)[0].status).toBe('todo');
  const l = list(),
    day = task(l),
    course = task(l, day),
    practice = task(l, day);
  status(course);
  expect(rows(day)[0].status).toBe('todo');
  const old = rows(practice)[0];
  const input = {
    requestId: randomUUID(),
    action: 'set_occurrence_status',
    payload: { id: old.id, expectedRevision: old.revision, status: 'done' },
  };
  const r = service.command(input);
  expect(r.changed.filter((c) => c.kind === 'occurrence')).toHaveLength(2);
  expect(rows(day)[0].status).toBe('done');
  expect(service.command(input).replayed).toBe(true);
  expect(() => statusWithStale()).toThrow();
  function statusWithStale() {
    service.command({ ...input, requestId: randomUUID() });
  }
  status(course, 'todo');
  expect(rows(day)[0]).toMatchObject({ status: 'todo', completedAt: null });
  expect(rows(practice)[0].status).toBe('done');
});
it('uses the same transaction through multiple levels, and reopens on a new child', () => {
  const l = list(),
    top = task(l),
    middle = task(l, top),
    leaf = task(l, middle);
  const original = rows(leaf)[0];
  command('save_entity', {
    kind: 'occurrence',
    entity: { ...original, status: 'done' },
    expectedRevision: original.revision,
  });
  expect([top, middle, leaf].map((t) => rows(t)[0].status)).toEqual(['done', 'done', 'done']);
  task(l, middle);
  expect([top, middle, leaf].map((t) => rows(t)[0].status)).toEqual(['todo', 'todo', 'done']);
});
it('does not convert an entirely skipped or cancelled family to completed', () => {
  const l = list(),
    top = task(l),
    a = task(l, top),
    b = task(l, top);
  status(a, 'skipped');
  status(b, 'cancelled');
  expect(rows(top)[0].status).toBe('todo');
  status(a);
  expect(rows(top)[0].status).toBe('done');
  status(b, 'doing');
  expect(rows(top)[0].status).toBe('todo');
  status(b, 'skipped');
  expect(rows(top)[0].status).toBe('done');
});
it('does not complete a different cycle and creates exactly one after-completion successor', () => {
  const l = list();
  const parent = task(l, undefined, {
    recurrence: {
      id: 'repeat',
      frequency: 'after_completion',
      interval: 1,
      anchorDate: '2026-10-29',
      timeZone: 'UTC',
    },
  });
  const a = task(l, parent),
    b = task(l, parent);
  status(a);
  status(b);
  for (const id of [parent, a, b])
    expect(
      rows(id)
        .map((o) => o.status)
        .sort(),
    ).toEqual(['done', 'todo']);
  const target = rows(a).find((o) => o.status === 'done')!;
  command('set_occurrence_status', {
    id: target.id,
    expectedRevision: target.revision,
    status: 'todo',
  });
  command('set_occurrence_status', {
    id: target.id,
    expectedRevision: service.getEntity('occurrence', target.id)!.revision,
    status: 'done',
  });
  expect(rows(parent)).toHaveLength(2);
});

it('completes exactly the affected day after a child batch', () => {
  const l = list(),
    day = task(l),
    other = task(l),
    a = task(l, day),
    b = task(l, day);
  task(l, other);
  const children = [rows(a)[0], rows(b)[0]];
  const ids = [a, b];
  const expectedRevisions = Object.fromEntries([
    ...ids.map((id) => [id, service.getEntity('task', id)!.revision]),
    ...children.map((o) => [o.id, o.revision]),
  ]);
  command('batch_tasks', {
    operation: 'complete',
    ids,
    occurrenceIds: children.map((o) => o.id),
    expectedRevisions,
  });
  expect(rows(day)[0].status).toBe('done');
  expect(rows(other)[0].status).toBe('todo');
});
it('keeps daily cycles independent even if their child statuses differ', () => {
  const l = list(),
    day = task(l, undefined, {
      recurrence: { id: 'daily', anchorDate: '2026-12-30', frequency: 'daily', count: 2 },
    });
  const a = task(l, day),
    b = task(l, day);
  status(a, 'done', 0);
  status(b, 'done', 1);
  expect(rows(day).every((o) => o.status === 'todo')).toBeTruthy();
  status(a, 'done', 1);
  const done = rows(day).filter((o) => o.status === 'done');
  expect(done).toHaveLength(1);
  expect(done[0].cycleKey).toEqual(rows(b)[1].cycleKey);
});
