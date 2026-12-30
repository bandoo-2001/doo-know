import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import Fastify from 'fastify';
import { expect, it } from 'vitest';
import { initializeStudio } from '../packages/core/knowledge/studio-schema';
import { registerStudio } from '../apps/server/knowledge/studio';
import { emptyStudio, type StudioSnapshot } from '../shared/studio';
import { createFixture, loginFixtureOwner } from './support/fixture';

it('archives only retired records once, preserving projects, quotes and subsequent edits', async () => {
  const db = new Database(':memory:');
  const start = () => {
    const app = Fastify();
    app.addHook('onRequest', async (req) => {
      Object.assign(req, { ownerId: 'test' });
    });
    registerStudio(app, db, () => 'library');
    return app;
  };
  let app = start();
  try {
    const read = async () => (await app.inject('/api/studio')).json<StudioSnapshot>();
    const { scope, data } = await read();
    expect(data).toEqual(emptyStudio());
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE name GLOB 'light_*' OR name='studio_batch_undo'",
        )
        .all(),
    ).toEqual([]);
    const id = randomUUID();
    data.projects.push({ id, name: '仍在进行', files: [], notes: [], tasks: [], journal: [] });
    data.projects.push({
      ...data.projects[0],
      id: randomUUID(),
      archivedAt: new Date().toISOString(),
    });
    data.reading.push({
      id: randomUUID(),
      name: '书',
      source: 'book',
      progress: 10,
      quotes: [{ line: 8, text: '摘录', comment: '保留', projectId: id }],
    });
    const layout = [{ name: '收集箱', wide: true, hidden: false }];
    data.edges.push({
      id: randomUUID(),
      from: 'note:a',
      to: 'note:b',
      relation: '参考',
      at: new Date().toISOString(),
    });
    const databases = [
      { id: randomUUID(), name: '旧资料', tables: [{ rows: [{ text: '仅保留在归档' }] }] },
    ];
    await app.close();
    const insert = db.prepare('INSERT INTO personal_studio VALUES (?,3,?)');
    insert.run(scope, JSON.stringify({ ...data, databases, layout }));
    insert.run('other', JSON.stringify({ ...emptyStudio(), databases: [] }));
    insert.run('layout-only', JSON.stringify({ ...emptyStudio(), layout }));
    insert.run('unreadable', 'invalid');
    app = start();
    const state = await read();
    expect(state).toEqual({ scope, data, version: 4 });
    const catalog = (await app.inject('/api/studio/catalog')).json();
    expect(catalog.items).toEqual([
      expect.objectContaining({ id: 'project:' + id, title: '仍在进行' }),
    ]);
    expect(JSON.stringify(catalog)).not.toContain('摘录');
    const write = await app.inject({
      url: '/api/studio',
      method: 'PUT',
      payload: {
        scope,
        version: 4,
        changes: [{ collection: 'projects', put: [{ ...data.projects[0], name: '新版项目' }] }],
      },
    });
    expect(write.statusCode, write.body).toBe(200);
    const save = await app.inject({
      url: '/api/studio/reading?source=book',
      method: 'POST',
      payload: { title: '书', progress: 30 },
    });
    expect(save.statusCode, save.body).toBe(200);
    await app.close();
    app = start();
    data.projects[0].name = '新版项目';
    data.reading[0].progress = 30;
    expect(await read()).toEqual({ scope, version: 6, data });
    expect(db.prepare('SELECT * FROM personal_studio_archive ORDER BY scope DESC').all()).toEqual([
      { scope: 'layout-only', version: 3, payload: JSON.stringify({ databases: null, layout }) },
      { scope, version: 3, payload: JSON.stringify({ databases, layout }) },
    ]);
    expect(
      db.prepare("SELECT payload FROM personal_studio WHERE scope='unreadable'").pluck().get(),
    ).toBe('invalid');
  } finally {
    await app.close();
    db.close();
  }
});

it('leaves the original snapshot intact if the upgrade cannot finish', () => {
  const db = new Database(':memory:');
  try {
    initializeStudio(db);
    const payload = JSON.stringify({ ...emptyStudio(), databases: [{ id: randomUUID() }] });
    db.prepare("INSERT INTO personal_studio VALUES ('scope', 9, ?)").run(payload);
    db.exec(`CREATE TRIGGER fail_write BEFORE UPDATE ON personal_studio
      BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`);
    expect(() => initializeStudio(db)).toThrow('simulated write failure');
    expect(db.prepare('SELECT version, payload FROM personal_studio').get()).toEqual({
      version: 9,
      payload,
    });
    db.exec('DROP TRIGGER fail_write');
    initializeStudio(db);
    expect(db.prepare('SELECT version FROM personal_studio_archive').pluck().all()).toEqual([9]);
  } finally {
    db.close();
  }
});

it('no longer exposes removed routes or accepts retired fields and changes', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const read = async () =>
      (await f.app.inject({ url: '/api/studio', headers })).json<StudioSnapshot>();
    const state = await read();
    const id = randomUUID();
    for (const [method, url] of [
      ['GET', '/api/studio/apps'],
      ['PUT', '/api/studio/apps'],
      ['POST', '/api/studio/apps/step'],
      ['POST', '/api/studio/tools'],
      ['GET', '/api/studio/tools/' + id],
      ['POST', '/api/studio/tables/' + id + '/batch'],
      ['POST', '/api/studio/query'],
      ['GET', '/api/studio/dependencies'],
      ['POST', '/api/ai/light-app'],
      ['GET', '/blog/forms/' + id],
      ['POST', '/blog/forms/' + id],
      ['POST', '/api/public/hooks/' + id],
    ] as const) {
      const response = await f.app.inject({
        url,
        method,
        headers: url.startsWith('/blog/') || url.startsWith('/api/public/') ? {} : headers,
        ...(method === 'GET' ? {} : { payload: {} }),
      });
      expect(response.statusCode, method + ' ' + url).toBe(404);
    }
    const put = (payload: object) =>
      f.app.inject({ url: '/api/studio', method: 'PUT', headers, payload });
    expect((await put({ ...state, data: { ...state.data, databases: [] } })).statusCode).toBe(400);
    for (const collection of ['databases', 'tables', 'rows', 'layout']) {
      const result = await put({
        scope: state.scope,
        version: 0,
        changes: [{ collection, put: [] }],
      });
      expect(result.statusCode).toBe(400);
    }
    expect((await put({ ...state, scope: 'other' })).statusCode).toBe(409);
    expect(await read()).toEqual(state);
    expect((await put(state)).statusCode).toBe(200);
    expect((await put(state)).statusCode).toBe(409);
  } finally {
    await f.close();
  }
});
