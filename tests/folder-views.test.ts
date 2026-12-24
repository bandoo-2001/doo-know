import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { writeFile, mkdir, symlink, link, rename } from 'node:fs/promises';
import { createFixture, loginFixtureOwner } from './support/fixture.js';

it('reads bounded YAML properties by note id without returning the body', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const url = '/api/note-properties';
    const save = await f.app.inject({
      method: 'POST',
      url: '/api/notes',
      headers,
      payload: {
        folderPath: '00-Inbox',
        fileName: 'a.md',
        content: '---\ntags: [a,b]\nscore: 5\n---\nsecret body',
      },
    });
    expect(save.statusCode, save.body).toBe(201);
    const payload = [save.json().id, 'missing'];
    expect((await f.app.inject({ method: 'POST', url, payload })).statusCode).toBe(401);
    const res = await f.app.inject({ method: 'POST', url, headers, payload });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain('secret body');
    expect(res.json()[0].properties.map((p: any) => p.value)).toEqual([['a', 'b'], 5]);
    expect(res.json()[1].error).toBeTruthy();
    const notePath = join(f.knowledgeRoot, '00-Inbox', 'a.md');
    const read = async () =>
      (await f.app.inject({ method: 'POST', url, headers, payload })).json()[0];
    const longTitle = '书'.repeat(1024);
    await writeFile(notePath, '---\ntitle: ' + longTitle + '\n---\n' + 'x'.repeat(70000));
    expect((await read()).properties[0].value).toBe(longTitle);
    await writeFile(notePath, '---\ntitle: ' + 'x'.repeat(70000) + '\n---\n');
    expect((await read()).error).toMatch(/64 KiB/);
    await writeFile(notePath, '# 无属性\n' + 'x'.repeat(70000));
    expect(await read()).toMatchObject({ present: false, properties: [] });
    expect(
      (await f.app.inject({ method: 'POST', url, headers, payload: Array(41).fill('a') }))
        .statusCode,
    ).toBe(400);
  } finally {
    await f.close();
  }
});
it('publishes only previewed directory scope, verifies links, revokes and refuses replacements', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const folder = '00-Inbox/demo',
      dir = join(f.knowledgeRoot, folder);
    await mkdir(join(dir, 'assets'), { recursive: true });
    await mkdir(join(dir, '_doo-data'));
    await mkdir(join(dir, '.git'));
    for (const file of [
      '.git/private.txt',
      '_doo-data/private.txt',
      '.env',
      'private.md',
      'key.pem',
      'assets/图.png',
      'main.js',
      'index.html',
    ])
      await writeFile(join(dir, file), file);
    const other = join(f.root, 'private.txt');
    await writeFile(other, 'private');
    await link(other, join(dir, 'hard.txt'));
    await symlink(other, join(dir, 'linked.txt'));
    await symlink(f.root, join(dir, 'external'));
    const path = '/api/resource-sites',
      base = '/api/public/resources/demo/';
    const post = (payload: object, url = path) =>
      f.app.inject({ method: 'POST', url, headers, payload });
    const get = (file: string) => f.app.inject({ url: base + file });
    const preview = () => post({ folder }, path + '/preview');
    expect((await f.app.inject({ url: path })).statusCode).toBe(401);
    for (const folder of [
      '',
      '../',
      '00-Inbox/.git',
      '_doo-data',
      '00-Inbox/_doo-assets',
      '99-System',
      '90-Archive',
    ])
      expect((await post({ folder }, path + '/preview')).statusCode).toBe(400);
    const check = await preview();
    expect(check.statusCode, check.body).toBe(200);
    expect(check.json().files.map((file: any) => file.path)).toEqual([
      'assets/图.png',
      'index.html',
      'main.js',
    ]);
    const action = { folder, slug: 'demo', revision: check.json().revision, listing: false };
    await writeFile(join(dir, 'new.txt'), 'new');
    expect((await post(action)).statusCode).toBe(409);
    action.revision = (await preview()).json().revision;
    const published = await post(action);
    expect(published.statusCode, published.body).toBe(200);
    expect((await post(action)).statusCode).toBe(409);
    const index = await get('');
    expect(index.statusCode, index.body).toBe(200);
    expect(index.body).toBe('index.html');
    expect(index.headers['content-security-policy']).toContain('sandbox');
    expect((await get('main.js')).headers['content-type']).toContain('octet-stream');
    expect((await get('assets/' + encodeURIComponent('图.png'))).statusCode).toBe(200);
    for (const name of [
      'hard.txt',
      'linked.txt',
      'external/private.txt',
      '.git/private.txt',
      '_doo-data/private.txt',
      'private.md',
      'key.pem',
      '%2egit/private.txt',
      '..%2fprivate.txt',
    ])
      expect((await get(name)).statusCode, name).toBe(404);
    await writeFile(join(dir, 'index.html'), 'updated');
    expect((await get('')).body).toBe('updated');
    const status = async () => (await f.app.inject({ url: path, headers })).json().items[0];
    expect(await status()).toMatchObject({ entry: 'home', expiresAt: null });
    await rename(dir, dir + '-old');
    await mkdir(dir);
    await writeFile(join(dir, 'index.html'), 'different folder');
    expect((await get('')).statusCode).toBe(404);
    expect((await status()).entry).toBe('unavailable');
    await f.app.inject({ method: 'DELETE', headers, url: path + '/' + published.json().id });
    expect((await f.app.inject({ url: path, headers })).json().items).toHaveLength(0);
    await rename(join(dir, 'index.html'), join(dir, 'doc.txt'));
    const pub = await post({
      ...action,
      listing: true,
      revision: (await preview()).json().revision,
    });
    expect((await get('')).body).toContain('doc.txt');
    expect((await status()).entry).toBe('listing');
    await f.app.inject({ method: 'DELETE', headers, url: path + '/' + pub.json().id });
    expect((await get('doc.txt')).statusCode).toBe(404);
    const direct = { ...action, revision: (await preview()).json().revision };
    expect((await post({ ...direct, days: 2 })).statusCode).toBe(400);
    const before = Date.now();
    const temporary = await post({ ...direct, days: 7 });
    expect(temporary.statusCode, temporary.body).toBe(200);
    const row = await status();
    expect(row.entry).toBe('files');
    expect(row.expiresAt).toBeGreaterThanOrEqual(before + 7 * 86400000);
    expect((await get('')).statusCode).toBe(404);
    expect((await get('doc.txt')).statusCode).toBe(200);
    const db = new Database(join(f.dataRoot, 'app.sqlite'), { fileMustExist: true });
    try {
      db.prepare('UPDATE resource_sites SET expiresAt=? WHERE id=?').run(Date.now() - 1, row.id);
    } finally {
      db.close();
    }
    expect((await status()).entry).toBe('expired');
    expect((await get('doc.txt')).statusCode).toBe(404);
    expect((await f.app.inject({ method: 'HEAD', url: base + 'doc.txt' })).statusCode).toBe(404);
  } finally {
    await f.close();
  }
});
