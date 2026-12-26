import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import type { OrganizationOperation } from '../shared/organization-contracts';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';

let fixture: Fixture | undefined;
afterEach(async () => {
  await fixture?.close();
  fixture = undefined;
});
const from = '00-Inbox/A.md',
  to = 'Archive/A.md',
  related = 'Ref/B.md';
const original = '# Related\n\n[A](../00-Inbox/A.md)\n';
const updated = original.replace('00-Inbox', 'Archive');
type Intent = { requestId: string; undoOf?: string };
async function setup() {
  const f = (fixture = await createFixture());
  const headers = await loginFixtureOwner(f);
  const post = (url: string, payload: Record<string, unknown>) =>
    f.app.inject({ url, method: 'POST', headers, payload });
  const ai = (action: string, payload: Record<string, unknown>) =>
    post('/api/ai/move-' + action, payload);
  const path = (file: string) => join(f.knowledgeRoot, file);
  for (const name of ['Archive', 'Ref']) {
    const result = await post('/api/folders', { parent: '', name });
    expect(result.statusCode).toBe(201);
  }
  async function note(file: string, content: string) {
    const [folderPath, fileName] = file.split('/');
    const result = await post('/api/notes', { folderPath, fileName, content });
    expect(result.statusCode, result.body.slice(0, 180)).toBe(201);
    return result.json().id as string;
  }
  const id = await note(from, '# Original\n\nBody\n');
  const ref = await note(related, original);
  const publish = async (target: string) => {
    const result = await post('/api/notes/' + target + '/share', {});
    expect(result.statusCode).toBeLessThan(300);
  };
  const unpublish = (target: string) =>
    f.app.inject({ method: 'DELETE', url: '/api/notes/' + target + '/share', headers });
  const hash = createHash('sha256')
    .update(readFileSync(path(from)))
    .digest('hex');
  const preview = await ai('preview', { items: [{ id, path: from, folder: 'Archive', hash }] });
  expect(preview.statusCode, preview.body).toBe(200);
  const selection = preview.json().selection;
  expect(selection).toBeTruthy();
  const review = () => ai('review', { selection, ids: [id] });
  async function checked() {
    const response = await review();
    expect(response.statusCode, response.body.slice(0, 240)).toBe(200);
    const result = response.json();
    expect(result.changes).toHaveLength(2);
    expect(result.changes).toContainEqual({ id, from, to, delta: '' });
    expect(result.changes).toContainEqual({
      id: ref,
      from: related,
      to: related,
      delta: expect.stringContaining('+ [A](../Archive/A.md)'),
    });
    return { requestId: result.requestId } as Intent;
  }
  const status = (input: Intent) => ai('status', input);
  const submit = (input: Intent) => ai('apply', input);
  async function finish(input: Intent, expected = 'succeeded') {
    const reply = await submit(input);
    expect(reply.statusCode, reply.body).toBe(200);
    const operationId = reply.json().operation.operationId;
    return waitOperation(operationId, expected);
  }
  async function waitOperation(operationId: string, expected: string) {
    let receipt!: OrganizationOperation;
    await vi.waitFor(
      async () => {
        const result = await f.app.inject({
          url: '/api/organization/operations/' + operationId,
          headers,
        });
        expect(result.statusCode).toBe(200);
        receipt = result.json();
        if (['failed', 'succeeded', 'cancelled'].includes(receipt.status)) return;
        throw Error(receipt.status);
      },
      { timeout: 5000, interval: 35 },
    );
    expect(receipt.status, JSON.stringify(receipt.error)).toBe(expected);
    return receipt;
  }
  function checkUnchanged() {
    expect(existsSync(path(from))).toBe(true);
    expect(existsSync(path(to))).toBe(false);
    expect(readFileSync(path(related), 'utf8')).toBe(original);
  }
  return {
    f,
    headers,
    ai,
    post,
    note,
    id,
    ref,
    path,
    publish,
    unpublish,
    selection,
    review,
    checked,
    status,
    submit,
    finish,
    waitOperation,
    checkUnchanged,
  };
}

it('previews the actual link rewrite, validates selection and recovers both receipts without a second write', async () => {
  const x = await setup();
  const { selection } = x;
  expect((await x.ai('review', { selection, ids: [x.ref] })).statusCode).toBe(409);
  expect((await x.ai('review', { selection, ids: [x.id, x.id] })).statusCode).toBe(409);
  const input = await x.checked();
  x.checkUnchanged();
  expect((await x.status(input)).json()).toEqual({ operation: null });
  expect((await x.ai('apply', { ...input, actions: [] })).statusCode).toBe(400);
  const unauthorized = await x.f.app.inject({
    url: '/api/ai/move-apply',
    method: 'POST',
    headers: { cookie: x.headers.cookie, origin: x.headers.origin },
    payload: input,
  });
  expect(unauthorized.statusCode).toBe(403);
  const first = await x.finish(input);
  expect(readFileSync(x.path(related), 'utf8')).toBe(updated);
  expect(existsSync(x.path(to))).toBe(true);
  expect((await x.status(input)).json().operation.operationId).toBe(first.operationId);
  expect((await x.submit(input)).json().operation.operationId).toBe(first.operationId);
  const undo = { undoOf: first.operationId, requestId: randomUUID() };
  const restored = await x.finish(undo);
  x.checkUnchanged();
  expect((await x.status(undo)).json().operation.operationId).toBe(restored.operationId);
  expect((await x.submit(undo)).json().operation.operationId).toBe(restored.operationId);
  expect((await x.status({ ...undo, undoOf: randomUUID() })).statusCode).toBe(409);
});

it('refuses a shared incoming reference on review, after approval, and when restoring from normal history', async () => {
  const x = await setup();
  const input = await x.checked();
  await x.publish(x.ref);
  expect((await x.review()).statusCode).toBe(409);
  expect((await x.finish(input, 'failed')).error?.code).toBe('AI_PUBLISHED');
  x.checkUnchanged();
  await x.unpublish(x.ref);
  const result = await x.finish(await x.checked());
  await x.publish(x.ref);
  const generic = await x.post('/api/organization/operations/' + result.operationId + '/undo', {
    requestId: randomUUID(),
  });
  expect(generic.statusCode).toBe(200);
  const blocked = await x.waitOperation(generic.json().operation.operationId, 'failed');
  expect(blocked.error?.code).toBe('AI_PUBLISHED');
  expect(readFileSync(x.path(related), 'utf8')).toBe(updated);
  expect(existsSync(x.path(to))).toBe(true);
  await x.unpublish(x.ref);
  await x.finish({ requestId: randomUUID(), undoOf: result.operationId });
  x.checkUnchanged();
});

it('rechecks publication lifetimes on incoming links and the destination at execution', async () => {
  const x = await setup();
  const input = await x.checked();
  const db = new Database(join(x.f.dataRoot, 'app.sqlite'), { fileMustExist: true });
  try {
    const binding = JSON.stringify([x.f.knowledgeRoot, 0]);
    db.prepare(
      'INSERT INTO resource_sites(id,binding,folder,slug,identity,listing,expiresAt) VALUES(?,?,?,?,?,?,?)',
    ).run(randomUUID(), binding, 'Ref', 'sample', 'sample', 0, Date.now() + 60000);
    expect((await x.review()).statusCode).toBe(409);
    db.prepare('UPDATE resource_sites SET expiresAt=?').run(Date.now() - 1);
    await x.checked();
    db.prepare('UPDATE resource_sites SET folder=?,expiresAt=NULL').run('Archive');
    expect((await x.finish(input, 'failed')).error?.code).toBe('AI_PUBLISHED');
    x.checkUnchanged();
  } finally {
    db.close();
  }
});

it('fails closed when a referring note changes without a title or path change', async () => {
  const x = await setup();
  const input = await x.checked();
  const next = original + '\nAdditional private information\n';
  writeFileSync(x.path(related), next);
  // The catalog can see the edit before the narrower approval check runs.
  expect(['STRUCTURE_VERSION_CONFLICT', 'AI_STALE']).toContain(
    (await x.finish(input, 'failed')).error?.code,
  );
  expect(readFileSync(x.path(related), 'utf8')).toBe(next);
  expect(existsSync(x.path(from))).toBe(true);
  expect(existsSync(x.path(to))).toBe(false);
});

it.each([false, true])(
  'binds metadata undo to a proven directory reversal, later touch = %s',
  async (touched) => {
    const x = await setup();
    const content = readFileSync(x.path(from), 'utf8');
    const source = {
      id: x.id,
      path: from,
      hash: createHash('sha256').update(content).digest('hex'),
    };
    const proposal = await x.post('/api/ai/approvals', {
      items: [{ ...source, title: 'New title', tags: ['test'] }],
    });
    expect(proposal.statusCode).toBe(200);
    const ticket = proposal.json().ticket;
    const change = (op: string) => x.post('/api/ai/approvals/apply', { id: x.id, ticket, op });
    expect((await change('save')).statusCode).toBe(200);
    const preview = await x.ai('preview', { ticket, items: [{ ...source, folder: 'Archive' }] });
    const checked = await x.ai('review', { selection: preview.json().selection, ids: [x.id] });
    expect(checked.statusCode, checked.body).toBe(200);
    const move = await x.finish({ requestId: checked.json().requestId });
    await x.finish({ requestId: randomUUID(), undoOf: move.operationId });
    if (touched) utimesSync(x.path(from), new Date(1230000000000), new Date(1230000000000));
    const undo = await change('undo');
    expect(undo.statusCode, undo.body).toBe(touched ? 409 : 200);
    if (touched) expect(readFileSync(x.path(from), 'utf8')).toContain('New title');
    else expect(readFileSync(x.path(from), 'utf8')).toBe(content);
  },
);

it('does not rewrite a reference added after preview or accept an approval after an owner reset', async () => {
  const x = await setup();
  const input = await x.checked();
  const extra = 'Ref/C.md';
  await x.note(extra, original);
  const blocked = await x.finish(input, 'failed');
  expect(['STRUCTURE_VERSION_CONFLICT', 'AI_STALE']).toContain(blocked.error?.code);
  x.checkUnchanged();
  expect(readFileSync(x.path(extra), 'utf8')).toBe(original);
  const db = new Database(join(x.f.dataRoot, 'app.sqlite'), { fileMustExist: true });
  try {
    db.prepare("INSERT OR REPLACE INTO index_meta VALUES('remote_auth_generation','91')").run();
    expect((await x.review()).statusCode).toBe(409);
    expect((await x.status(input)).statusCode).toBe(409);
    expect((await x.submit(input)).statusCode).toBe(409);
  } finally {
    db.close();
  }
});
