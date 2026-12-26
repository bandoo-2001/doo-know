import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFixture, loginFixtureOwner } from './support/fixture';
import { notificationPlans, reminderEventId } from '../packages/core/to-doo/notifications';
import { createToDooReminderController } from '../apps/web/to-doo-reminders';
import type { ToDooSnapshot } from '../shared/to-doo-contracts';

it('only allows a paired and explicitly enabled watch to acknowledge its limited reminder feed', async () => {
  const f = await createFixture();
  try {
    const owner = await loginFixtureOwner(f);
    const prefix = '/api/to-doo/watch/v1';
    const pair = async () => {
      const start = await f.app.inject({
        method: 'POST',
        url: prefix + '/pair/start',
        payload: {},
      });
      const { deviceCode, userCode } = start.json();
      const approve = await f.app.inject({
        method: 'POST',
        url: '/api/to-doo/watch/devices/approve',
        headers: owner,
        payload: { userCode },
      });
      const claim = await f.app.inject({
        method: 'POST',
        url: prefix + '/pair/claim',
        payload: { deviceCode },
      });
      expect(claim.statusCode).toBe(200);
      const headers = { authorization: 'Bearer ' + claim.json().token };
      return {
        id: approve.json().id,
        state: async () => (await f.app.inject({ url: prefix + '/state', headers })).json(),
        command: (payload: Record<string, unknown>) =>
          f.app.inject({ method: 'POST', url: prefix + '/command', headers, payload }),
      };
    };
    const device = await pair(),
      other = await pair();
    const grant = (enabled: boolean, origin = owner.origin) =>
      f.app.inject({
        method: 'PUT',
        url: '/api/to-doo/watch/devices/' + device.id + '/reminders',
        headers: { ...owner, origin },
        payload: { enabled },
      });
    expect((await device.state()).reminders).toBeUndefined();
    expect((await grant(true, 'https://unauthorized.invalid')).statusCode).toBe(403);
    expect((await grant(true)).statusCode).toBe(200);
    const command = async (action: string, payload: unknown) => {
      const response = await f.app.inject({
        method: 'POST',
        url: '/api/to-doo/commands',
        headers: owner,
        payload: { requestId: randomUUID(), action, payload },
      });
      expect(response.statusCode, response.body.slice(0, 180)).toBe(200);
      return response.json().snapshot as ToDooSnapshot;
    };
    const task = await command('create_task', {
      title: '开会',
      description: '不可传给设备的任务描述',
      reminders: [
        { id: 'notify', anchor: 'absolute', at: new Date(Date.now() - 1000).toISOString() },
      ],
    });
    const plan = notificationPlans(task, new Date()).find((p) => p.sourceType === 'task')!;
    if (!task.reminderEvents.some((e) => e.id === reminderEventId(plan)))
      await command('save_entity', {
        kind: 'reminderEvent',
        entity: { ...plan, id: reminderEventId(plan), firstRaisedAt: new Date().toISOString() },
      });
    const state = await device.state();
    expect(state.reminders).toHaveLength(1);
    expect(state.reminders[0]).toMatchObject({ type: 'task', title: '开会' });
    expect(JSON.stringify(state.reminders)).not.toContain('不可传给');
    expect((await other.state()).reminders).toBeUndefined();
    const { id, revision } = state.reminders[0];
    const body = {
      requestId: randomUUID(),
      action: 'acknowledge_reminder',
      payload: { id, expectedRevision: revision },
    };
    expect((await other.command(body)).statusCode).toBe(403);
    expect(
      (await device.command({ ...body, payload: { id, expectedRevision: 'old' } })).statusCode,
    ).toBe(409);
    const first = await device.command(body);
    expect(first.statusCode, first.body).toBe(200);
    expect((await device.command(body)).json()).toMatchObject({ ok: true, replayed: true });
    expect(
      (await device.command({ ...body, payload: { id: 'other', expectedRevision: revision } }))
        .statusCode,
    ).toBe(409);
    expect((await device.state()).reminders).toEqual([]);
    expect((await device.state()).tasks).toHaveLength(1);
    const pending = await f.app.inject({ url: '/api/to-doo/reminders/pending', headers: owner });
    expect(pending.json().reminders).toEqual([]);
    expect((await grant(false)).statusCode).toBe(200);
    expect((await device.command(body)).statusCode).toBe(403);
    expect((await device.state()).reminders).toBeUndefined();
  } finally {
    await f.close();
  }
});

const reminder = (generation = 1) => ({
  event: {
    id: 'abc',
    deliveryGeneration: generation,
    revision: 'r' + generation,
    userState: 'unread',
  },
});
it('deduplicates retry generations and prevents an older open from resurrecting an actioned card', async () => {
  let resolve!: (value: unknown) => void;
  const request = vi.fn(async (url: string, method?: string) => {
    if (method === 'POST') return { ok: true };
    if (url.endsWith('/pending'))
      return { reminders: [reminder(), reminder(2), reminder(2)], missedCount: 0, timeZone: 'UTC' };
    return new Promise((done) => {
      resolve = done;
    });
  });
  const controller = createToDooReminderController(request);
  await controller.refresh();
  expect(controller.state.cards.map((c) => c.event.deliveryGeneration)).toEqual([2]);
  const opening = controller.open('abc');
  await controller.act(controller.state.cards[0], 'acknowledge');
  resolve(reminder(2));
  expect(await opening).toBe(false);
  await controller.refresh();
  expect(controller.state.cards).toHaveLength(0);
  controller.dispose();
});
it('does not show a stale delivery returned just before another device acknowledged the event', async () => {
  const old = reminder(1);
  const request = vi
    .fn()
    .mockResolvedValueOnce(old)
    .mockResolvedValueOnce({ reminders: [old], missedCount: 0, timeZone: 'UTC' })
    .mockRejectedValueOnce({ status: 410 })
    .mockResolvedValueOnce({ reminders: [reminder(2)], missedCount: 0, timeZone: 'UTC' });
  const controller = createToDooReminderController(request);
  expect(await controller.open('abc')).toBe(true);
  await controller.refresh();
  expect(controller.state.cards).toHaveLength(0);
  await controller.refresh();
  expect(controller.state.cards[0].event.deliveryGeneration).toBe(2);
  controller.dispose();
});

it('distinguishes explicit history actions from handling an already consumed toast', async () => {
  const request = vi.fn().mockResolvedValue({});
  const live = createToDooReminderController(request);
  const history = createToDooReminderController(request, { history: true });
  const dismissed = {
    ...reminder(2),
    section: 'notifications',
    completion: 'open',
    event: { ...reminder(2).event, userState: 'dismissed' },
  } as unknown as Parameters<typeof live.act>[0];
  expect(await live.act(dismissed, 'snooze', { minutes: 30 })).toBe(false);
  expect(request).not.toHaveBeenCalled();
  expect(await history.act(dismissed, 'unread')).toBe(true);
  expect(await history.act(dismissed, 'snooze', { minutes: 30 })).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][2]).toMatchObject({ action: 'snooze', expectedRevision: 'r2' });
  live.dispose();
  history.dispose();
});
