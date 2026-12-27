import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFixture, loginFixtureOwner } from './support/fixture';
import type { ToDooSnapshot } from '../shared/to-doo-contracts';
import type { StudioPlanPage } from '../shared/to-doo-studio-plans';
import { dayOffset, schedule } from '../apps/web/studio/planning';

it('matches the original plan receipt, restores date-only blocks once and skips later edits', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const post = async (url: string, payload: Record<string, unknown>, expected = 200) => {
      const response = await f.app.inject({ headers, url, payload, method: 'POST' });
      expect(response.statusCode, response.body.slice(0, 180)).toBe(expected);
      return response.json();
    };
    const command = (action: string, payload: object) =>
      post('/api/to-doo/commands', { action, payload, requestId: randomUUID() });
    const read = async () =>
      (
        await f.app.inject({
          headers,
          url: '/api/to-doo/state?kinds=task,occurrence,calendarEvent,timeBlock',
        })
      ).json<ToDooSnapshot>();
    const { scope } = (await f.app.inject({ headers, url: '/api/studio' })).json();
    const initial = await read();
    const day = dayOffset(initial.now.slice(0, 10), 4);
    const plan = { date: day, time: null, timeZone: initial.settings.timeZone };
    await command('create_task', { title: '待定时段', estimateMinutes: 25, plan });
    await command('create_task', { title: '新增时段', estimateMinutes: 20 });
    await command('create_task', { title: '手动调整', estimateMinutes: 30 });
    const before = await read();
    const { datasetId, version } = before;
    const changes = schedule(before, { day, from: 540, until: 1050 }).changes;
    expect(changes).toHaveLength(3);
    const { preview } = await post('/api/studio/planning/preview', {
      datasetId,
      version,
      scope,
      changes,
      requestId: randomUUID(),
    });
    const payload = { datasetId, version, scope, plan: preview, requestId: randomUUID() };
    const saved = await post('/api/studio/planning/apply', payload);
    expect(saved.replayed).toBe(false);
    expect((await post('/api/studio/planning/apply', payload)).replayed).toBe(true);
    const history = async () => {
      const res = await f.app.inject({
        headers,
        url: '/api/studio/planning/history?datasetId=' + datasetId + '&scope=' + scope,
      });
      expect(res.statusCode, res.body.slice(0, 130)).toBe(200);
      return res.json<StudioPlanPage>();
    };
    const batches = (await history()).batches;
    expect(batches).toHaveLength(1);
    const batch = batches[0];
    expect(batch.id).toBe(payload.requestId);
    expect(batch.entries.filter((e) => e.state === 'ready')).toHaveLength(3);
    expect(batch.entries.find((e) => e.previous)?.previous?.start).toMatchObject(plan);
    const editedId = batch.entries.find((e) => e.title === '手动调整')!.blockId;
    const current = (await read()).timeBlocks.find((b) => b.id === editedId)!;
    await command('save_entity', {
      kind: 'timeBlock',
      entity: { ...current, start: { ...current.start, time: '16:00' } },
      expectedRevision: current.revision,
    });
    const undo = { scope, datasetId, batchId: batch.id, requestId: batch.undoRequestId };
    await post('/api/studio/planning/undo', { ...undo, scope: 'other' }, 409);
    await post('/api/studio/planning/undo', { ...undo, datasetId: 'other' }, 409);
    await post('/api/studio/planning/undo', { ...undo, requestId: randomUUID() }, 409);
    await post('/api/studio/planning/undo', { ...undo, batchId: randomUUID() }, 404);
    expect((await history()).batches[0].entries.find((e) => e.blockId === editedId)?.state).toBe(
      'changed',
    );
    const first = await post('/api/studio/planning/undo', undo);
    expect(first.replayed).toBe(false);
    expect(first.batch.undone).toBe(true);
    const after = await read();
    expect(after.timeBlocks.filter((b) => !b.deletedAt)).toHaveLength(2);
    expect(after.timeBlocks.find((b) => b.id === before.timeBlocks[0].id)?.start).toEqual(
      before.timeBlocks[0].start,
    );
    expect(after.timeBlocks.find((b) => b.id === editedId)?.start.time).toBe('16:00');
    expect((await post('/api/studio/planning/undo', undo)).replayed).toBe(true);
    expect((await read()).version).toBe(after.version);
    const historyAfter = await history();
    expect(historyAfter.batches[0].entries.map((e) => e.state).sort()).toEqual([
      'changed',
      'undone',
      'undone',
    ]);
    expect((await post('/api/studio/planning/apply', payload)).replayed).toBe(true);
    expect((await read()).version).toBe(after.version);
  } finally {
    await f.close();
  }
});
