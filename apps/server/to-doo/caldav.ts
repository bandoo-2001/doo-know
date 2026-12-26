import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SaxesParser } from 'saxes';
import { z } from 'zod';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import ICAL from 'ical.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import type {
  ToDooService,
  ToDooEntityMap,
  ToDooDateTime,
} from '../../../shared/to-doo-contracts.js';
import {
  exportCalendar,
  parseCalendar,
  calendarItemId,
  type CalendarItem,
} from '../../../packages/core/to-doo/calendar.js';
import { dateTimeInstant } from '../../../packages/core/to-doo/recurrence.js';
import { KnowledgeError } from '../../../packages/core/knowledge/errors.js';
import { HttpError } from '../../../packages/core/errors.js';

import {
  googleConnection,
  googleEvents,
  googleResource,
  pushGoogle,
} from './studio-google-calendar.js';
const provider = z.enum(['caldav', 'google']).default('caldav');
type Provider = z.infer<typeof provider>;
type Event = ToDooEntityMap['calendarEvent'];
export type Remote = {
  href: string;
  etag: string;
  item: CalendarItem;
  calendar?: string;
  complex?: boolean;
  unsupported?: boolean;
};
type Stamp = {
  uid: string;
  revision: string;
  etag: string;
  event: string;
  resource?: string | null;
};
type Proposal = {
  uid: string;
  title: string;
  reason: string;
  direction: 'pull' | 'push' | 'link' | 'review';
  local?: Event;
  remote?: Remote;
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const strongTag = (value: string) => /^"[\x21\x23-\x7e]{0,512}"$/.test(value);
const invalidCalendar = () =>
  new KnowledgeError(502, 'CALDAV_RESPONSE', '日历响应不完整或格式无法安全读取，未应用变更', true);
const stale = () => new HttpError(409, '日程、工作区或日历连接已变化，请重新预览');
const reportXml =
  '<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"/></c:comp-filter></c:filter></c:calendar-query>';
const MAX_EVENTS = 2000;

function comparableTime(value: ToDooDateTime | null) {
  if (!value) return null;
  return [
    value.date,
    value.time,
    value.time !== null ? (value.timeMode === 'floating' ? 'floating' : value.timeZone) : null,
  ];
}
function sameContent(local: Event, item: CalendarItem) {
  const fields = (v: Event | CalendarItem) => [
    v.title,
    v.description,
    comparableTime(v.start),
    comparableTime(v.end),
    v.allDay,
  ];
  return JSON.stringify(fields(local)) === JSON.stringify(fields(item));
}
function validRange(value: Event | CalendarItem) {
  if (value.allDay !== (value.start.time === null)) return false;
  if (!value.end) return true;
  if (value.allDay !== (value.end.time === null)) return false;
  if (value.allDay) return value.end.date > value.start.date;
  return dateTimeInstant(value.end).getTime() > dateTimeInstant(value.start).getTime();
}
function reviewOnly(local?: Event, remote?: Remote) {
  const item = remote?.item;
  return (
    !!(
      local &&
      (local.sourceId ||
        local.readOnly ||
        local.rawRecurrence ||
        local.recurrenceId ||
        local.expandedFromId ||
        local.seriesMaster ||
        local.excludedDates?.length ||
        local.additionalDates?.length ||
        local.component === 'VTODO' ||
        local.sourceStatus === 'CANCELLED' ||
        !validRange(local))
    ) ||
    !!(
      remote &&
      (remote.unsupported ||
        !strongTag(remote.etag) ||
        item?.rrule ||
        item?.recurrenceId ||
        item?.component !== 'VEVENT' ||
        item.excludedDates.length ||
        item.additionalDates.length ||
        item.status === 'CANCELLED' ||
        !validRange(item) ||
        /^(?:DTSTART|DTEND)(?:;[^:\r\n]*)?:\d{8}T\d{4}(?!00)\d{2}/im.test(item.raw))
    )
  );
}

export function davPreview(local: Event[], remote: Remote[], history: Stamp[]): Proposal[] {
  const changes: Proposal[] = [];
  const byUid = new Map<string, Event>(),
    byRemote = new Map<string, Remote>();
  const duplicate = new Set<string>(),
    removed = new Set<string>();
  for (const e of local) {
    if (e.deletedAt) {
      removed.add(e.uid);
      continue;
    }
    if (byUid.has(e.uid)) duplicate.add(e.uid);
    byUid.set(e.uid, e);
  }
  for (const r of remote) {
    if (byRemote.has(r.item.uid)) duplicate.add(r.item.uid);
    byRemote.set(r.item.uid, r);
  }
  const prior = new Map(history.map((s) => [s.uid, s]));
  for (const uid of new Set([...byUid.keys(), ...byRemote.keys()])) {
    const l = byUid.get(uid),
      r = byRemote.get(uid),
      old = prior.get(uid);
    const record = { uid, local: l, remote: r, title: l?.title || r!.item.title };
    if (!uid || duplicate.has(uid) || reviewOnly(l, r)) {
      changes.push({
        ...record,
        direction: 'review',
        reason: '重复日程、订阅、取消、时间无效或缺少强版本信息，请在来源日历核对',
      });
      continue;
    }
    if (
      removed.has(uid) ||
      (old && (!l || !r || old.event !== l.id || (old.resource && old.resource !== hash(r.href))))
    ) {
      changes.push({
        ...record,
        direction: 'review',
        reason: '一端已删除或身份变化，不自动删除或重建',
      });
      continue;
    }
    if (!r) {
      changes.push({ ...record, direction: 'push', reason: '仅本地存在' });
      continue;
    }
    if (!l) {
      changes.push({ ...record, direction: 'pull', reason: '仅远端存在' });
      continue;
    }
    if (old && old.etag === r.etag && old.revision === l.revision) continue;
    if (!old || (old.etag !== r.etag && old.revision !== l.revision)) {
      const equal = sameContent(l, r.item);
      changes.push({
        ...record,
        direction: equal ? 'link' : 'review',
        reason: equal ? '双端内容相同，可只登记同步关系' : '同一标识在两端存在不同内容，请手动核对',
      });
      continue;
    }
    if (old.etag !== r.etag) changes.push({ ...record, direction: 'pull', reason: '远端已修改' });
    else if (
      r.complex ||
      /^(?:ATTENDEE|ORGANIZER|LOCATION|ATTACH|BEGIN:VALARM|X-)/im.test(r.item.raw)
    )
      changes.push({
        ...record,
        direction: 'review',
        reason: '远端含额外属性，保留原件，请在来源日历处理',
      });
    else changes.push({ ...record, direction: 'push', reason: '本地已修改' });
  }
  return changes;
}

function resourceUrl(value: string, base: URL) {
  let target: URL;
  try {
    target = new URL(value, base);
  } catch {
    throw invalidCalendar();
  }
  const child = target.pathname.slice(base.pathname.length);
  if (
    !value ||
    value.includes('\\') ||
    target.origin !== base.origin ||
    !target.pathname.startsWith(base.pathname) ||
    !child ||
    child.includes('/') ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    /%(?:2f|5c|25|00)/i.test(child)
  )
    throw new HttpError(400, '日历响应含跨范围地址');
  return target.href;
}

/** Only DAV multistatus entries with a complete successful property response are
 * considered. A partial listing must never make existing events appear absent. */
export function davEvents(xml: string, base: URL, zone: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalidCalendar();
  const parser = new SaxesParser({ xmlns: true }),
    events: Remote[] = [],
    seen = new Set<string>();
  const stack: { name: string; ns: string; text: string }[] = [];
  let values: Map<string, string> | undefined,
    root = false;
  const dav = 'DAV:',
    cal = 'urn:ietf:params:xml:ns:caldav';
  const text = (part: string) => {
    const current = stack.at(-1);
    if (current && ['href', 'status', 'getetag', 'calendar-data'].includes(current.name))
      current.text += part;
  };
  parser.on('opentag', (tag) => {
    if (!stack.length) {
      if (root || tag.local !== 'multistatus' || tag.uri !== dav) throw invalidCalendar();
      root = true;
    }
    if (tag.uri === dav && tag.local === 'response') {
      if (stack.length !== 1 || values) throw invalidCalendar();
      values = new Map();
    }
    if (stack.length > 32) throw invalidCalendar();
    stack.push({ name: tag.local, ns: tag.uri, text: '' });
  });
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    const tag = stack.pop()!;
    if (!values) return;
    const parent = stack.at(-1),
      value = tag.text.trim();
    if (
      tag.ns === dav &&
      tag.name === 'status' &&
      !/^HTTP\/\d(?:\.\d)?\s+2\d\d(?:\s|$)/i.test(value)
    )
      throw invalidCalendar();
    const href =
      tag.ns === dav && tag.name === 'href' && parent?.name === 'response' && parent.ns === dav;
    const property =
      parent?.ns === dav &&
      parent.name === 'prop' &&
      ((tag.ns === cal && tag.name === 'calendar-data') ||
        (tag.ns === dav && tag.name === 'getetag'));
    if (href || property) {
      if (values.has(tag.name)) throw invalidCalendar();
      values.set(tag.name, value);
    }
    if (tag.ns !== dav || tag.name !== 'response') return;
    const target = resourceUrl(values.get('href') || '', base),
      calendar = values.get('calendar-data');
    if (!calendar || seen.has(target)) throw invalidCalendar();
    seen.add(target);
    const parsed = parseCalendar(calendar + '\r\n', { timeZone: zone, maxItems: 1000 });
    if (!parsed.items.length || events.length + parsed.items.length > MAX_EVENTS)
      throw invalidCalendar();
    for (const item of parsed.items) {
      events.push({
        item,
        calendar,
        href: target,
        etag: parsed.items.length === 1 ? values.get('getetag') || '' : '',
        complex:
          !!parsed.warnings.length ||
          /^METHOD:/im.test(calendar) ||
          /^BEGIN:(?:VJOURNAL|VFREEBUSY)/im.test(calendar),
      });
    }
    values = undefined;
  });
  try {
    parser.write(xml).close();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw invalidCalendar();
  }
  if (!root || values) throw invalidCalendar();
  return events;
}

// Carry calendar-level metadata, existing creation times, and untouched
// timezone definitions through an update. Never send raw local source data.
function payload(item: CalendarItem, datasetId: string, remote?: Remote) {
  const generated = exportCalendar([item], { datasetId, includeDescription: true });
  const replacement = new ICAL.Component(ICAL.parse(generated));
  const fresh = replacement.getFirstSubcomponent('vevent')!;
  const now = ICAL.Time.fromJSDate(new Date(), true);
  fresh.updatePropertyWithValue('dtstamp', now);
  if (!remote?.calendar) return replacement.toString() + '\r\n';
  const original = new ICAL.Component(ICAL.parse(remote.calendar));
  const component = original.getFirstSubcomponent('vevent');
  if (!component || component.getFirstPropertyValue('uid') !== item.uid) throw stale();
  const existing = new Set(
    original.getAllSubcomponents('vtimezone').map((z) => z.getFirstPropertyValue('tzid')),
  );
  for (const zone of replacement.getAllSubcomponents('vtimezone').slice())
    if (!existing.has(zone.getFirstPropertyValue('tzid'))) original.addSubcomponent(zone);
  for (const key of ['summary', 'description', 'dtstart', 'dtend', 'duration', 'dtstamp']) {
    const prop = fresh.getFirstProperty(key);
    component.removeAllProperties(key);
    if (prop) component.addProperty(prop);
  }
  component.updatePropertyWithValue('last-modified', now);
  const sequence = Number(component.getFirstPropertyValue('sequence') || 0);
  if (Number.isSafeInteger(sequence) && sequence >= 0)
    component.updatePropertyWithValue('sequence', sequence + 1);
  return original.toString() + '\r\n';
}

export function registerDav(
  app: FastifyInstance,
  db: AppDatabase,
  service: () => ToDooService,
  checkOwner?: (req: FastifyRequest) => void,
  secret: string | Buffer = randomBytes(32),
) {
  const privateId = (purpose: string, parts: unknown[]) =>
    createHmac('sha256', secret)
      .update('dooknow:calendar:' + purpose + '\0')
      .update(JSON.stringify(parts))
      .digest('hex');
  const grants = new Map<
    Provider,
    { key: string; target: string; epoch: string; changed: boolean }
  >();
  const pending = new Map<string, { binding: string; identity: string; expires: number }>();
  const stalePreview = () => new HttpError(409, '日历目标、授权或预览已变化，请重新检查远端变化');
  const expire = () => {
    for (const [token, preview] of pending)
      if (preview.expires <= Date.now()) pending.delete(token);
  };
  db.exec(
    'CREATE TABLE IF NOT EXISTS studio_calendar(scope TEXT,uid TEXT,revision TEXT,etag TEXT,event TEXT,resource TEXT,PRIMARY KEY(scope,uid))',
  );
  if (
    !db
      .prepare('PRAGMA table_info(studio_calendar)')
      .all()
      .some((r) => (r as { name: string }).name === 'resource')
  )
    db.exec('ALTER TABLE studio_calendar ADD COLUMN resource TEXT');
  db.exec(
    'CREATE TABLE IF NOT EXISTS studio_calendar_target(target TEXT NOT NULL, scope TEXT NOT NULL, PRIMARY KEY(target,scope))',
  );
  function davConnection() {
    const url = process.env.DOOKNOW_CALDAV_URL,
      authorization = process.env.DOOKNOW_CALDAV_AUTHORIZATION;
    if (!url || !authorization) throw new HttpError(409, '尚未配置 CalDAV 端点及认证');
    let base: URL;
    try {
      base = new URL(url);
    } catch {
      throw new HttpError(400, 'CalDAV 端点格式无效');
    }
    if (
      base.protocol !== 'https:' ||
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !base.pathname.endsWith('/')
    )
      throw new HttpError(400, '请指定 HTTPS 日历集合目录');
    const leaf = base.pathname.split('/').filter(Boolean).at(-1) || '';
    const label =
      /^[a-zA-Z0-9_-]{1,24}$/.test(leaf) && !authorization.includes(leaf) ? leaf : '集合';
    return {
      base,
      authorization,
      calendarId: '',
      target: 'CalDAV · ' + base.origin + ' · ' + label + ' [' + hash(base.href).slice(0, 8) + ']',
    };
  }
  function configuration(req: FastifyRequest, provider: Provider) {
    checkOwner?.(req);
    const connection = () => {
      try {
        return provider === 'google' ? googleConnection() : davConnection();
      } catch (e) {
        grants.delete(provider);
        throw e;
      }
    };
    const { base, authorization, calendarId, target } = connection();
    const key = privateId('authorization', [provider, base.href, authorization]);
    const stable = provider === 'google' && calendarId.toLowerCase() !== 'primary';
    const previous = grants.get(provider);
    if (previous?.key !== key)
      grants.set(provider, {
        key,
        target: hash(base.href),
        epoch: randomUUID(),
        changed: !stable && previous?.target === hash(base.href),
      });
    const grant = grants.get(provider)!;
    const { epoch } = grant;
    const todo = service();
    // The normal owner view spans only 30 days before and 90 days after today.
    // Sync must see dormant events and tombstones before inferring a new UID.
    const snapshot = todo.snapshot({ kind: 'calendarEvent', all: true });
    if (
      snapshot.page.truncated ||
      snapshot.page.nextCursor ||
      snapshot.calendarEvents.length > MAX_EVENTS
    )
      throw new HttpError(413, '日程超过同步窗口，请缩小范围');
    const user = req as FastifyRequest & { ownerId: string; ownerSessionToken?: string };
    // Stable event identifiers never incorporate an access token. A refreshed
    // grant can still recover a previous insert by its deterministic resource ID.
    const resourceScope = hash([user.ownerId, base.href, snapshot.datasetId]);
    const namespace = privateId('target', [provider, resourceScope]);
    // Only a named Google calendar is stable across token rotations. For primary
    // or DAV collections the same URL may select a different account.
    const scope = privateId('stamp', [namespace, stable ? calendarId : key]);
    const binding = privateId('preview', [
      scope,
      provider,
      base.href,
      epoch,
      user.ownerSessionToken,
    ]);
    const destination = target + ' · 授权 ' + epoch.slice(0, 8);
    return {
      scope,
      namespace,
      resourceScope,
      binding,
      destination,
      base,
      authorization,
      todo,
      snapshot,
      grant,
    };
  }
  async function readDav(base: URL, authorization: string, zone: string) {
    let text: string;
    try {
      const res = await fetch(base, {
        method: 'REPORT',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { authorization, depth: '1', 'content-type': 'application/xml' },
        body: reportXml,
      });
      if (res.status !== 207 || !res.body) {
        await res.body?.cancel();
        throw invalidCalendar();
      }
      const reader = res.body.getReader(),
        parts: Buffer[] = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if ((total += value.length) > 5 * 1024 * 1024) {
          await reader.cancel();
          throw new HttpError(413, '日历超过 5 MiB');
        }
        parts.push(Buffer.from(value));
      }
      text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new KnowledgeError(502, 'CALDAV_READ', '读取日历失败，请检查认证及集合地址', true);
    }
    return davEvents(text, base, zone);
  }
  async function review(req: FastifyRequest, source: Provider, expected?: string) {
    const state = configuration(req, source);
    if (expected !== undefined && expected !== state.binding) throw stalePreview();
    const { base, authorization, scope, snapshot } = state;
    const stamps = db
      .prepare('SELECT uid,revision,etag,event,resource FROM studio_calendar WHERE scope=?')
      .all(scope) as Stamp[];
    // A legacy URL-only binding or a different grant is never write authority.
    // Keep its deletion guard even after another item has been linked again.
    const previous = new Set(
      db
        .prepare(
          `
      SELECT DISTINCT uid FROM studio_calendar
      WHERE scope IN (SELECT scope FROM studio_calendar_target WHERE target=? UNION SELECT ?)
        AND scope<>?
    `,
        )
        .pluck()
        .all(state.namespace, state.resourceScope, scope) as string[],
    );
    for (const stamp of stamps) previous.delete(stamp.uid);
    const events =
      source === 'google'
        ? await googleEvents(
            base,
            authorization,
            state.resourceScope,
            snapshot.settings.timeZone,
            snapshot.calendarEvents,
            stamps,
            () => checkOwner?.(req),
          )
        : await readDav(base, authorization, snapshot.settings.timeZone);
    const current = configuration(req, source);
    if (
      state.binding !== current.binding ||
      authorization !== current.authorization ||
      snapshot.version !== current.snapshot.version
    )
      throw stale();
    const proposals = davPreview(current.snapshot.calendarEvents, events, stamps);
    for (const p of proposals) {
      if (previous.has(p.uid) && (!p.local || !p.remote)) {
        p.direction = 'review';
        p.reason = '此日程曾在其他授权下同步，一端缺失，请先核对删除记录和账户';
      }
    }
    const changed = current.grant.changed || proposals.some((p) => previous.has(p.uid));
    if (source === 'google') {
      for (const p of proposals) {
        if (
          p.direction === 'push' &&
          (!p.local?.end ||
            p.local.start.timeMode === 'floating' ||
            p.local.end.timeMode === 'floating')
        ) {
          p.direction = 'review';
          p.reason = '请补充结束时间并将浮动时间固定到指定时区';
        }
      }
    }
    return { ...current, proposals, changed };
  }
  const identity = (scope: string, p: Proposal) =>
    hash([
      scope,
      p.uid,
      p.direction,
      p.local?.id,
      p.local?.revision,
      p.remote?.etag,
      p.remote?.href,
      p.remote?.item.raw,
    ]);
  app.post('/api/studio/calendar/preview', async (req) => {
    const { source } = z.strictObject({ source: provider }).parse(req.body || {});
    const { scope, binding, destination, proposals, changed } = await review(req, source);
    expire();
    const issue = (proposal: Proposal) => {
      if (pending.size >= 8192) pending.delete(pending.keys().next().value!);
      const token = randomBytes(32).toString('hex');
      pending.set(token, {
        binding,
        identity: identity(scope, proposal),
        expires: Date.now() + 600000,
      });
      return token;
    };
    return proposals.map((p) => ({
      title: p.title,
      reason: p.reason,
      direction: p.direction,
      token: issue(p),
      destination,
      rebind: changed,
      local: p.local?.start,
      remote: p.remote?.item.start,
      localTitle: p.local?.title,
      remoteTitle: p.remote?.item.title,
      localEnd: p.local?.end,
      remoteEnd: p.remote?.item.end,
      localDescription: p.local?.description,
      remoteDescription: p.remote?.item.description,
    }));
  });
  app.post('/api/studio/calendar/apply', async (req) => {
    const { token, source } = z
      .strictObject({ token: z.string().length(64), source: provider })
      .parse(req.body);
    expire();
    const ticket = pending.get(token);
    if (!ticket) throw stalePreview();
    const {
      scope,
      namespace,
      resourceScope,
      base,
      authorization,
      todo,
      proposals,
      snapshot,
      binding,
      grant,
    } = await review(req, source, ticket.binding);
    if (
      ticket.expires <= Date.now() ||
      pending.get(token) !== ticket ||
      configuration(req, source).binding !== binding
    )
      throw stalePreview();
    const p = proposals.find((p) => identity(scope, p) === ticket.identity);
    if (!p || p.direction === 'review') throw stale();
    const url =
      p.remote?.href ||
      (source === 'google'
        ? googleResource(base, resourceScope, p.uid)
        : new URL(calendarItemId(resourceScope, p.uid, null) + '.ics', base).href);
    // Consume before the first side effect. After an uncertain write a fresh
    // comparison can reconcile the existing UID without creating another copy.
    pending.delete(token);
    let etag: string, rev: string, id: string;
    if (p.direction === 'link') {
      id = p.local!.id;
      rev = p.local!.revision;
      etag = p.remote!.etag;
    } else if (p.direction === 'pull') {
      const remote = p.remote!,
        item = remote.item;
      id = p.local?.id || calendarItemId(scope, item.uid, null);
      if (!p.local && todo.getEntity('calendarEvent', id)) throw stale();
      const result = todo.command({
        requestId: randomUUID(),
        action: 'save_entity',
        payload: {
          kind: 'calendarEvent',
          expectedRevision: p.local?.revision,
          entity: {
            id,
            uid: p.uid,
            title: item.title,
            description: item.description,
            start: item.start,
            end: item.end,
            allDay: item.allDay,
            sourceId: null,
            component: 'VEVENT',
            sourceStatus: item.status,
            readOnly: false,
            rawSource:
              source === 'caldav' && Buffer.byteLength(item.raw) <= 65536 ? item.raw : null,
          },
        },
      });
      const saved = result.changed.find((c) => c.id === id);
      if (!saved) throw stale();
      rev = saved.revision;
      etag = remote.etag;
    } else {
      const local = p.local!;
      id = local.id;
      rev = local.revision;
      if (todo.getEntity('calendarEvent', id)?.revision !== rev) throw stale();
      if (source === 'google') {
        checkOwner?.(req);
        etag = await pushGoogle(base, authorization, url, local, p.remote);
      } else {
        const item: CalendarItem = {
          component: 'VEVENT',
          uid: p.uid,
          title: local.title,
          description: local.description,
          start: local.start,
          end: local.end,
          allDay: local.allDay,
          rrule: null,
          recurrenceId: null,
          recurrenceTimeZone: null,
          status: local.sourceStatus,
          excludedDates: [],
          additionalDates: [],
          raw: '',
        };
        const body = payload(item, snapshot.datasetId, p.remote);
        checkOwner?.(req);
        let response: Response;
        try {
          response = await fetch(url, {
            method: 'PUT',
            headers: {
              authorization,
              'content-type': 'text/calendar; charset=utf-8',
              ...(p.remote ? { 'if-match': p.remote.etag } : { 'if-none-match': '*' }),
            },
            body,
            redirect: 'error',
            signal: AbortSignal.timeout(12000),
          });
          await response.body?.cancel();
        } catch {
          throw new HttpError(409, '发送结果未确认，请重新核对远端日程');
        }
        etag = response.headers.get('etag') || '';
        if (![200, 201, 204].includes(response.status) || !strongTag(etag))
          throw new HttpError(409, '远端未确认新版本，请重新核对日程');
      }
      const current = configuration(req, source);
      if (current.binding !== binding || current.authorization !== authorization) throw stale();
    }
    db.transaction(() => {
      db.prepare(
        'INSERT OR REPLACE INTO studio_calendar(scope,uid,revision,etag,event,resource) VALUES (?,?,?,?,?,?)',
      ).run(scope, p.uid, rev, etag, id, hash(url));
      db.prepare('INSERT OR IGNORE INTO studio_calendar_target(target,scope) VALUES (?,?)').run(
        namespace,
        scope,
      );
    }).immediate();
    grant.changed = false;
    return { ok: true };
  });
}
