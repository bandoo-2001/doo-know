import { it, expect, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { Mail } from '../apps/server/blog/site-mail';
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
  comments: true,
  subscription: false,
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
it('protects management and prevents drafts and unapproved comments from leaking', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    for (const url of [
      '/api/studio',
      '/api/studio/shares',
      '/api/studio/sites',
      '/api/studio/sites?overview=1',
      '/api/studio/apps?overview=1',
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
    const comment = (source: string) =>
      f.app.inject({
        method: 'POST',
        url: url + '/comment',
        headers: { origin: source, 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'name=Reader&body=moderationCheck',
      });
    expect((await comment('https://foreign.example')).statusCode).toBe(403);
    expect((await comment(origin)).statusCode).toBe(200);
    expect((await view()).body).not.toContain('moderationCheck');
    const report = (await f.app.inject({ url: '/api/studio/sites', headers })).json().items[0];
    expect(report.views.length).toBeGreaterThan(0);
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
    const approval = await f.app.inject({
      method: 'POST',
      url: '/api/studio/sites/moderate',
      headers,
      payload: {
        site: site.id,
        id: report.comments[0].id,
        expected: report.comments[0].revision,
        scope,
        action: 'approve',
        reply: 'ok',
      },
    });
    expect(approval.statusCode).toBe(200);
    expect((await view()).body).toContain('moderationCheck');
    expect((await put(1, false)).statusCode).toBe(200);
    expect((await view()).statusCode).toBe(404);
  } finally {
    await f.close();
  }
});
it('confirms and deduplicates notifications with an in-memory mail transport', async () => {
  const db = new Database(':memory:'),
    app = Fastify(),
    messages: string[] = [];
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (_, body, done) => done(null, body),
  );
  registerPersonalSites(
    app,
    db,
    () => 'test',
    origin,
    async (_, __, body) => {
      messages.push(body);
    },
  );
  try {
    const scope = (await app.inject({ url: '/api/studio/sites' })).json().scope;
    await app.inject({
      url: '/api/studio/sites',
      method: 'PUT',
      payload: { site: { ...site, subscription: true }, version: 0, scope },
    });
    const sub = await app.inject({
      url: '/blog/sites/docs/subscribe',
      method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'email=reader%40example.org',
    });
    expect(sub.statusCode).toBe(200);
    expect(messages.length).toBe(1);
    const notify = () =>
      app.inject({
        url: '/api/studio/sites/notify',
        method: 'POST',
        payload: { id: site.id, article, version: 1, requestId: randomUUID(), scope },
      });
    expect((await notify()).json().sent).toBe(0);
    const confirmUrl = new URL(messages[0]).pathname;
    expect((await app.inject({ url: confirmUrl })).statusCode).toBe(200);
    expect((await notify()).json().sent).toBe(0);
    expect(
      (await app.inject({ method: 'POST', headers: { origin }, url: confirmUrl })).statusCode,
    ).toBe(200);
    expect((await notify()).json().sent).toBe(1);
    expect((await notify()).json().sent).toBe(0);
    const leaveUrl = new URL(messages[1].split('退订 ')[1]).pathname;
    expect((await app.inject({ url: leaveUrl })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/studio/sites' })).json().items[0].subscribers).toBe(1);
    expect(
      (await app.inject({ method: 'POST', headers: { origin }, url: leaveUrl })).statusCode,
    ).toBe(200);
    expect((await app.inject({ url: '/api/studio/sites' })).json().items[0].subscribers).toBe(0);
  } finally {
    await app.close();
    db.close();
  }
});
it('append-only forms isolate fields, suppress replays and revoke writes on schema drift', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const get = async () => (await f.app.inject({ url: '/api/studio', headers })).json();
    const save = (payload: Record<string, unknown>) =>
      f.app.inject({ method: 'PUT', url: '/api/studio', headers, payload });
    const data = await get(),
      id = randomUUID(),
      table = randomUUID(),
      field = randomUUID(),
      secret = randomUUID();
    const column = {
      name: '名字',
      id: field,
      kind: '文本',
      options: '',
      initial: '',
      required: true,
    };
    data.data.databases.push({
      id: randomUUID(),
      name: '报名',
      tables: [
        {
          name: '登记',
          id: table,
          fields: [
            column,
            { ...column, id: secret, name: '隐藏字段', required: false, initial: 'private value' },
          ],
          rows: [],
          views: [],
        },
      ],
    });
    expect((await save(data)).statusCode).toBe(200);
    const spec = {
      title: '登记',
      table,
      fields: [field],
      published: true,
      hook: true,
      html: '<script>alert(1)</script>',
      rule: { field, contains: '报名', steps: ['通知', '任务'] },
    };
    const config = await f.app.inject({
      method: 'PUT',
      url: '/api/studio/apps',
      headers,
      payload: { id, spec, version: 0 },
    });
    expect(config.statusCode).toBe(200);
    const overview = async () =>
      (await f.app.inject({ url: '/api/studio/apps?overview=1', headers })).json();
    expect(await overview()).toEqual({
      items: [{ id, title: spec.title, published: true, changed: false }],
    });
    const url = '/blog/forms/' + id;
    const form = await f.app.inject({ url });
    expect(form.statusCode).toBe(200);
    expect(form.body).not.toContain('private value');
    expect(form.body).not.toContain('隐藏字段');
    expect(form.body).not.toContain('<script>');
    const requestId = randomUUID();
    const submit = (extra: Record<string, string> = {}) =>
      f.app.inject({
        method: 'POST',
        url,
        headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({
          requestId,
          version: '1',
          [field]: '报名',
          ...extra,
        }).toString(),
      });
    expect((await submit({ [secret]: 'forbidden' })).statusCode).toBe(400);
    expect((await submit()).statusCode).toBe(200);
    expect((await submit()).statusCode).toBe(200);
    expect((await get()).data.databases[0].tables[0].rows).toHaveLength(1);
    const event = (await f.app.inject({ headers, url: '/api/studio/apps' })).json().events[0];
    expect(event.steps).toEqual(['通知', '任务']);
    const step = (step: string) =>
      f.app.inject({
        url: '/api/studio/apps/step',
        method: 'POST',
        headers,
        payload: { id: event.id, step },
      });
    expect((await step('任务')).statusCode).toBe(409);
    expect((await step('通知')).statusCode).toBe(200);
    expect((await step('通知')).statusCode).toBe(409);
    const hook = (key: string) =>
      f.app.inject({
        url: '/api/public/hooks/' + id,
        method: 'POST',
        headers: { authorization: 'Bearer ' + key },
        payload: { version: 1, requestId: randomUUID(), values: { [field]: '回调' } },
      });
    expect((await hook('bad')).statusCode).toBe(404);
    expect((await hook(config.json().secret)).statusCode).toBe(200);
    const next = await get();
    next.data.databases[0].tables[0].fields[0].name = '新字段';
    await save(next);
    expect(await overview()).toEqual({
      items: [{ id, title: spec.title, published: false, changed: true }],
    });
    expect((await submit()).statusCode).toBe(404);
    expect(
      (await f.app.inject({ method: 'DELETE', url: '/api/studio/apps/' + id, headers })).statusCode,
    ).toBe(200);
    expect((await f.app.inject({ url })).statusCode).toBe(404);
    expect((await get()).data.databases[0].tables[0].rows).toHaveLength(2);
  } finally {
    await f.close();
  }
});

// These routes run against an in-memory DB. No SMTP connection is created.
type SentMail = { to: string; subject: string; text: string; messageId: string };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function simulatedSite() {
  vi.stubEnv('DOOKNOW_SITE_SMTP', '');
  vi.stubEnv('DOOKNOW_SITE_SENDER', '');
  vi.stubEnv('DOOKNOW_SITE_DOMAINS', 'docs.example.org,other.example.org');
  const db = new Database(':memory:');
  db.exec(
    'CREATE TABLE index_meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE maintenance(id INTEGER PRIMARY KEY,active INTEGER);INSERT INTO maintenance VALUES(1,0);',
  );
  let binding = 'first';
  const messages: SentMail[] = [];
  let transport: ((m: SentMail) => Promise<void>) | undefined;
  const fake: Mail = async (to, subject, text, messageId) => {
    const msg = { to, subject, text, messageId };
    messages.push(msg);
    await transport?.(msg);
  };
  function instance(enabled = true) {
    const app = Fastify();
    app.addContentTypeParser(
      'application/x-www-form-urlencoded',
      { parseAs: 'string' },
      (_, body, done) => done(null, body),
    );
    app.setErrorHandler((cause, _, reply) => {
      const code = (cause as { statusCode?: number }).statusCode || 400;
      reply.code(code).send({ error: 'request rejected' });
    });
    registerPersonalSites(app, db, () => binding, origin, enabled ? fake : undefined);
    return app;
  }
  let app = instance();
  cleanups.push(async () => {
    await app.close();
    db.close();
  });
  const config = { ...site, subscription: true };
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
  const subscribe = (email: string) =>
    app.inject({
      url: base + '/subscribe',
      method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ email }).toString(),
    });
  const approve = (url: string) => app.inject({ url, method: 'POST', headers: { origin } });
  const register = async (email: string) => {
    expect((await subscribe(email)).statusCode).toBe(200);
    const path = new URL(messages.at(-1)!.text).pathname;
    expect((await approve(path)).statusCode).toBe(200);
    return path;
  };
  const notify = (version = 1, requestId: string = randomUUID()) =>
    post('/api/studio/sites/notify', { id: site.id, article, version, requestId });
  const mailOnly = () => messages.filter((m) => m.text.includes('退订 '));
  return {
    db,
    base,
    config,
    get,
    post,
    save,
    owner,
    subscribe,
    approve,
    register,
    notify,
    mailOnly,
    messages,
    setBinding: (v: string) => {
      binding = v;
    },
    sendVia: (fn?: typeof transport) => {
      transport = fn;
    },
    disableSMTP: async () => {
      await app.close();
      app = instance(false);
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
  expect((await env.notify(2)).statusCode).toBe(404);
  const reset = await env.owner();
  expect(reset.items.find((r: { site: PersonalSite }) => r.site.id === site.id).site.enabled).toBe(
    false,
  );
  expect((await env.save(env.config, 2, reset.scope)).statusCode).toBe(200);
  env.db.prepare("INSERT INTO index_meta VALUES('root_identity','replacement')").run();
  expect((await env.get(env.base)).statusCode).toBe(404);
});
it('keeps confirmed withdrawal independent of SMTP and local draft validity', async () => {
  const env = await simulatedSite();
  await env.save();
  await env.disableSMTP();
  const settings = await env.owner();
  expect(settings.mail).toBe(false);
  expect((await env.get(env.base)).statusCode).toBe(200);
  const stop = (version: number) =>
    env.post('/api/studio/sites/stop', { id: site.id, version, scope: settings.scope });
  expect((await stop(1)).statusCode).toBe(200);
  expect((await stop(1)).statusCode).toBe(409);
  expect((await env.get(env.base)).statusCode).toBe(404);
  expect((await env.get(env.base + '/sitemap.xml')).statusCode).toBe(404);
  expect((await env.owner()).items[0].site).toMatchObject({
    enabled: false,
    subscription: false,
    pages: site.pages,
  });
  expect((await env.save(env.config, 2)).statusCode).toBe(400);
  expect((await env.save({ ...env.config, enabled: false }, 2)).statusCode).toBe(200);
});
it('never changes subscription state on link preview, allows duplicate delivery checks and permits leaving after a URL change', async () => {
  const env = await simulatedSite();
  await env.save();
  const email = 'reader@example.org';
  env.sendVia(async () => {
    throw Object.assign(Error('synthetic rejection'), { responseCode: 550 });
  });
  expect((await env.subscribe(email)).statusCode).toBe(502);
  env.sendVia();
  expect((await env.subscribe(email)).statusCode).toBe(200);
  const path = new URL(env.messages.at(-1)!.text).pathname;
  expect((await env.get(path)).statusCode).toBe(200);
  expect((await env.get(path, 'docs.example.org')).statusCode).toBe(404);
  expect((await env.owner()).items[0].subscribers).toBe(0);
  expect((await env.approve(path)).statusCode).toBe(200);
  expect((await env.approve(path)).statusCode).toBe(404);
  const request = randomUUID();
  const result = (await env.notify(1, request)).json();
  expect(result.sent).toBe(1);
  expect((await env.notify(1, request)).json()).toEqual(result);
  expect((await env.notify()).json().sent).toBe(0);
  expect(env.mailOnly()).toHaveLength(1);
  const leave = new URL(env.mailOnly()[0].text.split('退订 ')[1]).pathname;
  expect((await env.get(leave)).statusCode).toBe(200);
  expect((await env.owner()).items[0].subscribers).toBe(1);
  expect((await env.save({ ...env.config, slug: 'renamed', enabled: false }, 1)).statusCode).toBe(
    200,
  );
  expect((await env.get(env.base)).statusCode).toBe(404);
  expect((await env.approve(leave)).statusCode).toBe(200);
  expect((await env.approve(leave)).statusCode).toBe(404);
  expect((await env.save(env.config, 2)).statusCode).toBe(200);
  expect((await env.owner()).items[0].subscribers).toBe(0);
});
it('distinguishes a content update from unrelated site edits and rejects stale send approvals', async () => {
  const env = await simulatedSite();
  await env.save();
  await env.register('reader@example.org');
  expect((await env.notify()).json().sent).toBe(1);
  await env.save({ ...env.config, theme: '靛蓝' }, 1);
  expect((await env.notify(1)).statusCode).toBe(409);
  expect((await env.notify(2)).json().sent).toBe(0);
  const latest = { ...env.config, pages: [{ ...site.pages[0], markdown: '第二版' }] };
  await env.save(latest, 2);
  expect((await env.notify(3)).json().sent).toBe(1);
  expect((await env.notify(3)).json().sent).toBe(0);
  expect(env.mailOnly()).toHaveLength(2);
});
it('never blindly retries an accepted message whose acknowledgement went missing', async () => {
  const env = await simulatedSite();
  await env.save();
  await env.register('reader@example.org');
  env.sendVia(async () => {
    throw Error('acknowledgement lost');
  });
  expect((await env.notify()).json()).toMatchObject({ sent: 0, unknown: 1, failed: 0 });
  env.sendVia();
  expect((await env.notify()).json().sent).toBe(0);
  expect(env.mailOnly()).toHaveLength(1);
  const row = (await env.owner()).items[0].uncertain[0];
  expect(env.mailOnly()[0].messageId).toContain(row.reference);
  const action = { id: site.id, reference: row.reference, action: 'accepted' };
  expect((await env.post('/api/studio/sites/delivery', action)).statusCode).toBe(200);
  expect(
    (await env.post('/api/studio/sites/delivery', { ...action, action: 'retry' })).statusCode,
  ).toBe(409);
  expect((await env.notify()).json().sent).toBe(0);
  expect(env.mailOnly()).toHaveLength(1);
});
it('withholds stale sending claims for owner reconciliation, and only retries confirmed failures', async () => {
  const env = await simulatedSite();
  await env.save();
  await env.register('reader@example.org');
  env.sendVia(async () => {
    throw Object.assign(Error('SMTP connection rejected'), { code: 'EAUTH' });
  });
  expect((await env.notify()).json().failed).toBe(1);
  env.sendVia();
  expect((await env.notify()).json().sent).toBe(1);
  env.db.prepare("UPDATE site_delivery SET state='sending',updated=1").run();
  const report = await env.owner();
  expect(report.items[0].uncertain).toHaveLength(1);
  expect((await env.notify()).json().sent).toBe(0);
  expect(env.mailOnly()).toHaveLength(2);
});
it('rechecks consent between recipients, including when there is a concurrent batch', async () => {
  const env = await simulatedSite();
  await env.save();
  await env.register('first@example.org');
  await env.register('second@example.org');
  expect((await env.notify()).json().sent).toBe(2);
  const notice = env.mailOnly();
  await env.save({ ...env.config, pages: [{ ...site.pages[0], markdown: '新闻' }] }, 1);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  env.sendVia(async () => gate);
  const first = env.notify(2).then((r) => r.json());
  try {
    await vi.waitFor(() => expect(env.mailOnly()).toHaveLength(3));
    expect((await env.notify(2)).statusCode).toBe(409);
    const next = notice.find((m) => m.to !== env.mailOnly().at(-1)?.to)!;
    const leave = new URL(next.text.split('退订 ')[1]).pathname;
    expect((await env.approve(leave)).statusCode).toBe(200);
  } finally {
    release();
  }
  expect((await first).sent).toBe(1);
  expect(env.mailOnly()).toHaveLength(3);
});
it.each(['停站', '撤稿', '换库', '权限重置'] as const)(
  'stops the next send after %s in a live batch',
  async (kind) => {
    const env = await simulatedSite();
    await env.save();
    await env.register('a@example.org');
    await env.register('b@example.org');
    env.sendVia(async () => {
      if (kind === '停站')
        await env.post('/api/studio/sites/stop', {
          id: site.id,
          scope: (await env.owner()).scope,
          version: 1,
        });
      else if (kind === '撤稿')
        await env.save({ ...env.config, pages: [{ ...site.pages[0], start: null }] }, 1);
      else if (kind === '换库') env.setBinding('another');
      else env.db.transaction(() => invalidateRemoteAuth(env.db)).immediate();
    });
    const report = (await env.notify()).json();
    expect(report).toMatchObject({ sent: 1, stopped: true });
    expect(env.mailOnly()).toHaveLength(1);
  },
);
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
  expect(report.views.length).toBeLessThanOrEqual(101);
  env.db.exec(
    "CREATE TRIGGER stats_down BEFORE INSERT ON site_views BEGIN SELECT RAISE(ABORT,'disabled'); END;",
  );
  expect((await env.get(env.base + '/' + article)).statusCode).toBe(200);
});
it('keeps moderation conditional and pages beyond the first 50 unapproved comments', async () => {
  const env = await simulatedSite();
  await env.save();
  const audience = env.db.prepare('SELECT audience FROM site_grants').pluck().get();
  const insert = env.db.prepare(
    'INSERT INTO site_messages(site,id,article,name,body) VALUES(?,?,?,?,?)',
  );
  for (let i = 0; i < 51; i++) insert.run(audience, randomUUID(), article, '示例', '留言' + i);
  const first = (await env.owner()).items[0];
  expect(first.comments).toHaveLength(50);
  const older = (
    await env.get('/api/studio/sites/' + site.id + '/comments?before=' + first.nextComment)
  ).json();
  expect(older.comments).toHaveLength(1);
  expect(older.nextComment).toBeNull();
  const c = older.comments[0];
  const input = { id: c.id, site: site.id, action: 'approve', reply: '已阅', expected: c.revision };
  const response = await env.post('/api/studio/sites/moderate', input);
  expect(response.statusCode).toBe(200);
  expect(response.json().revision).not.toBe(c.revision);
  expect(
    (await env.post('/api/studio/sites/moderate', { ...input, action: 'hide' })).statusCode,
  ).toBe(409);
  expect((await env.get(env.base + '/' + article)).body).toContain('已阅');
});
it('prevents stale owners from saving or mailing across bindings and lets an owner stop one subscription', async () => {
  const env = await simulatedSite();
  await env.save();
  await env.register('one@example.org');
  await env.register('two@example.org');
  const { scope } = await env.owner();
  env.setBinding('second');
  expect((await env.save(env.config, 0, scope)).statusCode).toBe(409);
  expect((await env.save()).statusCode).toBe(200);
  expect(
    (
      await env.post('/api/studio/sites/notify', {
        scope,
        id: site.id,
        article,
        version: 1,
        requestId: randomUUID(),
      })
    ).statusCode,
  ).toBe(409);
  await env.register('one@example.org');
  await env.register('two@example.org');
  const revoke = (prior?: string) =>
    env.post('/api/studio/sites/revoke-reader', {
      ...(prior ? { scope: prior } : {}),
      id: site.id,
      version: 1,
      email: 'one@example.org',
    });
  expect((await revoke(scope)).statusCode).toBe(409);
  expect((await revoke()).statusCode).toBe(200);
  expect((await env.owner()).items[0].subscribers).toBe(1);
  expect((await env.notify()).json().sent).toBe(1);
  expect(env.mailOnly()[0].to).toBe('two@example.org');
});
