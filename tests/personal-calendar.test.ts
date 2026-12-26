import { it, expect, vi } from 'vitest';
import { davEvents, davPreview } from '../apps/server/to-doo/caldav';
import { createFixture, loginFixtureOwner } from './support/fixture';
const base = new URL('https://calendar.example.org/a/');
const xml = (
  etag: string,
  path = '/a/demo.ics',
) => `<D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:response><D:href>${path}</D:href><D:propstat><D:prop><D:getetag>"${etag}"</D:getetag><C:calendar-data><![CDATA[BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:example-meeting
DTSTART:20270101T090000Z
DTEND:20270101T100000Z
SUMMARY:季度会议
END:VEVENT
END:VCALENDAR]]></C:calendar-data></D:prop></D:propstat></D:response></D:multistatus>`;
it('rejects foreign calendar locations and never overwrites duplicate event identities', () => {
  expect(() => davEvents(xml('a', 'https://other.example.org/n.ics'), base, 'UTC')).toThrow(
    '跨范围',
  );
  const remote = davEvents(xml('a'), base, 'UTC');
  expect(davPreview([], remote, [])[0].direction).toBe('pull');
  expect(davPreview([], [...remote, ...remote], [])[0].direction).toBe('review');
  expect(
    davPreview([], remote, [{ uid: 'example-meeting', event: 'old', revision: '1', etag: 'a' }])[0]
      .direction,
  ).toBe('review');
});
it('applies a reviewed remote meeting once, then uses the exact ETag on push', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const call = (method: string, payload = {}) =>
      f.app.inject({ url: '/api/studio/calendar/' + method, method: 'POST', headers, payload });
    vi.stubEnv('DOOKNOW_CALDAV_URL', base.href);
    vi.stubEnv('DOOKNOW_CALDAV_AUTHORIZATION', 'Bearer fixture');
    let version = 'a',
      sent = 0;
    vi.stubGlobal('fetch', async (_: URL, config: RequestInit) => {
      if (config.method === 'REPORT') return new Response(xml(version), { status: 207 });
      expect(config.method).toBe('PUT');
      expect(new Headers(config.headers).get('if-match')).toBe('"b"');
      expect(config.body).toContain('调整会议');
      sent++;
      return new Response(null, { status: 204, headers: { etag: '"c"' } });
    });
    const result = await call('preview');
    expect(result.statusCode, result.body).toBe(200);
    const token = result.json()[0].token;
    version = 'b';
    expect((await call('apply', { token })).statusCode).toBe(409);
    const next = (await call('preview')).json()[0];
    const pulled = await call('apply', { token: next.token });
    expect(pulled.statusCode, pulled.body).toBe(200);
    expect((await call('preview')).json()).toEqual([]);
    const e = (await f.app.inject({ url: '/api/to-doo/state?kind=calendarEvent', headers })).json()
      .calendarEvents[0];
    const updated = await f.app.inject({
      url: '/api/to-doo/commands',
      method: 'POST',
      headers,
      payload: {
        action: 'save_entity',
        requestId: crypto.randomUUID(),
        payload: {
          kind: 'calendarEvent',
          entity: { ...e, title: '调整会议' },
          expectedRevision: e.revision,
        },
      },
    });
    expect(updated.statusCode, updated.body.slice(0, 180)).toBe(200);
    const outgoing = (await call('preview')).json()[0];
    expect(outgoing.direction).toBe('push');
    const push = await call('apply', { token: outgoing.token });
    expect(push.statusCode, push.body).toBe(200);
    expect(sent).toBe(1);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await f.close();
  }
});

it('does not infer missing remote items from partial DAV responses or ambiguous property tags', () => {
  expect(() => davEvents('<xml/>', base, 'UTC')).toThrow();
  expect(() =>
    davEvents(
      xml('a').replace('</D:propstat>', '<D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>'),
      base,
      'UTC',
    ),
  ).toThrow();
  expect(() =>
    davEvents(
      xml('a').replace('<D:getetag>', '<D:getetag>"old"</D:getetag><D:getetag>'),
      base,
      'UTC',
    ),
  ).toThrow();
  expect(() => davEvents(xml('a', '/a/%2fother.ics'), base, 'UTC')).toThrow('跨范围');
  expect(() => davEvents(xml('a', '/a/folder/other.ics'), base, 'UTC')).toThrow('跨范围');
  expect(() => davEvents(xml('a', '/a/'), base, 'UTC')).toThrow('跨范围');
  for (const etag of ['*', 'W/"a"', '"a", "b"', '']) {
    const remote = davEvents(xml('a').replace('"a"', etag), base, 'UTC');
    expect(davPreview([], remote, [])[0].direction).toBe('review');
  }
});
it('keeps seconds, repeated dates and unknown remote properties from getting silently replaced', () => {
  for (const fixture of [
    xml('a').replace('090000Z', '090001Z'),
    xml('a').replace('SUMMARY:', 'RDATE:20270428T090000Z\nSUMMARY:'),
    xml('a').replace('SUMMARY:', 'STATUS:CANCELLED\nSUMMARY:'),
  ]) {
    const remote = davEvents(fixture, base, 'UTC');
    expect(davPreview([], remote, [])[0].direction).toBe('review');
  }
  const remote = davEvents(
    xml('a').replace('SUMMARY:', 'CATEGORIES:Private\nSUMMARY:'),
    base,
    'UTC',
  );
  const local = { ...remote[0].item, revision: 'new', id: 'id' } as unknown as Parameters<
    typeof davPreview
  >[0][number];
  const stamps = [{ uid: 'example-meeting', etag: '"a"', event: 'id', revision: 'old' }];
  expect(davPreview([local], remote, stamps)[0].direction).toBe('review');
  expect(davPreview([local], remote, [])[0].direction).toBe('link');
  expect(
    davPreview([{ ...local, deletedAt: new Date().toISOString() }], remote, [])[0].direction,
  ).toBe('review');
});
it('uses content as part of the reviewed identity, even when an upstream provider mistakenly reuses an ETag', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    vi.stubEnv('DOOKNOW_CALDAV_URL', base.href);
    vi.stubEnv('DOOKNOW_CALDAV_AUTHORIZATION', 'Bearer fixture');
    let response = xml('item');
    vi.stubGlobal('fetch', async () => new Response(response, { status: 207 }));
    const preview = await f.app.inject({
      method: 'POST',
      url: '/api/studio/calendar/preview',
      headers,
      payload: {},
    });
    expect(preview.statusCode).toBe(200);
    const { token } = preview.json()[0];
    response = response.replace('季度会议', '内容已更新');
    const apply = await f.app.inject({
      method: 'POST',
      url: '/api/studio/calendar/apply',
      headers,
      payload: { token },
    });
    expect(apply.statusCode).toBe(409);
    expect(
      (await f.app.inject({ url: '/api/to-doo/state?kind=calendarEvent', headers })).json()
        .calendarEvents,
    ).toHaveLength(0);
  } finally {
    await f.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('reviews all Google pages, deduplicates imports and conditionally patches only basic reviewed fields', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const request = (path: string, payload: Record<string, string> = {}) =>
      f.app.inject({
        method: 'POST',
        url: '/api/studio/calendar/' + path,
        headers,
        payload: { source: 'google', ...payload },
      });
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_ID', 'example@example.org');
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', 'fixture');
    const remote = {
      id: 'demo',
      iCalUID: 'abc@example.org',
      summary: '本期安排',
      description: '说明',
      etag: '"one"',
      status: 'confirmed',
      start: { dateTime: '2027-01-05T11:00:00+08:00', timeZone: 'Asia/Shanghai' },
      end: { dateTime: '2027-01-05T12:00:00+08:00', timeZone: 'Asia/Shanghai' },
    };
    const sent: { url: string; option: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: URL, option: RequestInit) => {
      sent.push({ url: url.href, option });
      if (option.method === 'GET')
        return Response.json(
          url.searchParams.get('pageToken') === 'next'
            ? { items: [remote] }
            : { items: [], nextPageToken: 'next' },
        );
      return Response.json({ id: 'demo', etag: '"two"' });
    });
    const preview = await request('preview');
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json()).toMatchObject([
      {
        title: '本期安排',
        direction: 'pull',
        remote: { date: '2027-01-05', time: '11:00', timeZone: 'Asia/Shanghai' },
      },
    ]);
    expect(sent).toHaveLength(2);
    const pulled = await request('apply', { token: preview.json()[0].token });
    expect(pulled.statusCode, pulled.body).toBe(200);
    expect((await request('preview')).json()).toEqual([]);
    const state = await f.app.inject({
      headers,
      url: '/api/to-doo/state?kind=calendarEvent&from=2027-01-05&to=2027-01-06',
    });
    const item = state.json().calendarEvents[0];
    expect(item.rawSource).toBeNull();
    expect(item.uid).toBe('abc@example.org');
    const update = await f.app.inject({
      headers,
      method: 'POST',
      url: '/api/to-doo/commands',
      payload: {
        action: 'save_entity',
        requestId: crypto.randomUUID(),
        payload: {
          kind: 'calendarEvent',
          entity: { ...item, title: '新标题' },
          expectedRevision: item.revision,
        },
      },
    });
    expect(update.statusCode, update.body.slice(0, 200)).toBe(200);
    const push = (await request('preview')).json()[0];
    expect(push.direction).toBe('push');
    remote.etag = '"drift"';
    expect((await request('apply', { token: push.token })).statusCode).toBe(409);
    expect(sent.every((s) => s.option.method === 'GET')).toBe(true);
    remote.etag = '"one"';
    const applied = await request('apply', { token: push.token });
    expect(applied.statusCode, applied.body).toBe(200);
    const last = sent.at(-1)!;
    expect(last.url).toContain(
      'https://www.googleapis.com/calendar/v3/calendars/example%40example.org/events/demo',
    );
    expect(last.option.method).toBe('PATCH');
    expect(last.option.redirect).toBe('error');
    expect(new Headers(last.option.headers).get('if-match')).toBe('"one"');
    expect(JSON.parse(String(last.option.body))).toEqual({
      summary: '新标题',
      description: '说明',
      start: { dateTime: '2027-01-05T03:00:00.000Z', timeZone: 'Asia/Shanghai' },
      end: { dateTime: '2027-01-05T04:00:00.000Z', timeZone: 'Asia/Shanghai' },
    });
    expect(
      sent.every(
        (s) =>
          new Headers(s.option.headers).get('authorization') === 'Bearer fixture' &&
          !s.url.includes('fixture'),
      ),
    ).toBe(true);
    expect(preview.body).not.toContain('fixture');
  } finally {
    await f.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
it('Google creates deterministic local IDs and reconciles a lost write receipt by linking once', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_ID', 'primary');
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', 'fixture');
    const request = (path: string, payload: Record<string, string> = {}) =>
      f.app.inject({
        method: 'POST',
        url: '/api/studio/calendar/' + path,
        headers,
        payload: { source: 'google', ...payload },
      });
    const create = await f.app.inject({
      headers,
      method: 'POST',
      url: '/api/to-doo/commands',
      payload: {
        action: 'save_entity',
        requestId: crypto.randomUUID(),
        payload: {
          kind: 'calendarEvent',
          entity: {
            id: 'item',
            uid: 'local-event',
            title: '全天',
            allDay: true,
            start: { date: '2023-01-05', time: null, timeZone: 'UTC' },
            end: { date: '2023-01-06', time: null, timeZone: 'UTC' },
          },
        },
      },
    });
    expect(create.statusCode).toBe(200);
    const records: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: URL, options: RequestInit) => {
      if (options.method === 'GET') return Response.json({ items: records });
      records.push({
        ...JSON.parse(String(options.body)),
        etag: '"created"',
        iCalUID: 'generated@example.org',
      });
      throw Error('network lost after requested write');
    });
    const before = (await request('preview')).json();
    expect(before).toMatchObject([{ direction: 'push' }]);
    expect((await request('apply', { token: before[0].token })).statusCode).toBe(409);
    expect(records).toHaveLength(1);
    expect(records[0].id).toMatch(/^dk[0-9a-f]{64}$/);
    expect(records[0].start).toEqual({ date: '2023-01-05' });
    const reconcile = (await request('preview')).json();
    expect(reconcile).toMatchObject([{ direction: 'link' }]);
    expect((await request('apply', { token: reconcile[0].token })).statusCode).toBe(200);
    expect((await request('preview')).json()).toEqual([]);
    expect(records).toHaveLength(1);
  } finally {
    await f.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
it('Google rejects cyclic pagination and does not send unrequested data to another provider', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const request = () =>
      f.app.inject({
        headers,
        url: '/api/studio/calendar/preview',
        method: 'POST',
        payload: { source: 'google' },
      });
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_ID', 'primary');
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', '');
    const network = vi.fn(async () => Response.json({ items: [], nextPageToken: 'repeat' }));
    vi.stubGlobal('fetch', network);
    expect((await request()).statusCode).toBe(409);
    expect(network).not.toHaveBeenCalled();
    vi.stubEnv('DOOKNOW_GOOGLE_CALENDAR_TOKEN', 'fixture');
    expect((await request()).statusCode).toBe(502);
    expect(network).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
