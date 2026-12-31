import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createToDooWorkbench } from '../apps/web/to-doo-workbench';
import { toDooQuickFilter } from '../apps/web/to-doo-presentation';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';

let fixture: Fixture;
let headers: Awaited<ReturnType<typeof loginFixtureOwner>>;
beforeEach(async () => {
  fixture = await createFixture();
  headers = await loginFixtureOwner(fixture);
});
afterEach(async () => fixture?.close());

async function send(url: string, method = 'GET', payload?: unknown) {
  const response = await fixture.app.inject({
    method: method as 'POST' | 'GET',
    url,
    headers,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  if (response.statusCode >= 400)
    throw Object.assign(new Error(response.json().error), { status: response.statusCode });
  return response.json();
}
const command = (action: string, payload: object) =>
  send('/api/to-doo/commands', 'POST', { action, payload, requestId: randomUUID() });

function workspace() {
  const calls: { method: string; url: string; data: any }[] = [];
  const model = createToDooWorkbench(
    async (url, method = 'GET', body) => {
      const data = await send(url, method, body);
      calls.push({ method, url, data: structuredClone(data) });
      return data;
    },
    { workspace: true },
  );
  return { model, calls };
}

it('only loads the requested collections, checks cached versions, and keeps the default API intact', async () => {
  await command('create_task', { title: '任务一' });
  const { model, calls } = workspace();
  await model.load({ view: 'tasks' });
  await model.ensureListCatalog();
  expect(calls).toHaveLength(1);
  await model.load({ view: 'settings' });
  expect(model.state.snapshot?.tasks).toHaveLength(0);
  expect(model.state.snapshot?.occurrences).toHaveLength(0);
  expect((await send('/api/to-doo/state?view=settings')).tasks).toHaveLength(1);
  await model.load({ view: 'tasks' });
  expect(calls.at(-1)?.data).toEqual({ unchanged: true });
  expect(model.items()).toHaveLength(1);
  await command('create_task', { title: '另一台设备添加的任务' });
  await model.load({ view: 'tasks' });
  expect(model.items()).toHaveLength(2);
  await model.load({ view: 'notifications', sort: 'recent', raisedOnly: true });
  expect(model.state.snapshot?.tasks).toHaveLength(0);
  expect(model.state.snapshot?.collectionPages?.reminderEvent).toBeDefined();
});

it('loads undated descendants in Today before paging, including after search, completion and reopening', async () => {
  const today = { date: '2026-12-30', time: null, timeZone: 'UTC' };
  const tomorrow = { ...today, date: '2026-12-31' };
  const listId = (await command('save_entity', {
    kind: 'list', entity: { name: '备考', autoCompleteParents: true },
  })).ids[0];
  const create = (title: string, fields: object = {}) =>
    command('create_task', { title, listId, ...fields }).then(result => result.ids[0]);
  const parentTaskId = await create('今日课程', { plan: today });
  const child = await create('阅读', { parentTaskId });
  await create('练习', { parentTaskId: child });
  await create('明天的计划', { parentTaskId, plan: tomorrow });
  await create('明天截止', { parentTaskId, due: tomorrow });
  await create('已完成', { parentTaskId, initialStatus: 'done' });
  await create('无日期的其他任务');
  const other = await create('明天课程', { due: tomorrow });
  await create('明天的子任务', { parentTaskId: other });

  const { model, calls } = workspace();
  const filter = toDooQuickFilter({}, 'today', today.date);
  model.state.filter = filter;
  await model.load({ view: 'tasks', filter, limit: 1 });
  expect(model.state.error).toBe('');
  expect(calls[0].data.collectionPages.task.total).toBe(3);
  expect(calls[0].data.collectionPages.occurrence.total).toBe(3);
  expect(model.items().map(row => [row.title, row.depth])).toEqual([
    ['今日课程', 0], ['阅读', 1], ['练习', 2],
  ]);
  await model.nextCollectionPage('task');
  expect(model.items()).toHaveLength(3);
  const exercise = model.items()[2];
  expect(exercise.date).toBe('');
  expect(exercise.occurrence).toMatchObject({ due: null, scheduledDate: null });
  await model.setStatus(exercise.key, 'done');
  expect(model.items().map(row => row.title)).toEqual(['今日课程']);
  await model.ensureTask(parentTaskId);
  expect(model.items().map(row => row.title)).toEqual(['今日课程']);
  await model.setStatus(exercise.key, 'todo');
  expect(model.state.error).toBe('');
  expect(model.items().map(row => row.title)).toEqual(['今日课程', '阅读', '练习']);

  model.state.filter = { ...filter, query: '练习' };
  await model.load({ view: 'tasks', filter: model.state.filter });
  expect(model.items().map(row => row.title)).toEqual(['练习']);
  model.state.filter = { from: today.date, to: today.date };
  await model.load({ view: 'tasks', filter: model.state.filter });
  expect(model.items().map(row => row.title)).toEqual(['今日课程']);
});

it('completes and undoes a leaf with one POST apiece, retaining unaffected rows and the task cursor', async () => {
  await command('create_task', { title: '一' });
  await command('create_task', { title: '二' });
  const { model, calls } = workspace();
  await model.load({ view: 'tasks', limit: 1 });
  const target = model.items()[0],
    other = model.items()[1];
  expect(other).toBeDefined();
  expect(model.state.snapshot?.collectionPages?.task?.nextCursor).toBeTruthy();
  calls.length = 0;
  expect(await model.prepareTaskAction([target.task.id])).toEqual([]);
  expect(await model.statusChildCount(target.task.id)).toBe(0);
  await model.setStatus(target.occurrence!.id, 'done');
  expect(calls.map((r) => r.method)).toEqual(['POST']);
  expect(calls[0].data.snapshot.tasks).toHaveLength(0);
  expect(calls[0].data.snapshot.occurrences).toHaveLength(1);
  expect(model.items().find((item) => item.key === target.key)?.status).toBe('done');
  expect(model.items().find((item) => item.key === other.key)?.task).toBe(other.task);
  expect(model.state.completionFeedback?.undoable).toBe(true);
  await model.undoCompletion();
  expect(calls.map((r) => r.method)).toEqual(['POST', 'POST']);
  expect(model.items().find((item) => item.key === target.key)?.status).toBe('todo');
  await model.nextCollectionPage('task');
  expect(model.state.error).toBe('');
  expect(model.state.snapshot?.collectionPages?.task?.nextCursor).toBeNull();
  expect(model.items()).toHaveLength(2);
});

it('does not complete a former leaf when a child appeared after loading', async () => {
  const parent = await command('create_task', { title: '父任务' });
  const { model } = workspace();
  await model.load({ view: 'tasks' });
  const target = model.items()[0].occurrence!;
  expect(await model.statusChildCount(parent.ids[0])).toBe(0);
  await command('create_task', { title: '并发新增', parentTaskId: parent.ids[0] });
  expect(await model.setStatus(target.id, 'done')).toBeUndefined();
  expect(model.state.error).toContain('子任务');
  expect(model.state.pendingMutation).toBeNull();
  expect((await send('/api/to-doo/state')).occurrences.map((o: any) => o.status)).toEqual([
    'todo',
    'todo',
  ]);
  await model.load();
  expect(await model.statusChildCount(parent.ids[0])).toBe(1);
  expect(await model.setStatus(target.id, 'done', true)).toBeTruthy();
  expect(model.items().every((item) => item.status === 'done')).toBe(true);
});

it('preserves an unrelated concurrent edit, handles filtered completion and reuses the same receipt on retry', async () => {
  const first = await command('create_task', { title: '一' });
  const { model } = workspace();
  model.state.filter = { statuses: ['todo'] };
  await model.load({ view: 'tasks', filter: model.state.filter });
  await command('create_task', { title: '并发新增' });
  const id = first.snapshot.occurrences[0].id;
  await model.setStatus(id, 'done');
  expect(model.items().map((i) => i.title)).toEqual(['并发新增']);
  await model.undoCompletion();
  expect(
    model
      .items()
      .map((i) => i.title)
      .sort(),
  ).toEqual(['一', '并发新增'].sort());
  const snapshot = model.state.snapshot!;
  const input = { action: 'create_task', payload: { title: '只写一次' }, requestId: randomUUID() };
  const response = await send('/api/to-doo/commands', 'POST', {
    ...input,
    workspace: {
      datasetId: snapshot.datasetId,
      version: snapshot.version,
      query: { view: 'tasks', limit: 200 },
    },
  });
  const retry = await send('/api/to-doo/commands', 'POST', input);
  expect(retry.replayed).toBe(true);
  expect(retry.ids).toEqual(response.ids);
});

it('shares an in-flight page read and aborts it when navigation supersedes it', async () => {
  const snapshots = await send('/api/to-doo/state');
  const calls: string[] = [];
  const model = createToDooWorkbench(
    async (url, _, __, opts) => {
      const view = new URL(url, 'http://fixture').searchParams.get('view')!;
      calls.push(view);
      if (view === 'tasks')
        return new Promise((_, reject) =>
          opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true,
          }),
        );
      return snapshots;
    },
    { workspace: true },
  );
  const a = model.load({ view: 'tasks' });
  const b = model.load({ view: 'tasks' });
  await model.load({ view: 'settings' });
  await Promise.all([a, b]);
  expect(calls).toEqual(['tasks', 'settings']);
  expect(model.state.error).toBe('');
  expect(model.state.query.view).toBe('settings');
});

it('keeps create, edit, batch move and delete scoped to one write for visible leaves', async () => {
  const list = await command('save_entity', { kind: 'list', entity: { name: '目标清单' } });
  await command('create_task', { title: '任务一' });
  const { model, calls } = workspace();
  await model.load({ view: 'tasks' });
  calls.length = 0;
  await model.createTask({ title: '任务二' });
  expect(model.items()).toHaveLength(2);
  model.draft()!.task.title = '已编辑';
  await model.saveTask();
  expect(model.items().some((i) => i.title === '已编辑')).toBe(true);
  const ids = model.items().map((i) => i.task.id);
  await model.moveTasks(ids, list.ids[0]);
  expect(model.items().every((i) => i.task.listId === list.ids[0])).toBe(true);
  await model.batchTasks(ids, 'delete');
  expect(model.state.error).toBe('');
  expect(model.items()).toHaveLength(0);
  expect(calls.map((r) => r.method)).toEqual(['POST', 'POST', 'POST', 'POST']);
});

it('keeps the loaded page extent and the original cursor size after a write', async () => {
  await command('import_entities', {
    entities: Array.from({ length: 7 }, (_, i) => [
      { kind: 'task', entity: { id: 'item-' + i, title: '任务' + i } },
      {
        kind: 'occurrence',
        entity: { id: 'row-' + i, taskId: 'item-' + i, cycleKey: 'once', scheduleRevision: 'test' },
      },
    ]).flat(),
  });
  const { model, calls } = workspace();
  await model.load({ view: 'tasks', limit: 2 });
  await model.nextCollectionPage('task');
  for (const [i, expected] of [
    [0, 6],
    [1, 7],
  ]) {
    calls.length = 0;
    expect(await model.statusChildCount('item-' + i)).toBe(0);
    await model.setStatus('row-' + i, 'done');
    expect(calls.map((r) => r.method)).toEqual(['POST']);
    expect(model.state.snapshot?.collectionPages?.task?.limit).toBe(2);
    await model.nextCollectionPage('task');
    expect(model.state.error).toBe('');
    expect(calls[1].data.tasks.at(-1).id).toBe('item-' + (expected - 1));
  }
  expect(model.state.snapshot?.collectionPages?.task?.nextCursor).toBeNull();
});

it('rolls back a rejected toggle and continues with the next execution', async () => {
  await command('create_task', { title: '没保存' });
  await command('create_task', { title: '已保存' });
  let posts = 0;
  const model = createToDooWorkbench(
    async (url, method, body) => {
      if (method === 'POST' && ++posts === 1)
        throw Object.assign(new Error('拒绝第一项'), { status: 400 });
      return send(url, method, body);
    },
    { workspace: true },
  );
  await model.load({ view: 'tasks' });
  const jobs = model.items().map(({ occurrence }) =>
    model.queueToggle(occurrence!, true, async () => {
      await model.setStatus(occurrence!.id, 'done');
    }),
  );
  await Promise.all(jobs);
  expect(posts).toBe(2);
  expect(model.state.toggles.size).toBe(0);
  expect(model.state.localWarning).toContain('拒绝第一项');
  expect(Object.fromEntries(model.items().map((row) => [row.title, row.status]))).toEqual({
    没保存: 'todo',
    已保存: 'done',
  });
});

it('refreshes the loaded prefix if a different client changed the first page before paging', async () => {
  for (const name of ['甲', '乙', '丙']) await command('create_task', { title: name });
  const { model, calls } = workspace();
  await model.load({ view: 'tasks', limit: 1 });
  const first = model.items()[0].task;
  await command('update_task', {
    id: first.id,
    expectedRevision: first.revision,
    patch: { title: '另一设备的标题' },
  });
  await model.nextCollectionPage('task');
  expect(model.state.error).toBe('');
  expect(model.state.snapshot?.tasks.find((t) => t.id === first.id)?.title).toBe('另一设备的标题');
  expect(model.state.snapshot?.collectionPages?.task?.nextCursor).toBeTruthy();
  calls.length = 0;
  await model.setStatus(model.items()[1].occurrence!.id, 'done');
  expect(calls.map((call) => call.method)).toEqual(['POST']);
  await model.nextCollectionPage('task');
  expect(model.state.snapshot?.collectionPages?.task?.nextCursor).toBeNull();
  expect(model.state.snapshot?.tasks.find((t) => t.id === first.id)?.title).toBe('另一设备的标题');
});

it('compresses large projected reads only for clients accepting gzip', async () => {
  const { gunzipSync } = await import('node:zlib');
  await command('create_task', { title: '测试压缩', description: 'abc'.repeat(3000) });
  const url = '/api/to-doo/state?view=tasks&workspace=1';
  const read = (encoding: string) =>
    fixture.app.inject({ url, headers: { ...headers, 'accept-encoding': encoding } });
  const gzip = await read('br, gzip');
  expect(gzip.headers['content-encoding']).toBe('gzip');
  const original = await read('gzip;q=0');
  expect(original.headers['content-encoding']).toBeUndefined();
  expect(JSON.parse(gunzipSync(gzip.rawPayload).toString()).tasks).toEqual(original.json().tasks);
  expect(gzip.rawPayload.length).toBeLessThan(original.rawPayload.length);
});
