import { afterEach, expect, it, vi } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';

type Source = 'google' | 'caldav';
const dav = 'https://calendar.example.org/owner/team/';
const fakeGrant = 'test-credential-never-share';
const calendar = 'team@example.org';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function setup(f: Fixture, googleId = calendar) {
  const headers = await loginFixtureOwner(f);
  vi.stubEnv('DOOKNOW_CALDAV_URL', dav);
  vi.stubEnv('DOOKNOW_CALDAV_AUTHORIZATION', 'Bearer ' + fakeGrant);
  vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_ID', googleId);
  vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', fakeGrant);
  const command = await f.app.inject({
    method: 'POST',
    headers,
    url: '/api/to-doo/commands',
    payload: {
      action: 'save_entity',
      requestId: crypto.randomUUID(),
      payload: {
        kind: 'calendarEvent',
        entity: {
          id: 'meeting',
          uid: 'local-only-event',
          title: '全天安排',
          allDay: true,
          start: { date: '2023-01-05', time: null, timeZone: 'UTC' },
          end: { date: '2023-01-06', time: null, timeZone: 'UTC' },
        },
      },
    },
  });
  expect(command.statusCode, command.body).toBe(200);
  const records: Record<string, unknown>[] = [];
  const send = vi.fn(async (_url: URL, options: RequestInit) => {
    if (options.method === 'GET') return Response.json({ items: records });
    if (options.method === 'REPORT')
      return new Response('<D:multistatus xmlns:D="DAV:"/>', { status: 207 });
    if (options.method === 'POST') {
      const inserted = JSON.parse(String(options.body));
      records.push({ ...inserted, etag: '"created"', iCalUID: 'other-id@example.org' });
      return Response.json({ id: inserted.id, etag: '"created"' });
    }
    if (options.method === 'PUT')
      return new Response(null, { status: 201, headers: { etag: '"created"' } });
    throw Error('Unexpected provider call');
  });
  vi.stubGlobal('fetch', send);
  const preview = async (source: Source) => {
    const r = await f.app.inject({
      method: 'POST',
      url: '/api/studio/calendar/preview',
      headers,
      payload: { source },
    });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.body).not.toContain(fakeGrant);
    expect(r.body).not.toContain('Bearer');
    return r.json();
  };
  const apply = (source: Source, token: string) =>
    f.app.inject({
      method: 'POST',
      url: '/api/studio/calendar/apply',
      headers,
      payload: { source, token },
    });
  return { send, records, preview, apply };
}

it.each(['caldav', 'google'] as const)(
  'invalidates %s previews when the authorization changes even on two empty remote calendars',
  async (source) => {
    const f = await createFixture();
    try {
      const { preview, apply, send } = await setup(f, 'primary');
      const [before] = await preview(source);
      expect(before.direction).toBe('push');
      expect(before.destination).toContain(source === 'caldav' ? 'calendar.example.org' : '主日历');
      expect(before.destination).toContain('授权');
      expect(before.token).toMatch(/^[0-9a-f]{64}$/);
      const variable =
        source === 'google' ? 'DOOKNOW_GOOGLE_CALENDAR_TOKEN' : 'DOOKNOW_CALDAV_AUTHORIZATION';
      const previous = process.env[variable];
      vi.stubEnv(variable, 'other-' + previous);
      const rejected = await apply(source, before.token);
      expect(rejected.statusCode).toBe(409);
      expect(rejected.body).not.toContain(fakeGrant);
      expect(send).toHaveBeenCalledTimes(1);
      const [updated] = await preview(source);
      expect(updated.rebind).toBe(true);
      expect(updated.destination).not.toBe(before.destination);
      expect(updated.token).not.toBe(before.token);
      vi.stubEnv(variable, previous);
      expect((await apply(source, before.token)).statusCode).toBe(409);
      expect((await apply(source, updated.token)).statusCode).toBe(409);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  },
);

it('rejects provider or collection changes before a second outbound request and expires old previews', async () => {
  const f = await createFixture();
  try {
    const { preview, apply, send } = await setup(f);
    const [original] = await preview('google');
    expect(original.destination).toContain(calendar);
    expect((await apply('caldav', original.token)).statusCode).toBe(409);
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_ID', 'different@example.org');
    expect((await apply('google', original.token)).statusCode).toBe(409);
    const [next] = await preview('caldav');
    vi.stubEnv('DOOKNOW_CALDAV_URL', 'https://calendar.example.org/owner/other/');
    expect((await apply('caldav', next.token)).statusCode).toBe(409);
    const [last] = await preview('caldav');
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 601000);
    try {
      expect((await apply('caldav', last.token)).statusCode).toBe(409);
    } finally {
      now.mockRestore();
    }
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    await f.close();
  }
});

it.each([calendar, 'primary'])(
  'binds a confirmed Google event once on %s across token refreshes',
  async (calendarId) => {
    const f = await createFixture();
    try {
      const { preview, apply, records, send } = await setup(f, calendarId);
      const [prior] = await preview('google');
      vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', fakeGrant + '-rotation-1');
      expect((await apply('google', prior.token)).statusCode).toBe(409);
      const [proposal] = await preview('google');
      expect((await apply('google', proposal.token)).statusCode).toBe(200);
      expect((await apply('google', proposal.token)).statusCode).toBe(409);
      expect(await preview('google')).toEqual([]);
      vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', fakeGrant + '-rotation-2');
      const changed = await preview('google');
      if (calendarId === 'primary') {
        expect(changed).toMatchObject([{ direction: 'link', rebind: true }]);
        expect((await apply('google', changed[0].token)).statusCode).toBe(200);
        expect(await preview('google')).toEqual([]);
      } else expect(changed).toEqual([]);
      expect(records).toHaveLength(1);
      expect(send.mock.calls.filter(([, options]) => options.method !== 'GET')).toHaveLength(1);
    } finally {
      await f.close();
    }
  },
);

it('discards a preview if credentials change while reading the remote calendar', async () => {
  const f = await createFixture();
  try {
    const { preview, apply, send, records } = await setup(f);
    const [original] = await preview('google');
    send.mockImplementationOnce(async () => {
      vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', fakeGrant + '-updated');
      return Response.json({ items: [] });
    });
    expect((await apply('google', original.token)).statusCode).toBe(409);
    expect(send).toHaveBeenCalledTimes(2);
    expect(records).toHaveLength(0);
  } finally {
    await f.close();
  }
});

it('never turns a missing remote entry into a new insert after an ambiguous authorization change', async () => {
  const f = await createFixture();
  try {
    const { preview, apply, send, records } = await setup(f, 'primary');
    const [proposal] = await preview('google');
    expect((await apply('google', proposal.token)).statusCode).toBe(200);
    records.length = 0;
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', fakeGrant + '-other');
    const [missing] = await preview('google');
    expect(missing).toMatchObject({ direction: 'review', rebind: true });
    expect((await apply('google', missing.token)).statusCode).toBe(409);
    expect(send.mock.calls.filter(([, options]) => options.method !== 'GET')).toHaveLength(1);
  } finally {
    await f.close();
  }
});
