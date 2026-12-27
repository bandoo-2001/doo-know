import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import MarkdownIt from 'markdown-it';
import sanitize from 'sanitize-html';
import { z } from 'zod';
import {
  publicationScope,
  digestScope,
  type PublicationScope,
} from '../knowledge/publication-scope.js';
import { configuredMail, registerSiteMail, type Mail, type ActiveSite } from './site-mail.js';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import type { SiteOverview } from '../../../shared/publication-overview.js';
import {
  siteSchema,
  maxSiteBytes,
  type SiteComment,
  published,
  type PersonalSite,
  type WebArticle,
} from '../../../shared/personal-sites.js';
const missing = () => new HttpError(404, '站点或文章不可用');
const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
const md = new MarkdownIt({ html: false });
const publicRoot = (site: PersonalSite) => '/blog/sites/' + site.slug;
function render(
  site: PersonalSite,
  origin: string,
  page: WebArticle | undefined,
  query: string,
  comments: { name: string; body: string; reply: string }[],
  articles: WebArticle[],
  mail: boolean,
  nextComment?: number,
) {
  const base = publicRoot(site),
    url = origin + base + (page ? '/' + page.id : '');
  const title = escape(page?.title || site.title);
  const post = (p: WebArticle) => '<a href="' + base + '/' + p.id + '">' + escape(p.title) + '</a>';
  const groups = new Map<string, WebArticle[]>();
  for (const p of articles) {
    if (
      ![p.title, p.summary, p.markdown, p.section]
        .join(' ')
        .toLowerCase()
        .includes(query.toLowerCase())
    )
      continue;
    if (!groups.has(p.section)) groups.set(p.section, []);
    groups.get(p.section)!.push(p);
  }
  const listing =
    [...groups]
      .map(
        ([section, items]) =>
          '<section><h2>' +
          escape(section || '文档') +
          '</h2>' +
          items.map((p) => '<p>' + post(p) + '</p>').join('') +
          '</section>',
      )
      .join('') || '<p>暂无匹配内容</p>';
  const body = page
    ? sanitize(md.render(page.markdown), {
        allowedTags: [...sanitize.defaults.allowedTags, 'h1', 'h2'],
        allowedAttributes: {},
        allowedSchemes: [],
      })
    : listing;
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    title +
    '</title><meta name="description" content="' +
    escape(page?.summary || site.summary) +
    '"><link rel="canonical" href="' +
    escape(url) +
    '"><style>body{margin:2rem auto;max-width:960px;padding:1rem;font:17px/1.9 system-ui;color:#223344;overflow-wrap:anywhere}a{color:' +
    { 青绿: '#196f60', 靛蓝: '#4446a3', 砂岩: '#914625' }[site.theme] +
    '}button,input,textarea{font:inherit;max-width:90%;margin:.3rem;padding:.25rem .6rem}pre{overflow:auto}article{max-width:720px;margin:auto}aside{border-top:1px solid #ccc;margin-top:2rem}</style><header><a href="' +
    base +
    '">' +
    escape(site.title) +
    '</a><form action="' +
    base +
    '"><input name="q" value="' +
    escape(query) +
    '" placeholder="搜索公开文档"><button>搜索</button></form></header><article><h1>' +
    title +
    '</h1><p>' +
    escape(page?.summary || site.summary) +
    '</p>' +
    body +
    '</article>' +
    (page ? '<aside><details><summary>文档目录</summary>' + listing + '</details></aside>' : '') +
    (page && site.comments
      ? '<aside><h2>评论</h2>' +
        comments
          .map(
            (c) =>
              '<p><b>' +
              escape(c.name) +
              '</b> ' +
              escape(c.body) +
              '</p>' +
              (c.reply ? '<blockquote>' + escape(c.reply) + '</blockquote>' : ''),
          )
          .join('') +
        (nextComment ? '<a href="?before=' + nextComment + '">查看更早的评论</a>' : '') +
        '<form method="post" action="' +
        base +
        '/' +
        page.id +
        '/comment"><input name="name" placeholder="昵称" required maxlength="32"><textarea name="body" required placeholder="审核后公开" maxlength="1000"></textarea><input name="company" hidden><button>提交评论</button></form></aside>'
      : '') +
    (site.subscription && mail
      ? '<form method="post" action="' +
        base +
        '/subscribe"><input name="email" type="email" required placeholder="邮箱地址"><button>订阅更新</button></form>'
      : '') +
    '</html>'
  );
}

type Row = {
  id: string;
  version: number;
  data: string;
  stamp: string | null;
  audience: string | null;
};
type MessageRow = Omit<SiteComment, 'revision'> & { cursor: number };
const selectors = z.union([
  z.strictObject({ selected: z.union([z.uuid(), z.literal('first')]).optional() }),
  z.strictObject({ overview: z.literal('1') }),
]);
const stale = () => new HttpError(409, '站点、绑定或授权已变更，请重新载入并核对');
const baseSelect = `SELECT s.id,s.data,s.version,g.stamp,g.audience FROM personal_sites s LEFT JOIN site_grants g
 ON g.binding=s.binding AND g.id=s.id AND g.version=s.version WHERE s.binding=?`;
function revision(c: MessageRow) {
  return digestScope(c.id, c.approved, c.reply);
}
export function registerPersonalSites(
  app: FastifyInstance,
  db: AppDatabase,
  binding: () => string,
  origin: string,
  deliver?: Mail,
) {
  const domains = [
    ...new Set(
      (process.env.DOOKNOW_SITE_DOMAINS || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => z.hostname().safeParse(s).success),
    ),
  ];
  const mail = deliver || configuredMail();
  const authority = publicationScope(db, binding, origin);
  db.exec(`
 CREATE TABLE IF NOT EXISTS personal_sites(binding TEXT,id TEXT,slug TEXT,version INTEGER,data TEXT,PRIMARY KEY(binding,id),UNIQUE(binding,slug));
 CREATE TABLE IF NOT EXISTS site_grants(binding TEXT,id TEXT,version INTEGER,stamp TEXT,audience TEXT,PRIMARY KEY(binding,id));
 CREATE TABLE IF NOT EXISTS site_messages(site TEXT,id TEXT PRIMARY KEY,article TEXT,name TEXT,body TEXT,approved INTEGER DEFAULT 0,reply TEXT DEFAULT '');
 CREATE INDEX IF NOT EXISTS site_messages_site ON site_messages(site);
 CREATE INDEX IF NOT EXISTS site_messages_article ON site_messages(site,article,approved);
 CREATE TABLE IF NOT EXISTS site_views(site TEXT,day TEXT,article TEXT,source TEXT,count INTEGER,PRIMARY KEY(site,day,article,source));`);
  function read(ctx: PublicationScope, id: string) {
    return db.prepare(baseSelect + ' AND s.id=?').get(ctx.binding, id) as Row | undefined;
  }
  function resolve(ctx: PublicationScope, row?: Row): ActiveSite {
    if (!row || row.stamp !== ctx.stamp || !row.audience) throw missing();
    const site = siteSchema.parse(JSON.parse(row.data));
    if (!site.enabled || (site.domain && !domains.includes(site.domain))) throw missing();
    return {
      site,
      scope: ctx.stamp,
      siteKey: digestScope(ctx.binding, row.id),
      audience: row.audience,
      version: row.version,
      canonical: site.domain ? 'https://' + site.domain : origin,
    };
  }
  function access(req: FastifyRequest) {
    const ctx = authority();
    const { slug } = req.params as { slug: string };
    const site = resolve(
      ctx,
      db.prepare(baseSelect + ' AND s.slug=?').get(ctx.binding, slug) as Row | undefined,
    );
    if (req.hostname.toLowerCase() !== new URL(site.canonical).hostname) throw missing();
    return site;
  }
  function byId(id: string) {
    const ctx = authority();
    return resolve(ctx, read(ctx, id));
  }
  const deliveries = registerSiteMail(app, db, mail, access, byId);
  function comments(audience: string, before = Number.MAX_SAFE_INTEGER) {
    const rows = db
      .prepare(
        'SELECT rowid AS cursor,id,article,name,body,approved,reply FROM site_messages WHERE site=? AND rowid<? ORDER BY rowid DESC LIMIT 51',
      )
      .all(audience, before) as MessageRow[];
    return {
      comments: rows.slice(0, 50).map((row) => ({
        id: row.id,
        article: row.article,
        name: row.name,
        body: row.body,
        approved: row.approved,
        reply: row.reply,
        revision: revision(row),
      })),
      nextComment: rows.length > 50 ? rows[49].cursor : null,
    };
  }
  app.get('/api/studio/sites', async (req) => {
    const ctx = authority();
    const query = selectors.parse(req.query);
    function describeSite(row: Row) {
      const site = siteSchema.parse(JSON.parse(row.data));
      const needsApproval =
        row.stamp !== ctx.stamp ||
        !row.audience ||
        (!!site.domain && !domains.includes(site.domain));
      if (needsApproval) {
        site.enabled = false;
        site.subscription = false;
      }
      return { site, needsApproval };
    }
    if ('overview' in query) {
      const now = Date.now();
      const rows = db.prepare(baseSelect).all(ctx.binding) as Row[];
      const items = rows.map((row): SiteOverview => {
        const { site, needsApproval } = describeSite(row);
        const pages = published(site, now);
        const ends = pages.flatMap((p) => (p.end === null ? [] : [p.end]));
        return {
          id: site.id,
          title: site.title,
          enabled: site.enabled,
          needsApproval,
          articles: pages.length,
          pages: pages.map(({ id, title, section, sourceNoteId, end }) => ({
            id,
            title,
            section,
            sourceNoteId,
            end,
          })),
          nextExpiry: ends.length ? Math.min(...ends) : null,
        };
      });
      return { items };
    }
    const { selected } = query;
    const directory = db
      .prepare(
        "SELECT id,json_extract(data,'$.title') AS title FROM personal_sites WHERE binding=? ORDER BY rowid DESC",
      )
      .all(ctx.binding) as { id: string; title: string }[];
    const chosen = selected === 'first' ? directory[0]?.id : selected;
    const rows = chosen
      ? [read(ctx, chosen)].filter((r): r is Row => !!r)
      : (db.prepare(baseSelect).all(ctx.binding) as Row[]);
    return {
      scope: ctx.stamp,
      domains,
      mail: !!mail,
      directory,
      items: rows.map((row) => {
        const { site, needsApproval } = describeSite(row);
        const key = digestScope(ctx.binding, row.id);
        const audience = needsApproval ? '' : row.audience!;
        return {
          site,
          version: row.version,
          needsApproval,
          ...deliveries.report(audience),
          ...comments(audience),
          views: db
            .prepare(
              'SELECT day,article,source,count FROM site_views WHERE site=? ORDER BY day DESC,count DESC LIMIT 500',
            )
            .all(key),
          totals: db
            .prepare(
              'SELECT article,SUM(count) AS count FROM site_views WHERE site=? GROUP BY article ORDER BY count DESC',
            )
            .all(key),
        };
      }),
    };
  });
  app.get<{ Params: { id: string } }>('/api/studio/sites/:id/comments', async (req) => {
    const ctx = authority(),
      row = read(ctx, req.params.id);
    if (!row || row.stamp !== ctx.stamp || !row.audience) throw missing();
    const { before } = z
      .strictObject({ before: z.coerce.number().int().positive() })
      .parse(req.query);
    return comments(row.audience, before);
  });
  const writeGrant = db.prepare('INSERT OR REPLACE INTO site_grants VALUES(?,?,?,?,?)');
  app.put('/api/studio/sites', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const { site, version, scope } = z
      .strictObject({
        site: siteSchema,
        version: z.number().int().nonnegative(),
        scope: z.uuid(),
      })
      .parse(req.body);
    if (site.enabled && site.domain && !domains.includes(site.domain))
      throw new HttpError(400, '请先配置已验证域名');
    if (site.enabled && site.subscription && !mail)
      throw new HttpError(400, '邮件投递尚未配置，关闭邮件订阅后可继续保存');
    if (!site.enabled) site.subscription = false;
    const body = JSON.stringify(site);
    if (Buffer.byteLength(body) > maxSiteBytes)
      throw new HttpError(413, '每个站点的公开副本和设置合计上限为 1.8 MB');
    return db
      .transaction(() => {
        const ctx = authority();
        if (scope !== ctx.stamp) throw stale();
        const prior = read(ctx, site.id);
        if (prior?.version !== version && !(version === 0 && !prior)) throw stale();
        if (
          !version &&
          Number(
            db
              .prepare('SELECT COUNT(*) FROM personal_sites WHERE binding=?')
              .pluck()
              .get(ctx.binding),
          ) >= 100
        )
          throw new HttpError(413, '每个知识库最多 100 个站点');
        const before: PersonalSite | undefined = prior && JSON.parse(prior.data);
        const keepAudience =
          prior?.stamp === ctx.stamp &&
          before?.domain === site.domain &&
          before?.slug === site.slug;
        const audience = (keepAudience && prior?.audience) || randomUUID();
        const saved =
          version === 0
            ? db
                .prepare('INSERT OR IGNORE INTO personal_sites VALUES (?,?,?,1,?)')
                .run(ctx.binding, site.id, site.slug, body)
            : db
                .prepare(
                  'UPDATE OR IGNORE personal_sites SET slug=?,data=?,version=version+1 WHERE binding=? AND id=? AND version=?',
                )
                .run(site.slug, body, ctx.binding, site.id, version);
        if (!saved.changes) throw new HttpError(409, '路径已被占用，请修改后再保存');
        writeGrant.run(ctx.binding, site.id, version + 1, ctx.stamp, audience);
        return { version: version + 1 };
      })
      .immediate();
  });
  // A withdrawal must not depend on valid SMTP, domain configuration, all page
  // fields being parseable, or local, not-yet-saved edits passing validation.
  app.post('/api/studio/sites/stop', async (req) => {
    const input = z
      .strictObject({ id: z.uuid(), version: z.int().positive(), scope: z.uuid() })
      .parse(req.body);
    return db
      .transaction(() => {
        const ctx = authority();
        if (input.scope !== ctx.stamp) throw stale();
        const prior = read(ctx, input.id);
        if (!prior || prior.version !== input.version) throw stale();
        db.prepare(
          "UPDATE personal_sites SET version=version+1,data=json_set(data,'$.enabled',json('false'),'$.subscription',json('false')) WHERE binding=? AND id=? AND version=?",
        ).run(ctx.binding, input.id, input.version);
        writeGrant.run(
          ctx.binding,
          input.id,
          input.version + 1,
          ctx.stamp,
          (prior.stamp === ctx.stamp && prior.audience) || randomUUID(),
        );
        return { version: input.version + 1 };
      })
      .immediate();
  });
  app.post('/api/studio/sites/revoke-reader', async (req) => {
    const { id, scope, email, version } = z
      .strictObject({
        id: z.uuid(),
        scope: z.uuid(),
        version: z.int().positive(),
        email: z.email().max(254),
      })
      .parse(req.body);
    return db
      .transaction(() => {
        const ctx = authority(),
          current = read(ctx, id);
        if (
          scope !== ctx.stamp ||
          current?.stamp !== ctx.stamp ||
          current.version !== version ||
          !current.audience
        )
          throw stale();
        const code = db
          .prepare('SELECT code FROM site_readers WHERE site=? AND email=?')
          .pluck()
          .get(current.audience, email.toLowerCase());
        if (typeof code !== 'string') throw new HttpError(404, '当前站点未找到该邮箱订阅');
        db.prepare('DELETE FROM site_unsubscribe WHERE reader=?').run(code);
        db.prepare('DELETE FROM site_readers WHERE site=? AND code=?').run(current.audience, code);
        return { ok: true };
      })
      .immediate();
  });
  app.post('/api/studio/sites/moderate', async (req) => {
    const { site, id, reply, action, expected, scope } = z
      .strictObject({
        site: z.uuid(),
        id: z.uuid(),
        reply: z.string().max(1000),
        action: z.enum(['approve', 'hide', 'delete']),
        expected: z.string().length(64),
        scope: z.uuid(),
      })
      .parse(req.body);
    return db
      .transaction(() => {
        const ctx = authority(),
          target = read(ctx, site);
        if (scope !== ctx.stamp) throw stale();
        if (!target || target.stamp !== ctx.stamp || !target.audience) throw missing();
        const message = db
          .prepare('SELECT id,approved,reply FROM site_messages WHERE site=? AND id=?')
          .get(target.audience, id) as MessageRow | undefined;
        if (!message) throw missing();
        if (revision(message) !== expected)
          throw new HttpError(409, '评论已被其他页面修改，请刷新后核对');
        if (action === 'delete')
          db.prepare('DELETE FROM site_messages WHERE site=? AND id=?').run(target.audience, id);
        else
          db.prepare('UPDATE site_messages SET approved=?,reply=? WHERE site=? AND id=?').run(
            Number(action === 'approve'),
            reply,
            target.audience,
            id,
          );
        return {
          ok: true,
          revision:
            action === 'delete'
              ? undefined
              : revision({ ...message, approved: Number(action === 'approve'), reply }),
        };
      })
      .immediate();
  });
  const limits = { config: { rateLimit: { max: 6, timeWindow: '1 minute' } }, bodyLimit: 16384 };
  app.post('/blog/sites/:slug/:id/comment', limits, async (req, reply) => {
    const { site, audience, canonical } = access(req);
    const { id } = req.params as { id: string };
    if (!site.comments || !published(site).some((p) => p.id === id)) throw missing();
    if (req.headers.origin !== canonical || typeof req.body !== 'string')
      throw new HttpError(403, '请在文章页提交');
    const { name, body } = z
      .strictObject({
        name: z.string().trim().min(1).max(32),
        body: z.string().trim().min(1).max(1000),
        company: z.literal('').optional(),
      })
      .parse(Object.fromEntries(new URLSearchParams(req.body)));
    if (
      /https?:\/\//i.test(body) ||
      db
        .prepare('SELECT 1 FROM site_messages WHERE site=? AND article=? AND body=?')
        .get(audience, id, body)
    )
      throw new HttpError(400, '请勿重复提交或添加外链');
    db.prepare('INSERT INTO site_messages(site,id,article,name,body) VALUES(?,?,?,?,?)').run(
      audience,
      randomUUID(),
      id,
      name,
      body,
    );
    return reply.type('text/plain; charset=utf-8').send('已提交，等待审核。');
  });
  function count(site: string, article: string, referer?: string) {
    let source = '直接访问';
    try {
      source = new URL(referer || '').hostname.slice(0, 128) || source;
    } catch {
      /* no referral */
    }
    const date = new Date().toISOString().slice(0, 10);
    try {
      if (
        !db
          .prepare('SELECT 1 FROM site_views WHERE site=? AND day=? AND article=? AND source=?')
          .get(site, date, article, source) &&
        Number(
          db
            .prepare('SELECT COUNT(*) FROM site_views WHERE site=? AND day=? AND article=?')
            .pluck()
            .get(site, date, article),
        ) >= 100
      )
        source = '其他来源';
      db.prepare(
        'INSERT INTO site_views VALUES(?,?,?,?,1) ON CONFLICT(site,day,article,source) DO UPDATE SET count=count+1',
      ).run(site, date, article, source);
    } catch {
      /* An analytics write must never turn a valid publication into an error. */
    }
  }
  for (const suffix of ['', '/:id'])
    app.get('/blog/sites/:slug' + suffix, async (req, reply) => {
      const { site, siteKey, audience, canonical } = access(req),
        id = (req.params as { id?: string }).id;
      const posts = published(site),
        base = canonical + publicRoot(site);
      reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'strict-origin');
      if (id === 'sitemap.xml')
        return reply
          .type('application/xml')
          .send(
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
              [base, ...posts.map((p) => base + '/' + p.id)]
                .map((url) => '<url><loc>' + escape(url) + '</loc></url>')
                .join('') +
              '</urlset>',
          );
      const page = posts.find((p) => p.id === id);
      if (id && !page) throw missing();
      const query = z
        .object({
          q: z.string().max(100).default(''),
          before: z.coerce.number().int().positive().default(Number.MAX_SAFE_INTEGER),
        })
        .parse(req.query);
      const visible =
        page && site.comments
          ? (db
              .prepare(
                'SELECT rowid AS cursor,name,body,reply FROM site_messages WHERE site=? AND article=? AND approved=1 AND rowid<? ORDER BY rowid DESC LIMIT 101',
              )
              .all(audience, id, query.before) as MessageRow[])
          : [];
      const more = visible.length > 100 ? visible[99].cursor : undefined;
      if (req.method === 'GET') count(siteKey, id || '', req.headers.referer);
      return reply
        .header(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        )
        .type('text/html; charset=utf-8')
        .send(render(site, canonical, page, query.q, visible.slice(0, 100), posts, !!mail, more));
    });
}
