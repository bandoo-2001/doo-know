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
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import type { SiteOverview } from '../../../shared/publication-overview.js';
import {
  siteSchema,
  maxSiteBytes,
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
  articles: WebArticle[],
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
const selectors = z.union([
  z.strictObject({ selected: z.union([z.uuid(), z.literal('first')]).optional() }),
  z.strictObject({ overview: z.literal('1') }),
]);
const stale = () => new HttpError(409, '站点、绑定或授权已变更，请重新载入并核对');
const baseSelect = `SELECT s.id,s.data,s.version,g.stamp,g.audience FROM personal_sites s LEFT JOIN site_grants g
 ON g.binding=s.binding AND g.id=s.id AND g.version=s.version WHERE s.binding=?`;
// Read legacy snapshots without re-enabling the retired visitor interaction settings.
function storedSite(raw: string): PersonalSite {
  const { comments: _comments, subscription: _subscription, ...site } = JSON.parse(raw);
  return siteSchema.parse(site);
}
export function registerPersonalSites(
  app: FastifyInstance,
  db: AppDatabase,
  binding: () => string,
  origin: string,
) {
  const domains = [
    ...new Set(
      (process.env.DOOKNOW_SITE_DOMAINS || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => z.hostname().safeParse(s).success),
    ),
  ];
  const authority = publicationScope(db, binding, origin);
  db.exec(`
 CREATE TABLE IF NOT EXISTS personal_sites(binding TEXT,id TEXT,slug TEXT,version INTEGER,data TEXT,PRIMARY KEY(binding,id),UNIQUE(binding,slug));
 CREATE TABLE IF NOT EXISTS site_grants(binding TEXT,id TEXT,version INTEGER,stamp TEXT,audience TEXT,PRIMARY KEY(binding,id));
 CREATE TABLE IF NOT EXISTS site_views(site TEXT,day TEXT,article TEXT,source TEXT,count INTEGER,PRIMARY KEY(site,day,article,source));`);
  function read(ctx: PublicationScope, id: string) {
    return db.prepare(baseSelect + ' AND s.id=?').get(ctx.binding, id) as Row | undefined;
  }
  function resolve(ctx: PublicationScope, row?: Row) {
    if (!row || row.stamp !== ctx.stamp || !row.audience) throw missing();
    const site = storedSite(row.data);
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
  app.get('/api/studio/sites', async (req) => {
    const ctx = authority();
    const query = selectors.parse(req.query);
    function describeSite(row: Row) {
      const site = storedSite(row.data);
      const needsApproval =
        row.stamp !== ctx.stamp ||
        !row.audience ||
        (!!site.domain && !domains.includes(site.domain));
      if (needsApproval) {
        site.enabled = false;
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
      directory,
      items: rows.map((row) => {
        const { site, needsApproval } = describeSite(row);
        const key = digestScope(ctx.binding, row.id);
        return {
          site,
          version: row.version,
          needsApproval,
          totals: db
            .prepare(
              'SELECT article,SUM(count) AS count FROM site_views WHERE site=? GROUP BY article ORDER BY count DESC',
            )
            .all(key),
        };
      }),
    };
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
  // Withdrawal remains available even for an invalid local draft or unconfigured domain.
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
          "UPDATE personal_sites SET version=version+1,data=json_set(data,'$.enabled',json('false')) WHERE binding=? AND id=? AND version=?",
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
  function count(site: string, article: string) {
    try {
      // Preserve old totals and increment a single counter without collecting dates or referrers.
      db.prepare(
        "INSERT INTO site_views VALUES(?,'',?,'',1) ON CONFLICT(site,day,article,source) DO UPDATE SET count=count+1",
      ).run(site, article);
    } catch {
      /* Analytics must not block reading. */
    }
  }
  for (const suffix of ['', '/:id'])
    app.get('/blog/sites/:slug' + suffix, async (req, reply) => {
      const { site, siteKey, canonical } = access(req),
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
      const query = z.object({ q: z.string().max(100).default('') }).parse(req.query);
      if (req.method === 'GET') count(siteKey, id || '');
      return reply
        .header(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        )
        .type('text/html; charset=utf-8')
        .send(render(site, canonical, page, query.q, posts));
    });
}
