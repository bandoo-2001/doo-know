import { randomUUID } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import type { Studio, StudioSnapshot } from '../shared/studio';

type Context = {
  entry: Studio['reading'][number] | null;
  base: { scope: string; id: string | null; token: string };
  preserved?: boolean;
};
let fixture: Fixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});
async function reader() {
  const f = (fixture = await createFixture());
  const headers = await loginFixtureOwner(f);
  const source = 'file-' + randomUUID();
  const legacy = '/api/studio/reading?source=' + source;
  const url = legacy + '&context=1';
  const get = async () => (await f.app.inject({ headers, url })).json<Context>();
  const studio = async () =>
    (await f.app.inject({ headers, url: '/api/studio' })).json<StudioSnapshot>();
  const post = (base: Context['base'] | undefined, extra: Record<string, unknown> = {}) =>
    f.app.inject({
      headers,
      method: 'POST',
      url,
      payload: {
        title: '长文档',
        base,
        page: 188,
        pages: 601,
        progress: 31,
        sourceVersion: 'v1',
        ...extra,
      },
    });
  return { f, headers, source, legacy, url, get, post, studio };
}
it('keeps exact PDF locations across equal percentages, merging a stale annotation without rolling progress back', async () => {
  const { f, headers, legacy, get, post, studio } = await reader();
  const initial = await get();
  expect(initial.entry).toBeNull();
  const first = await post(initial.base);
  expect(first.statusCode, first.body).toBe(200);
  const older = first.json<Context>();
  expect(older.entry).toMatchObject({ progress: 31, page: 188, pages: 601 });
  const move = await post(older.base, { page: 189 });
  expect(move.statusCode, move.body).toBe(200);
  expect(move.json().base.token).not.toEqual(older.base.token);
  expect((await post(older.base)).statusCode).toBe(409);
  const quote = { text: '示例摘录', comment: '先核对', line: 188, start: 27, sourceVersion: 'v1' };
  const append = await post(older.base, { quote });
  expect(append.json()).toMatchObject({
    preserved: true,
    entry: { page: 189, progress: 31, quotes: [quote] },
  });
  const current = await studio();
  expect((await post(older.base, { quote })).statusCode).toBe(200);
  expect((await studio()).version).toBe(current.version);
  const stored = (await f.app.inject({ headers, url: legacy })).json();
  expect(stored.page).toBe(189);
  expect(stored.quotes).toEqual([quote]);
  expect(stored.base).toBeUndefined();
  expect((await post(initial.base, { progress: 2, page: 11 })).statusCode).toBe(409);
  expect((await get()).entry?.page).toBe(189);
});
it('validates page pairs, owner binding, deleted items and intentional reading-base refresh', async () => {
  const { f, headers, get, post, studio } = await reader();
  const { base } = await get();
  expect((await post(undefined)).statusCode).toBe(400);
  expect((await post(base, { page: 0 })).statusCode).toBe(400);
  expect((await post(base, { pages: 10 })).statusCode).toBe(400);
  expect((await post(base, { pages: undefined })).statusCode).toBe(400);
  expect((await post({ ...base, scope: '0'.repeat(64) })).statusCode).toBe(409);
  expect((await get()).entry).toBeNull();
  const created = (await post(base)).json<Context>();
  const snap = await studio();
  snap.data.reading = [];
  expect(
    (await f.app.inject({ headers, url: '/api/studio', method: 'PUT', payload: snap })).statusCode,
  ).toBe(200);
  const stale = await post(created.base, {
    quote: { text: '保留本地', comment: '旧页面', line: 188 },
  });
  expect(stale.statusCode).toBe(409);
  expect((await get()).entry).toBeNull();
  const current = await get();
  expect((await post(current.base, { sourceVersion: 'v2' })).statusCode).toBe(200);
  expect((await get()).entry?.id).not.toEqual(created.entry?.id);
});
it('continues to read the old shape and allows standalone clients to submit percentage-only progress', async () => {
  const { f, headers, legacy, get, studio } = await reader();
  const quote = { line: 5, text: '原文', comment: '原批注' };
  const payload = { title: '旧文档', progress: 14, quote };
  const accepted = await f.app.inject({ headers, url: legacy, method: 'POST', payload });
  expect(accepted.statusCode).toBe(200);
  const before = await studio();
  expect(accepted.json()).toMatchObject({ progress: 14, quotes: [quote] });
  expect((await f.app.inject({ headers, url: legacy, method: 'POST', payload })).statusCode).toBe(
    200,
  );
  expect((await studio()).version).toBe(before.version);
  expect((await get()).entry?.quotes).toEqual([quote]);
});
