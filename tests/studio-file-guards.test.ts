import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { it, expect, afterEach } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import type { Studio, StudioSnapshot, AuditReport } from '../shared/studio';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
let fixture: Fixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});
async function setup() {
  const f = (fixture = await createFixture());
  const headers = await loginFixtureOwner(f);
  const get = (url: string) => f.app.inject({ url, headers });
  const post = (url: string, payload: object) =>
    f.app.inject({ method: 'POST', url, headers, payload });
  const read = async () => (await get('/api/studio')).json<StudioSnapshot>();
  const scope = (await read()).scope;
  const change = async (edit: (data: Studio) => void) => {
    const model = await read();
    edit(model.data);
    const result = await f.app.inject({
      method: 'PUT',
      headers,
      url: '/api/studio',
      payload: model,
    });
    expect(result.statusCode, result.body).toBe(200);
  };
  const current = (path: string) => join(f.knowledgeRoot, path);
  const add = async (path: string, content = 'one') => {
    await mkdir(current(path.split('/').slice(0, -1).join('/')), { recursive: true });
    await writeFile(current(path), content);
  };
  const inspect = async (path: string) => {
    const response = await get('/api/library-files/audit');
    expect(response.statusCode, response.body).toBe(200);
    const info = response.json<AuditReport>().files.find((file) => file.path === path)!;
    expect(info.hash).toBeTruthy();
    return {
      path,
      hash: info.hash,
      expectedSize: info.size,
      expectedDate: info.date,
      scope,
      requestId: randomUUID(),
    };
  };
  const editDatabase = (fn: (db: InstanceType<typeof Database>) => void) => {
    const db = new Database(join(f.dataRoot, 'app.sqlite'), { fileMustExist: true });
    try {
      fn(db);
    } finally {
      db.close();
    }
  };
  const publish = async (folder: string, slug: string, days: number | null = null) => {
    const preview = await post('/api/resource-sites/preview', { folder });
    expect(preview.statusCode, preview.body).toBe(200);
    const result = await post('/api/resource-sites', {
      folder,
      slug,
      listing: false,
      days,
      revision: preview.json().revision,
    });
    expect(result.statusCode, result.body).toBe(200);
    return result.json().id as string;
  };
  const cleanup = (input: object) => post('/api/library-files/cleanup', input);
  const move = (input: object, folder = '00-Inbox', name = 'moved.txt') =>
    post('/api/library-files/move', { ...input, folder, name, updateReferences: true });
  return {
    get,
    post,
    change,
    add,
    current,
    inspect,
    editDatabase,
    publish,
    move,
    cleanup,
    f,
    headers,
  };
}
it('protects nested published paths, enforces expiry, and never exposes a moved private file at a live destination', async () => {
  const x = await setup();
  const folder = '00-Inbox/share',
    sub = folder + '/sub',
    path = sub + '/part.txt',
    sibling = '00-Inbox/share-test/part.txt';
  await x.add(path);
  await x.add(sibling);
  const outer = await x.publish(folder, 'parent-site', 1);
  const inner = await x.publish(sub, 'nested-site');
  const selected = await x.inspect(path),
    next = await x.inspect(sibling);
  expect((await x.get('/api/public/resources/nested-site/part.txt')).statusCode).toBe(200);
  expect((await x.cleanup(selected)).json().code).toBe('LIBRARY_FILE_PUBLISHED');
  expect((await x.move(selected)).statusCode).toBe(409);
  expect((await x.post('/api/library-files/trash', { path })).statusCode).toBe(409);
  expect((await x.move(next, sub, 'private.txt')).json().code).toBe('LIBRARY_FILE_PUBLISHED');
  expect((await x.get('/api/public/resources/nested-site/private.txt')).statusCode).toBe(404);
  expect((await x.cleanup(next)).statusCode).toBe(200);
  x.editDatabase((db) => {
    db.prepare('UPDATE resource_sites SET expiresAt=? WHERE id=?').run(Date.now() - 1000, outer);
  });
  expect((await x.get('/api/public/resources/parent-site/sub/part.txt')).statusCode).toBe(404);
  expect((await x.cleanup(selected)).statusCode).toBe(409);
  expect(
    (
      await x.f.app.inject({
        method: 'DELETE',
        headers: x.headers,
        url: '/api/resource-sites/' + inner,
      })
    ).statusCode,
  ).toBe(200);
  expect((await x.cleanup(selected)).statusCode).toBe(200);
  await expect(stat(x.current(path))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('protects only active workspace references and refuses unknown workspace state before moving or archiving', async () => {
  const x = await setup();
  const path = '00-Inbox/linked.txt';
  await x.add(path);
  const selected = await x.inspect(path);
  const field = randomUUID(),
    ref = 'file-' + digest(path);
  await x.change((data) => {
    data.projects.push({
      id: randomUUID(),
      name: '来源',
      notes: [],
      tasks: [],
      files: [path],
      journal: [],
    });
    data.databases.push({
      id: randomUUID(),
      name: '轻应用',
      tables: [
        {
          id: randomUUID(),
          name: '附件',
          fields: [
            { id: field, name: '资源', kind: '附件', options: '', initial: '', required: false },
          ],
          rows: [{ id: randomUUID(), cells: { [field]: path } }],
          views: [],
        },
      ],
    });
    data.reading.push({ id: randomUUID(), name: '阅读', progress: 0, quotes: [], source: ref });
    data.edges.push({
      id: randomUUID(),
      from: 'file:' + ref,
      to: 'note:other',
      relation: '引用',
      at: new Date().toISOString(),
    });
  });
  expect((await x.cleanup(selected)).json().code).toBe('LIBRARY_FILE_LINKED');
  expect((await x.move(selected)).json().error).toContain('项目');
  await x.change((data) => {
    data.projects = [];
  });
  expect((await x.move(selected)).json().error).toContain('数据表');
  await x.change((data) => {
    const t = data.databases[0].tables[0];
    t.fields[0].initial = path;
    t.rows = [];
  });
  expect((await x.cleanup(selected)).json().error).toContain('数据表');
  await x.change((data) => {
    data.databases = [];
  });
  expect((await x.move(selected)).json().error).toContain('阅读');
  await x.change((data) => {
    data.reading = [];
  });
  expect((await x.move(selected)).json().error).toContain('关系地图');
  await x.change((data) => {
    data.edges = [];
  });
  const saved = await x.get('/api/studio');
  x.editDatabase((db) => {
    db.prepare('INSERT INTO personal_studio VALUES(?,1,?)').run(
      'other-scope',
      JSON.stringify({ path }),
    );
    db.prepare("UPDATE personal_studio SET payload='bad' WHERE scope=?").run(selected.scope);
  });
  expect((await x.cleanup(selected)).json().code).toBe('STUDIO_REFERENCES_UNKNOWN');
  expect(await readFile(x.current(path), 'utf8')).toBe('one');
  x.editDatabase((db) => {
    db.prepare('UPDATE personal_studio SET payload=? WHERE scope=?').run(
      JSON.stringify(saved.json().data),
      selected.scope,
    );
  });
  const result = await x.move(selected);
  expect(result.statusCode, result.body).toBe(200);
  expect(await readFile(x.current('00-Inbox/moved.txt'), 'utf8')).toBe('one');
  expect((await x.move(selected)).json()).toEqual(result.json());
});
it('checks the approved size, timestamp, hash and library scope before mutating and keeps cleanup replays idempotent', async () => {
  const x = await setup();
  const path = '00-Inbox/version.txt';
  await x.add(path);
  const original = await x.inspect(path);
  for (const bad of [
    { scope: 'a'.repeat(64) },
    { expectedSize: 0 },
    { expectedDate: '2000-01-01T00:00:00.000Z' },
    { hash: digest('two') },
  ]) {
    expect((await x.move({ ...original, ...bad })).statusCode).toBe(409);
    expect((await x.cleanup({ ...original, ...bad })).statusCode).toBe(409);
  }
  await x.add(path, 'two');
  expect((await x.move({ ...original, expectedDate: undefined })).statusCode).toBe(409);
  expect(await readFile(x.current(path), 'utf8')).toBe('two');
  const approved = await x.inspect(path);
  const first = await x.cleanup(approved);
  expect(first.statusCode, first.body).toBe(200);
  await x.add(path, 'two');
  const replay = await x.cleanup(approved);
  expect(replay.statusCode, replay.body).toBe(200);
  expect(replay.json()).toEqual(first.json());
  expect(await readFile(x.current(path), 'utf8')).toBe('two');
  expect((await x.cleanup({ ...approved, path: '00-Inbox/other.txt' })).statusCode).toBe(409);
});
