import { it, expect, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { invalidateRemoteAuth } from '../packages/core/auth/remote-auth';
import { registerPersonalSites } from '../apps/server/blog/personal-sites';
import { published, type PersonalSite } from '../shared/personal-sites';
import { createFixture, loginFixtureOwner, origin } from './support/fixture';
const article = randomUUID();
const site: PersonalSite = {
  id: randomUUID(),
  title: '示例站点',
  slug: 'docs',
  theme: '青绿',
  enabled: true,
  domain: '',
  summary: '测试',
  pages: [
    {
      id: article,
      title: '文章',
      markdown: '# 正文\n\n<script>alert(1)</script>\n\n![private](/api/notes/private)',
      summary: '摘要',
      start: 1,
      end: null,
      section: '技术',
    },
    {
      id: randomUUID(),
      title: '私人草稿',
      markdown: '不公开',
      summary: '',
      section: '工作',
      start: null,
      end: null,
    },
  ],
};
it('only publishes during the explicit window', () => {
  expect(published({ ...site, enabled: false })).toHaveLength(0);
  expect(
    published({ ...site, pages: [{ ...site.pages[0], start: 50, end: 100 }] }, 49),
  ).toHaveLength(0);
  expect(
    published({ ...site, pages: [{ ...site.pages[0], start: 50, end: 100 }] }, 50),
  ).toHaveLength(1);
  expect(
    published({ ...site, pages: [{ ...site.pages[0], start: 50, end: 100 }] }, 100),
  ).toHaveLength(0);
});
it('protects management and keeps retired visitor actions inaccessible', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    for (const url of [
      '/api/studio',
      '/api/studio/shares',
      '/api/studio/sites',
      '/api/studio/sites?overview=1',
      '/api/library-files/audit',
    ])
      expect((await f.app.inject({ url })).statusCode).toBe(401);
    const scope = (await f.app.inject({ url: '/api/studio/sites', headers })).json().scope;
    const put = (version: number, enabled = true) =>
      f.app.inject({
        url: '/api/studio/sites',
        method: 'PUT',
        headers,
        payload: { site: { ...site, enabled }, version, scope },
      });
    expect((await put(0)).statusCode).toBe(200);
    expect((await put(0)).statusCode).toBe(409);
    const base = '/blog/sites/docs',
      url = base + '/' + article;
    const view = () => f.app.inject({ url });
    expect((await f.app.inject({ url: base })).body).not.toContain('私人草稿');
    expect((await f.app.inject({ url: base + '/' + site.pages[1].id })).statusCode).toBe(404);
    expect((await f.app.inject({ url: base + '/sitemap.xml' })).body).toContain(article);
    const res = await view();
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('正文');
    expect(res.body).not.toContain('<script>');
    expect(res.body).not.toContain('/api/notes/private');
    expect(res.body).not.toMatch(/订阅更新|审核后公开|\/comment/);
    for (const entry of [
      url + '/comment',
      base + '/subscribe',
      '/api/studio/sites/moderate',
      '/api/studio/sites/notify',
      '/api/studio/sites/delivery',
    ]) {
      expect(
        (await f.app.inject({ url: entry, method: 'POST', headers, payload: {} })).statusCode,
      ).toBe(404);
    }
    const report = (await f.app.inject({ url: '/api/studio/sites', headers })).json().items[0];
    expect(report.totals.length).toBeGreaterThan(0);
    expect(report).not.toHaveProperty('comments');
    expect((await f.app.inject({ url: '/api/studio/sites?overview=1', headers })).json()).toEqual({
      items: [
        {
          id: site.id,
          title: site.title,
          enabled: true,
          articles: 1,
          pages: [
            { id: article, title: site.pages[0].title, section: site.pages[0].section, end: null },
          ],
          nextExpiry: null,
          needsApproval: false,
        },
      ],
    });
    expect((await put(1, false)).statusCode).toBe(200);
    expect((await view()).statusCode).toBe(404);
  } finally {
    await f.close();
  }
});
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function simulatedSite() {
  vi.stubEnv('DOOKNOW_SITE_DOMAINS', 'docs.example.org,other.example.org');
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE index_meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE maintenance(id INTEGER PRIMARY KEY,active INTEGER);INSERT INTO maintenance VALUES(1,0);',
  );
  let binding = 'first';
  const app = Fastify();
  app.setErrorHandler((cause, _, reply) => {
    const code = (cause as { statusCode?: number }).statusCode || 400;
    reply.code(code).send({ error: 'request rejected' });
  });
  registerPersonalSites(app, db, () => binding, origin);
  cleanups.push(async () => {
    await app.close();
    db.close();
  });
  const config = { ...site };
  const get = (url: string, host = 'localhost') => app.inject({ url, headers: { host } });
  const post = async (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url, payload: { scope: (await owner()).scope, ...payload } });
  const save = async (value: PersonalSite = config, version = 0, scope?: string) =>
    app.inject({
      url: '/api/studio/sites',
      method: 'PUT',
      payload: { site: value, version, scope: scope ?? (await owner()).scope },
    });
  const owner = async () => (await get('/api/studio/sites')).json();
  const base = '/blog/sites/' + config.slug;
  return {
    app,
    db,
    get,
    post,
    save,
    config,
    owner,
    base,
    setBinding: (v: string) => {
      binding = v;
    },
    visitWithSource: (referer: string) => app.inject({ url: base, headers: { referer } }),
  };
}
it('requires the exact host and current grant, even after changing library and switching back', async () => {
  const env = await simulatedSite();
  expect((await env.save()).statusCode).toBe(200);
  const other = {
    ...site,
    id: randomUUID(),
    title: '另一个站点',
    domain: 'docs.example.org',
    slug: 'second',
  };
  expect((await env.save(other)).statusCode).toBe(200);
  expect((await env.get(env.base, 'docs.example.org')).statusCode).toBe(404);
  expect((await env.get('/blog/sites/second')).statusCode).toBe(404);
  expect((await env.get('/blog/sites/second', 'other.example.org')).statusCode).toBe(404);
  expect((await env.get('/blog/sites/second', 'docs.example.org')).body).toContain('另一个站点');
  expect((await env.get('/blog/sites/second/sitemap.xml', 'docs.example.org')).body).toContain(
    'https://docs.example.org/blog/sites/second',
  );
  expect((await env.get(env.base + '/sitemap.xml', 'docs.example.org')).statusCode).toBe(404);
  const before = await env.owner();
  env.setBinding('second');
  expect((await env.get(env.base)).statusCode).toBe(404);
  expect((await env.owner()).items).toHaveLength(0);
  env.setBinding('first');
  expect((await env.get(env.base)).statusCode).toBe(404);
  const next = await env.owner();
  expect(next.scope).not.toBe(before.scope);
  expect(next.items.every((r: { needsApproval: boolean }) => r.needsApproval)).toBe(true);
  const summary = (await env.get('/api/studio/sites?overview=1')).json();
  expect(summary.items).toHaveLength(2);
  for (const item of summary.items) {
    expect(item).toMatchObject({ enabled: false, articles: 0, needsApproval: true });
  }
  expect((await env.save(env.config, 1, before.scope)).statusCode).toBe(409);
  expect((await env.save(env.config, 1, next.scope)).statusCode).toBe(200);
  expect((await env.get(env.base)).statusCode).toBe(200);
  env.db.transaction(() => invalidateRemoteAuth(env.db)).immediate();
  expect((await env.get(env.base)).statusCode).toBe(404);
  const reset = await env.owner();
  expect(reset.items.find((r: { site: PersonalSite }) => r.site.id === site.id).site.enabled).toBe(
    false,
  );
  expect((await env.save(env.config, 2, reset.scope)).statusCode).toBe(200);
  env.db.prepare("INSERT INTO index_meta VALUES('root_identity','replacement')").run();
  expect((await env.get(env.base)).statusCode).toBe(404);
});
it('keeps confirmed withdrawal independent of local draft validity', async () => {
  const env = await simulatedSite();
  await env.save();
  const settings = await env.owner();
  expect((await env.get(env.base)).statusCode).toBe(200);
  const stop = (version: number) =>
    env.post('/api/studio/sites/stop', { id: site.id, version, scope: settings.scope });
  expect((await stop(1)).statusCode).toBe(200);
  expect((await stop(1)).statusCode).toBe(409);
  expect((await env.get(env.base)).statusCode).toBe(404);
  expect((await env.get(env.base + '/sitemap.xml')).statusCode).toBe(404);
  expect((await env.owner()).items[0].site).toMatchObject({
    enabled: false,
    pages: site.pages,
  });
  expect((await env.save({ ...env.config, enabled: false }, 2)).statusCode).toBe(200);
});
it('opens a legacy site without publishing old replies or enabling new subscriber writes', async () => {
  const env = await simulatedSite();
  await env.save();
  env.db
    .prepare('UPDATE personal_sites SET data=?')
    .run(JSON.stringify({ ...site, comments: true, subscription: true }));
  const state = (await env.owner()).items[0].site;
  expect(state).toEqual(site);
  expect((await env.get(env.base + '/' + article)).body).not.toMatch(/订阅|评论/);
  expect((await env.save(state, 1)).statusCode).toBe(200);
});
it('rejects invalid publication dates, serves only visible search results and isolates analytics errors', async () => {
  const env = await simulatedSite();
  await env.save();
  const bad = { ...site, pages: [{ ...site.pages[0], end: Number.MAX_SAFE_INTEGER }] };
  expect((await env.save(bad, 1)).statusCode).toBe(400);
  expect((await env.get(env.base + '?q=' + encodeURIComponent('不公开'))).body).not.toContain(
    '私人草稿',
  );
  for (let index = 0; index < 104; index++)
    await env.visitWithSource('https://r' + index + '.example.org/');
  const report = (await env.owner()).items[0];
  expect(report.totals[0].count).toBe(105);
  expect(report).not.toHaveProperty('views');
  expect(env.db.prepare('SELECT day,source FROM site_views').all()).toEqual([
    { day: '', source: '' },
  ]);
  env.db.exec(
    "CREATE TRIGGER stats_down BEFORE INSERT ON site_views BEGIN SELECT RAISE(ABORT,'disabled'); END;",
  );
  expect((await env.get(env.base + '/' + article)).statusCode).toBe(200);
});
