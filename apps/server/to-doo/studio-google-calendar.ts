import { createHash } from 'node:crypto';
import { z } from 'zod';
import { KnowledgeError } from '../../../packages/core/knowledge/errors.js';
import { HttpError } from '../../../packages/core/errors.js';
import { dateTimeInstant } from '../../../packages/core/to-doo/recurrence.js';
import {
  toDooDate,
  toDooDateTimeSchema,
  type ToDooDateTime,
  type ToDooEntityMap,
} from '../../../shared/to-doo-contracts.js';
import type { Remote } from './caldav.js';

type Local = ToDooEntityMap['calendarEvent'];
const invalid = () =>
  new KnowledgeError(502, 'GOOGLE_CALENDAR_RESPONSE', 'Google 日历响应不完整，未应用变更', true);
const time = z.object({
  date: toDooDate.optional(),
  dateTime: z.string().max(80).optional(),
  timeZone: z.string().max(128).optional(),
});
const event = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,1024}$/),
  etag: z.string().max(514).optional(),
  iCalUID: z.string().min(1).max(1000).optional(),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).optional(),
  summary: z.string().max(256).optional(),
  description: z.string().max(65536).optional(),
  start: time.optional(),
  end: time.optional(),
  eventType: z.string().optional(),
  recurringEventId: z.string().optional(),
  recurrence: z.array(z.string().max(2000)).optional(),
  locked: z.boolean().optional(),
  attendees: z.array(z.unknown()).optional(),
  attendeesOmitted: z.boolean().optional(),
  organizer: z.object({ self: z.boolean().optional() }).optional(),
  endTimeUnspecified: z.boolean().optional(),
});
const page = z
  .object({
    kind: z.literal('calendar#events').optional(),
    items: z.array(event).optional(),
    nextPageToken: z.string().min(1).max(8192).optional(),
  })
  .refine((value) => value.items !== undefined || value.kind === 'calendar#events');
const fields =
  'kind,nextPageToken,items(id,etag,iCalUID,status,summary,description,start,end,eventType,recurringEventId,recurrence,locked,attendees(self),attendeesOmitted,organizer(self),endTimeUnspecified)';
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function googleConnection() {
  const id = process.env.DOOKNOW_GOOGLE_CALENDAR_ID?.trim();
  const token = process.env.DOOKNOW_GOOGLE_CALENDAR_TOKEN;
  if (!id || !token) throw new HttpError(409, '尚未配置 Google 日历标识及访问令牌');
  if (
    id === '.' ||
    id === '..' ||
    id.length > 1024 ||
    id.includes(token) ||
    /[\x00-\x1f\x7f]/.test(id) ||
    /\s/.test(token)
  )
    throw new HttpError(400, '请核对 Google 日历标识和令牌格式');
  const base = new URL(
    'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(id) + '/events',
  );
  return {
    base,
    authorization: 'Bearer ' + token,
    calendarId: id,
    target: id.toLowerCase() === 'primary' ? 'Google Calendar · 主日历' : 'Google Calendar · ' + id,
  };
}
export function googleResource(base: URL, scope: string, uid: string) {
  // Stable base32hex-compatible identifiers allow a retried POST to collide
  // with its original event instead of producing a second calendar entry.
  return base.href + '/dk' + digest([scope, uid]);
}
function toLocal(date: z.infer<typeof time>, defaultZone: string) {
  if (date.date && !date.dateTime)
    return { value: { date: date.date, time: null, timeZone: defaultZone }, exact: true };
  const raw = date.dateTime;
  if (
    !raw ||
    date.date ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?$/.test(raw)
  )
    throw invalid();
  if (!toDooDate.safeParse(raw.slice(0, 10)).success) throw invalid();
  const zone = date.timeZone || defaultZone;
  if (!/(?:Z|[+-]\d\d:\d\d)$/.test(raw)) {
    if (!date.timeZone) throw invalid();
    return {
      value: toDooDateTimeSchema.parse({
        date: raw.slice(0, 10),
        time: raw.slice(11, 16),
        timeZone: zone,
      }),
      exact: /:00(?:\.0+)?$/.test(raw),
    };
  }
  const epoch = Date.parse(raw);
  if (!Number.isFinite(epoch)) throw invalid();
  const parts = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: zone,
  }).formatToParts(epoch);
  const get = (name: string) => parts.find((p) => p.type === name)?.value;
  const value = toDooDateTimeSchema.parse({
    date: get('year') + '-' + get('month') + '-' + get('day'),
    time: get('hour') + ':' + get('minute'),
    timeZone: zone,
  });
  return { value, exact: epoch === dateTimeInstant(value).getTime() };
}
function fromLocal(date: ToDooDateTime) {
  if (date.time === null) return { date: date.date };
  if (date.timeMode === 'floating') throw new HttpError(409, '请先将浮动时间固定到指定时区');
  return { dateTime: dateTimeInstant(date).toISOString(), timeZone: date.timeZone };
}
async function json(response: Response, budget: { remaining: number }) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if ([401, 403].includes(response.status))
      throw new HttpError(409, 'Google 日历访问令牌无效或授权不足');
    if ([409, 412].includes(response.status))
      throw new HttpError(409, 'Google 日程已变化，请重新预览');
    throw invalid();
  }
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    budget.remaining -= value.length;
    if (budget.remaining < 0) {
      await reader.cancel();
      throw new HttpError(413, 'Google 日历超过本次读取上限');
    }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}
export async function googleEvents(
  base: URL,
  authorization: string,
  scope: string,
  timezone: string,
  local: Local[],
  history: { resource?: string | null; uid: string }[],
  checkOwner: () => void,
) {
  const known = new Map(
    history.filter((s) => s.resource).map((stamp) => [stamp.resource!, stamp.uid]),
  );
  for (const item of local) known.set(digest(googleResource(base, scope, item.uid)), item.uid);
  const list: Remote[] = [];
  const visited = new Set<string>(),
    resources = new Set<string>();
  const budget = { remaining: 5 * 1024 * 1024 },
    signal = AbortSignal.timeout(12000);
  let cursor = '';
  try {
    do {
      if (visited.size >= 20 || visited.has(cursor)) throw invalid();
      visited.add(cursor);
      const url = new URL(base);
      url.searchParams.set('maxResults', '250');
      url.searchParams.set('singleEvents', 'false');
      url.searchParams.set('showDeleted', 'true');
      url.searchParams.set('fields', fields);
      if (cursor) url.searchParams.set('pageToken', cursor);
      checkOwner();
      const result = page.parse(
        await json(
          await fetch(url, {
            method: 'GET',
            headers: { authorization },
            redirect: 'error',
            signal,
          }),
          budget,
        ),
      );
      for (const entry of result.items ?? []) {
        const href = base.href + '/' + entry.id;
        if (resources.has(href)) throw invalid();
        resources.add(href);
        if (resources.size > 2000) throw new HttpError(413, 'Google 日程超过同步窗口');
        const uid =
          known.get(digest(href)) || entry.iCalUID || 'google_' + digest([scope, entry.id]);
        const matching = local.find((e) => e.uid === uid);
        if (entry.status === 'cancelled' && !matching) continue;
        const start = entry.start ? toLocal(entry.start, timezone) : undefined;
        const end = entry.end ? toLocal(entry.end, timezone) : undefined;
        if (!start && entry.status !== 'cancelled') throw invalid();
        const first = start?.value || matching?.start;
        if (!first) throw invalid();
        const locked =
          (entry.eventType && entry.eventType !== 'default') ||
          entry.locked ||
          entry.attendeesOmitted ||
          entry.attendees?.length ||
          entry.organizer?.self === false;
        list.push({
          href,
          etag: entry.etag || '',
          complex: !!locked,
          unsupported: !!entry.endTimeUnspecified || !start?.exact || !end?.exact,
          item: {
            uid,
            component: 'VEVENT',
            start: first,
            end: end?.value || null,
            title: entry.summary || '无标题',
            description: entry.description || '',
            allDay: first.time === null,
            recurrenceId: entry.recurringEventId || null,
            recurrenceTimeZone: null,
            rrule: entry.recurrence?.join(';') || null,
            excludedDates: [],
            additionalDates: [],
            status: entry.status?.toUpperCase() || null,
            raw: digest(entry),
          },
        });
      }
      cursor = result.nextPageToken || '';
    } while (cursor);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw invalid();
  }
  return list;
}
export async function pushGoogle(
  base: URL,
  authorization: string,
  href: string,
  local: Local,
  previous?: Remote,
) {
  if (!local.end || previous?.complex || previous?.unsupported || !href.startsWith(base.href + '/'))
    throw new HttpError(409, '请核对日程时间和写入范围');
  const id = href.slice(base.href.length + 1);
  if (!/^[A-Za-z0-9_-]{1,1024}$/.test(id)) throw invalid();
  const url = new URL(previous ? href : base);
  url.searchParams.set('fields', 'id,etag');
  url.searchParams.set('sendUpdates', 'none');
  // PATCH changes only explicitly reviewed fields; it must not replace attendees,
  // reminders, color settings, private extensions, or unrelated server metadata.
  const body = JSON.stringify({
    ...(!previous ? { id } : {}),
    summary: local.title,
    description: local.description,
    start: fromLocal(local.start),
    end: fromLocal(local.end),
  });
  try {
    const res = await fetch(url, {
      method: previous ? 'PATCH' : 'POST',
      headers: {
        authorization,
        'content-type': 'application/json',
        ...(previous ? { 'if-match': previous.etag } : {}),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    const saved = z
      .object({ id: z.string(), etag: z.string() })
      .parse(await json(res, { remaining: 8192 }));
    if (saved.id !== id || !/^"[\x21\x23-\x7e]{0,512}"$/.test(saved.etag)) throw invalid();
    return saved.etag;
  } catch (e) {
    if (e instanceof HttpError && e.statusCode === 409) throw e;
    throw new HttpError(409, 'Google 日历未确认写入，请先核对远端状态');
  }
}
