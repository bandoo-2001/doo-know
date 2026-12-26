import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import {
  published,
  type BatchReport,
  type DeliveryReport,
  type PersonalSite,
} from '../../../shared/personal-sites.js';
import { digestScope } from '../knowledge/publication-scope.js';

export type ActiveSite = {
  scope: string;
  site: PersonalSite;
  siteKey: string;
  audience: string;
  version: number;
  canonical: string;
};
export type Mail = (to: string, subject: string, text: string, messageId: string) => Promise<void>;
export function configuredMail(): Mail | undefined {
  const smtp = process.env.DOOKNOW_SITE_SMTP,
    from = process.env.DOOKNOW_SITE_SENDER;
  if (!smtp || !from) return;
  return async (to, subject, text, messageId) => {
    const { default: nodemailer } = await import('nodemailer');
    const transport = nodemailer.createTransport(smtp);
    try {
      await transport.sendMail({ from, to, subject, text, messageId });
    } finally {
      transport.close();
    }
  };
}
const missing = () => new HttpError(404, '站点、订阅或链接不可用');
const changed = () => new HttpError(409, '站点或文章已变化，请重新核对后发送');
const token = () => randomBytes(32).toString('hex');
const day = 86400000;
const lease = 180000;
const limits = { config: { rateLimit: { max: 6, timeWindow: '1 minute' } }, bodyLimit: 8192 };
const linkPolicy =
  "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const linkPath = (a: ActiveSite) => a.canonical + '/blog/sites/' + a.site.slug;
const messageId = (a: ActiveSite, reference: string) =>
  '<' + reference + '@' + new URL(a.canonical).hostname + '>';
type Delivery = 'sent' | 'failed' | 'unknown';

// SMTP can disconnect after accepting a message. Only a definite rejection or
// authentication error may be requeued without a manual reconciliation.
async function send(
  mail: Mail,
  to: string,
  subject: string,
  text: string,
  id: string,
): Promise<Delivery> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error('delivery timeout')), 15000);
    });
    await Promise.race([mail(to, subject, text, id), timeout]);
    return 'sent';
  } catch (error) {
    const result = error as { code?: string; responseCode?: number } | null;
    if (
      result &&
      (['EAUTH', 'EENVELOPE', 'EDNS'].includes(result.code || '') ||
        (typeof result.responseCode === 'number' &&
          result.responseCode >= 400 &&
          result.responseCode < 600))
    )
      return 'failed';
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}
type Batch = { edition: string; version: number; state: string; result: string };
type Reader = { email: string; code: string };
const notification = z.strictObject({
  scope: z.uuid(),
  id: z.uuid(),
  article: z.uuid(),
  version: z.int().positive(),
  requestId: z.uuid(),
});

export function registerSiteMail(
  app: FastifyInstance,
  db: AppDatabase,
  mail: Mail | undefined,
  access: (req: FastifyRequest) => ActiveSite,
  byId: (id: string) => ActiveSite,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS site_readers(site TEXT,email TEXT,confirmed INTEGER,code TEXT UNIQUE,created INTEGER, PRIMARY KEY(site,email));
 CREATE TABLE IF NOT EXISTS site_unsubscribe(token TEXT PRIMARY KEY,reader TEXT NOT NULL,host TEXT NOT NULL,slug TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS site_unsubscribe_reader ON site_unsubscribe(reader);
 CREATE TABLE IF NOT EXISTS site_delivery(audience TEXT NOT NULL,reader TEXT NOT NULL,article TEXT NOT NULL,edition TEXT NOT NULL,
    reference TEXT NOT NULL UNIQUE,state TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(audience,reader,edition));
 CREATE INDEX IF NOT EXISTS site_delivery_review ON site_delivery(audience,state,updated);
 CREATE TABLE IF NOT EXISTS site_batches(audience TEXT NOT NULL,request TEXT NOT NULL,edition TEXT NOT NULL,
    version INTEGER NOT NULL,state TEXT NOT NULL,updated INTEGER NOT NULL,result TEXT,PRIMARY KEY(audience,request));
 CREATE UNIQUE INDEX IF NOT EXISTS site_batches_active ON site_batches(audience,edition) WHERE state='sending';`);
  // Stale deliveries are never counted as sent and never automatically retried.
  function expire(audience: string) {
    const cutoff = Date.now() - lease;
    db.prepare(
      "UPDATE site_delivery SET state='unknown' WHERE audience=? AND state='sending' AND updated<?",
    ).run(audience, cutoff);
    db.prepare(
      "UPDATE site_batches SET state='interrupted' WHERE audience=? AND state='sending' AND updated<?",
    ).run(audience, cutoff);
  }
  function report(audience: string): DeliveryReport {
    expire(audience);
    const subscribers = Number(
      db
        .prepare('SELECT COUNT(*) FROM site_readers WHERE site=? AND confirmed=1')
        .pluck()
        .get(audience),
    );
    const uncertain = db
      .prepare(
        "SELECT article,reference,updated FROM site_delivery WHERE audience=? AND state='unknown' ORDER BY updated DESC LIMIT 100",
      )
      .all(audience) as DeliveryReport['uncertain'];
    return { subscribers, uncertain };
  }
  app.post('/blog/sites/:slug/subscribe', limits, async (req, reply) => {
    const a = access(req);
    if (!mail || !a.site.subscription) throw missing();
    if (req.headers.origin !== a.canonical) throw new HttpError(403, '请从站内订阅');
    if (typeof req.body !== 'string') throw new HttpError(400, '请通过表单提交');
    const email = z
      .email()
      .max(254)
      .parse(new URLSearchParams(req.body).get('email'))
      .toLowerCase();
    const raw = token(),
      code = digestScope(raw);
    const added = db
      .prepare(
        `INSERT INTO site_readers VALUES(?,?,0,?,?) ON CONFLICT(site,email) DO UPDATE SET
   code=excluded.code,created=excluded.created WHERE confirmed=0 AND created<?`,
      )
      .run(a.audience, email, code, Date.now(), Date.now() - 3600000);
    if (added.changes) {
      const status = await send(
        mail,
        email,
        '确认订阅 ' + a.site.title,
        linkPath(a) + '/mail/confirm/' + raw,
        messageId(a, randomUUID()),
      );
      if (status === 'failed') {
        db.prepare('DELETE FROM site_readers WHERE site=? AND code=? AND confirmed=0').run(
          a.audience,
          code,
        );
        throw new HttpError(502, '确认信投递失败，请稍后重新订阅');
      }
      if (status === 'unknown') {
        db.prepare('UPDATE site_readers SET created=? WHERE site=? AND code=? AND confirmed=0').run(
          Date.now() - 3540000,
          a.audience,
          code,
        );
        throw new HttpError(502, '确认信投递结果待核对，如未收到请一分钟后重试');
      }
    }
    return reply.type('text/plain; charset=utf-8').send('如果需要确认，请查收邮件。');
  });
  type Params = { slug: string; action: string; code: string };
  function resolve(req: FastifyRequest<{ Params: Params }>) {
    const { action, code, slug } = req.params;
    if (!/^[0-9a-f]{64}$/.test(code)) throw missing();
    const key = digestScope(code);
    if (action === 'confirm') {
      const a = access(req);
      if (
        !a.site.subscription ||
        !mail ||
        !db
          .prepare(
            'SELECT 1 FROM site_readers WHERE site=? AND confirmed=0 AND code=? AND created>?',
          )
          .get(a.audience, key, Date.now() - day)
      )
        throw missing();
      return { reader: key, canonical: a.canonical, confirm: true };
    }
    if (action !== 'leave') throw missing();
    // Unsubscribe is intentionally independent of the current slug and state.
    // Only this specific, unguessable recipient link works at its original host.
    const entry = db
      .prepare('SELECT reader,host FROM site_unsubscribe WHERE token=? AND slug=?')
      .get(key, slug) as { reader: string; host: string } | undefined;
    if (!entry || req.hostname.toLowerCase() !== new URL(entry.host).hostname) throw missing();
    return { reader: entry.reader, canonical: entry.host, confirm: false };
  }
  const link = '/blog/sites/:slug/mail/:action/:code';
  app.get<{ Params: Params }>(link, async (req, reply) => {
    const decision = resolve(req);
    return reply
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'strict-origin')
      .header('Content-Security-Policy', linkPolicy)
      .type('text/html; charset=utf-8')
      .send(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>邮件订阅</title><form method="post"><button type="submit">' +
          (decision.confirm ? '确认订阅' : '确认退订') +
          '</button></form></html>',
      );
  });
  app.post<{ Params: Params }>(link, limits, async (req, reply) => {
    const decision = db
      .transaction(() => {
        const item = resolve(req);
        if (req.headers.origin !== item.canonical) throw new HttpError(403, '请从确认页操作');
        if (item.confirm) {
          const result = db
            .prepare('UPDATE site_readers SET confirmed=1,code=? WHERE code=? AND confirmed=0')
            .run(randomUUID(), item.reader);
          if (!result.changes) throw missing();
        } else {
          db.prepare('DELETE FROM site_readers WHERE confirmed=1 AND code=?').run(item.reader);
          db.prepare('DELETE FROM site_unsubscribe WHERE reader=?').run(item.reader);
        }
        return item;
      })
      .immediate();
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/plain; charset=utf-8')
      .send(decision.confirm ? '订阅已确认' : '已退订');
  });
  const due = ` FROM site_readers r LEFT JOIN site_delivery d ON d.audience=r.site AND d.reader=r.code AND d.edition=?
 WHERE r.site=? AND r.confirmed=1 AND (d.state IS NULL OR d.state='failed')`;
  app.post('/api/studio/sites/notify', async (req, reply) => {
    if (!mail) throw missing();
    const { id, article, version, requestId, scope } = notification.parse(req.body);
    const original = byId(id),
      audience = original.audience;
    const page = published(original.site).find((p) => p.id === article);
    if (
      scope !== original.scope ||
      !page ||
      !original.site.subscription ||
      version !== original.version
    )
      throw changed();
    const publication = linkPath(original) + '/' + article;
    // A title, body or address change is a new edition. Theme and scheduling
    // changes alone do not justify a second message.
    const edition = digestScope(publication, page.title, page.summary, page.markdown);
    const start = db
      .transaction((): { replay: BatchReport } | { readers: Reader[] } => {
        expire(audience);
        const prior = db
          .prepare(
            'SELECT edition,version,state,result FROM site_batches WHERE audience=? AND request=?',
          )
          .get(audience, requestId) as Batch | undefined;
        if (prior) {
          if (prior.edition !== edition || prior.version !== version || prior.state !== 'done')
            throw new HttpError(409, '批次已变化、正在发送或需要核对，请刷新');
          return { replay: JSON.parse(prior.result) as BatchReport };
        }
        if (
          !db
            .prepare("INSERT OR IGNORE INTO site_batches VALUES(?,?,?,?,'sending',?,NULL)")
            .run(audience, requestId, edition, version, Date.now()).changes
        )
          throw new HttpError(409, '该文章已在发送，请勿重复提交');
        const readers = db
          .prepare(
            'SELECT r.email,r.code' +
              due +
              ' ORDER BY (d.state IS NOT NULL),r.created,r.code LIMIT 50',
          )
          .all(edition, audience) as Reader[];
        return { readers };
      })
      .immediate();
    if ('replay' in start) return start.replay;
    const result: BatchReport = { sent: 0, failed: 0, unknown: 0, remaining: 0, stopped: false };
    const deadline = Date.now() + 90000;
    for (const reader of start.readers) {
      if (Date.now() > deadline || req.raw.aborted || reply.raw.destroyed) {
        result.stopped = true;
        break;
      }
      const reference = randomUUID(),
        leave = token();
      const outcome = db
        .transaction(() => {
          let live: ActiveSite;
          try {
            live = byId(id);
          } catch {
            return 'stop';
          }
          if (
            live.audience !== audience ||
            live.version !== version ||
            !live.site.subscription ||
            !published(live.site).some((p) => p.id === article)
          )
            return 'stop';
          if (
            !db
              .prepare(
                'SELECT 1 FROM site_readers WHERE site=? AND code=? AND confirmed=1 AND email=?',
              )
              .get(audience, reader.code, reader.email)
          )
            return 'skip';
          const claim = db
            .prepare(
              `INSERT INTO site_delivery VALUES(?,?,?,?,?,'sending',?) ON CONFLICT(audience,reader,edition)
        DO UPDATE SET reference=excluded.reference,state='sending',updated=excluded.updated WHERE state='failed'`,
            )
            .run(audience, reader.code, article, edition, reference, Date.now());
          if (!claim.changes) return 'skip';
          db.prepare('INSERT INTO site_unsubscribe VALUES(?,?,?,?)').run(
            digestScope(leave),
            reader.code,
            live.canonical,
            live.site.slug,
          );
          return 'ok';
        })
        .immediate();
      if (outcome === 'stop') {
        result.stopped = true;
        break;
      }
      if (outcome === 'skip') continue;
      const state = await send(
        mail,
        reader.email,
        page.title,
        publication + '\n退订 ' + linkPath(original) + '/mail/leave/' + leave,
        messageId(original, reference),
      );
      db.prepare(
        "UPDATE site_delivery SET state=?,updated=? WHERE reference=? AND state='sending'",
      ).run(state, Date.now(), reference);
      if (state === 'failed')
        db.prepare('DELETE FROM site_unsubscribe WHERE token=?').run(digestScope(leave));
      result[state]++;
    }
    result.remaining = Number(
      db
        .prepare('SELECT COUNT(*)' + due)
        .pluck()
        .get(edition, audience),
    );
    db.prepare(
      "UPDATE site_batches SET state='done',updated=?,result=? WHERE audience=? AND request=? AND state='sending'",
    ).run(Date.now(), JSON.stringify(result), audience, requestId);
    return result;
  });
  app.post('/api/studio/sites/delivery', async (req) => {
    const { id, reference, action, scope } = z
      .strictObject({
        id: z.uuid(),
        reference: z.uuid(),
        scope: z.uuid(),
        action: z.enum(['accepted', 'retry']),
      })
      .parse(req.body);
    const { audience, scope: activeScope } = byId(id);
    if (activeScope !== scope) throw changed();
    const result = db
      .prepare(
        "UPDATE site_delivery SET state=?,updated=? WHERE audience=? AND reference=? AND state='unknown'",
      )
      .run(action === 'accepted' ? 'sent' : 'failed', Date.now(), audience, reference);
    if (!result.changes) throw changed();
    return { ok: true };
  });
  return { report };
}
