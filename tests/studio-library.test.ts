import { it, expect, vi } from 'vitest';
import { createFixture, loginFixtureOwner } from './support/fixture';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { AuditReport } from '../shared/studio';
it('groups identical files, distinguishes backlinks and refuses cleanup of referenced or replaced content', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const root = join(f.knowledgeRoot, '00-Inbox');
    for (const n of ['one', 'two']) await writeFile(join(root, n + '.txt'), 'shared payload');
    const created = await f.app.inject({
      method: 'POST',
      url: '/api/notes',
      headers,
      payload: {
        folderPath: '00-Inbox',
        fileName: 'check.md',
        content: '[第一份](one.txt)\n[缺失](missing.txt)',
        requestId: randomUUID(),
      },
    });
    expect(created.statusCode).toBe(201);
    const res = await f.app.inject({ url: '/api/library-files/audit', headers });
    expect(res.statusCode).toBe(200);
    const report = res.json<AuditReport>();
    const hash = createHash('sha256').update('shared payload').digest('hex');
    expect(report.files.filter((file) => file.hash === hash)).toHaveLength(2);
    expect(report.files.find((file) => file.path === '00-Inbox/one.txt')?.refs).toEqual([
      '00-Inbox/check.md',
    ]);
    expect(report.issues.some((i) => i.reason.includes('missing.txt'))).toBe(true);
    const cleanup = (name: string) =>
      f.app.inject({
        method: 'POST',
        url: '/api/library-files/cleanup',
        headers,
        payload: { path: '00-Inbox/' + name + '.txt', hash },
      });
    expect((await cleanup('one')).statusCode).toBe(409);
    await writeFile(join(root, 'two.txt'), 'updated');
    expect((await cleanup('two')).statusCode).toBe(409);
    expect(await readFile(join(root, 'two.txt'), 'utf8')).toBe('updated');
    await writeFile(join(root, 'two.txt'), 'shared payload');
    expect((await cleanup('two')).statusCode).toBe(200);
    await expect(readFile(join(root, 'two.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(root, 'one.txt'), 'utf8')).toBe('shared payload');
  } finally {
    await f.close();
  }
});
it('keeps the captured source, deduplicates annotations and rejects writes with stale workspace version', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const url = '/api/studio/reading?source=' + randomUUID();
    const original = (await f.app.inject({ url: '/api/studio', headers })).json();
    const payload = {
      title: '阅读样本',
      progress: 25,
      quote: { text: '摘录', comment: '说明', line: 7 },
    };
    for (let i = 0; i < 2; i++)
      expect((await f.app.inject({ url, method: 'POST', headers, payload })).statusCode).toBe(200);
    const stored = (await f.app.inject({ url, headers })).json();
    expect(stored.quotes).toEqual([payload.quote]);
    expect(stored.progress).toBe(25);
    expect(
      (await f.app.inject({ url: '/api/studio', method: 'PUT', headers, payload: original }))
        .statusCode,
    ).toBe(409);
  } finally {
    await f.close();
  }
});
it('requires explicit confirmation of the configured recording destination before upload', async () => {
  const f = await createFixture();
  try {
    const auth = await loginFixtureOwner(f),
      url = '/api/studio/transcription';
    vi.stubEnv('DOOKNOW_TRANSCRIPTION_URL', 'https://transcriber.example.org/audio');
    const fake = vi.fn(async () => new Response(JSON.stringify({ text: '会议决定' })));
    vi.stubGlobal('fetch', fake);
    const post = (origin: string) =>
      f.app.inject({
        url,
        method: 'POST',
        headers: {
          ...auth,
          'content-type': 'multipart/form-data; boundary=audioTest',
          'x-confirm-transcription': origin,
        },
        payload:
          '--audioTest\r\nContent-Disposition: form-data; name="file"; filename="sample.mp3"\r\nContent-Type: audio/mpeg\r\n\r\nfixture\r\n--audioTest--\r\n',
      });
    expect((await post('https://other.example.org')).statusCode).toBe(409);
    expect(fake).not.toHaveBeenCalled();
    const response = await post('https://transcriber.example.org');
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().text).toBe('会议决定');
    expect(fake).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await f.close();
  }
});
