import { openDatabase } from '../packages/core/db';
import { invalidateRemoteAuth } from '../packages/core/auth/remote-auth';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixture, loginFixtureOwner, origin, type Fixture } from './support/fixture';
import { newField, newTable } from '../apps/web/studio/mini';
import {
  applies,
  formFields,
  formIssue,
  formRecord,
  generatedDraft,
  sandboxProposal,
  tableSignature,
  type LightSpec,
  type FlowItem,
} from '../shared/light-apps';
import type { StudioSnapshot } from '../shared/studio';
import { sha256Hex } from '../shared/sha256';

let fixture: Fixture | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await fixture?.close();
  fixture = undefined;
});
async function setup() {
  const f = (fixture = await createFixture());
  const headers = await loginFixtureOwner(f);
  const call = (
    url: string,
    payload?: Record<string, unknown>,
    method: 'POST' | 'PUT' | 'GET' | 'DELETE' = payload ? 'POST' : 'GET',
  ) => f.app.inject({ url, method, headers, payload });
  const read = async () => (await call('/api/studio')).json<StudioSnapshot>();
  const data = await read();
  const [person, amount, hidden] = [newField('姓名'), newField('数量', '数字'), newField('备注')];
  person.required = true;
  hidden.initial = '私人默认值';
  const table = newTable('报名表', [person, amount, hidden]);
  data.data.databases.push({ id: randomUUID(), name: '活动', tables: [table] });
  const save = async (value: StudioSnapshot) => await call('/api/studio', { ...value }, 'PUT');
  expect((await save(data)).statusCode).toBe(200);
  const id = randomUUID();
  const spec: LightSpec = {
    title: '活动报名',
    table: table.id,
    fields: [person.id, amount.id],
    html: '<script>shouldNotRun()</script>',
    hook: false,
    published: false,
    sandboxAppend: false,
    rule: {
      field: amount.id,
      operator: '大于',
      contains: '10',
      steps: ['通知', '笔记', '任务', 'AI 分析'],
    },
  };
  const admin = '/api/studio/apps';
  const form = '/blog/forms/' + id;
  const configure = (body: LightSpec, version = 0) =>
    call(admin, { id, version, spec: body }, 'PUT');
  const append = (values: Record<string, string>, requestId = randomUUID(), version = 1) =>
    call(admin + '/' + id + '/append', { values, requestId, version });
  const events = async () =>
    (await call(admin + '?summary=1')).json<{ items: unknown[]; events: FlowItem[] }>();
  const step = (id: string, step: string, requestId: string) =>
    call(admin + '/step', { id, step, requestId });
  const values = { [person.id]: '报名用户示例', [amount.id]: '16' };
  return {
    f,
    headers,
    read,
    save,
    call,
    id,
    admin,
    form,
    spec,
    table,
    configure,
    append,
    events,
    step,
    person,
    amount,
    hidden,
    values,
  };
}
describe('declarative light apps', () => {
  it('keeps model output inert and foreign grants out of generated draft definitions', () => {
    const raw = {
      title: '库存',
      fields: [{ name: '数量', kind: '数字', required: true }, '名称'],
      html: '<button>提交</button>',
      rule: { field: '数量', contains: '20', operator: '小于', steps: ['任务'] },
    };
    const build = (record: unknown) => generatedDraft(JSON.stringify(record), randomUUID);
    const one = build(raw),
      two = build(raw);
    expect(one.spec).toMatchObject({
      published: false,
      hook: false,
      sandboxAppend: false,
      fields: one.table.fields.map((f) => f.id),
    });
    expect(one.spec.table).not.toBe(two.spec.table);
    expect(one.spec.fields[0]).not.toBe(two.spec.fields[0]);
    expect(one.spec.rule.field).toBe(one.table.fields[0].id);
    expect(() => build({ ...raw, hook: true })).toThrow();
    expect(() => build({ ...raw, rule: { ...raw.rule, steps: ['Webhook'] } })).toThrow();
    expect(() => build({ ...raw, fields: ['姓名', ' 姓名 '] })).toThrow('重复');
    expect(() => build({ ...raw, fields: [{ name: '密钥', kind: '附件' }] })).toThrow();
    expect(() => build({ ...raw, rule: { ...raw.rule, field: '未知' } })).toThrow('触发条件');
  });
  it('limits sandbox proposals to columns by name, without access to hidden defaults or row reads', () => {
    const { table, spec } = generatedDraft(
      JSON.stringify({ title: '项目', fields: ['名称', '备注'], html: 'hello' }),
      randomUUID,
    );
    spec.fields = spec.fields.slice(0, 1);
    const fields = formFields(table, spec);
    expect(sandboxProposal({ type: 'dooknow-form', values: { 名称: '演示' } }, fields)).toEqual({
      [fields[0].id]: '演示',
    });
    expect(() => sandboxProposal({ type: 'list', values: {} }, fields)).toThrow();
    expect(() =>
      sandboxProposal({ type: 'dooknow-form', values: { 备注: '不可写' } }, fields),
    ).toThrow('未授权');
    expect(() => formRecord(table, spec, { [table.fields[1].id]: '未选中' })).toThrow('未授权');
    expect(() => formRecord(table, spec, {})).toThrow('必填');
    expect(
      formIssue(table, { ...spec, rule: { field: '', contains: '', steps: ['任务', '任务'] } }),
    ).toBeTruthy();
  });
  it('runs typed conditions without evaluating user text or coercing blank values', () => {
    const rule: LightSpec['rule'] = { field: 'f', contains: '5', steps: ['任务'] };
    expect(applies({ ...rule, operator: '大于' }, { f: '12.5' })).toBe(true);
    expect(applies({ ...rule, operator: '小于' }, { f: '' })).toBe(false);
    expect(applies({ ...rule, operator: '非空' }, { f: '   ' })).toBe(false);
    expect(applies({ ...rule, operator: '等于' }, { f: '05' })).toBe(false);
    expect(applies(rule, { f: '15' })).toBe(true);
  });
});
describe('server grants and workflow receipts', () => {
  it('binds columns to the exact reviewed schema and rejects stale writes and deletes', async () => {
    const {
      f,
      id,
      admin,
      spec,
      table,
      configure,
      call,
      form,
      values,
      append,
      save,
      read,
      headers,
    } = await setup();
    expect(
      (await call(admin, { id, version: 0, spec, expectedSchema: '0'.repeat(64) }, 'PUT'))
        .statusCode,
    ).toBe(409);
    const expectedSchema = await sha256Hex(tableSignature(table));
    expect((await call(admin, { id, version: 0, spec, expectedSchema }, 'PUT')).statusCode).toBe(
      200,
    );
    expect((await f.app.inject({ url: form })).statusCode).toBe(404);
    expect((await append(values)).statusCode).toBe(404);
    expect(
      (
        await f.app.inject({
          url: admin + '/' + id + '/append',
          method: 'POST',
          payload: { version: 1, requestId: randomUUID(), values },
        })
      ).statusCode,
    ).toBe(401);
    const version2 = { ...spec, published: true, sandboxAppend: true };
    expect((await configure(version2, 1)).statusCode).toBe(200);
    expect((await configure(spec, 1)).statusCode).toBe(409);
    expect((await append(values)).statusCode).toBe(409);
    expect(
      (
        await f.app.inject({
          url: admin + '/' + id,
          method: 'DELETE',
          headers: { ...headers, 'if-match': '1' },
        })
      ).statusCode,
    ).toBe(409);
    const latest = await read();
    latest.data.databases[0].tables[0].fields[0].name = '新字段';
    expect((await save(latest)).statusCode).toBe(200);
    const changed = (await call(admin)).json().items[0];
    expect(changed.changed).toBe(true);
    expect((await f.app.inject({ url: form })).statusCode).toBe(404);
    expect((await append(values, randomUUID(), 2)).statusCode).toBe(404);
    expect(
      (await call(admin, { id, version: 2, spec: version2, expectedSchema }, 'PUT')).statusCode,
    ).toBe(409);
  });
  it('only allows declared append actions, revokes the previous token and never sends saved rows to visitors', async () => {
    const {
      f,
      headers,
      id,
      form,
      spec,
      configure,
      read,
      amount,
      person,
      hidden,
      values,
      admin,
      events,
    } = await setup();
    const enabled = { ...spec, published: true, hook: true };
    const secret = (await configure(enabled)).json().secret as string;
    const send = (key: string, version: number, requestId = randomUUID(), cells = values) =>
      f.app.inject({
        url: '/api/public/hooks/' + id,
        method: 'POST',
        headers: { authorization: 'Bearer ' + key },
        payload: { requestId, version, values: cells },
      });
    const idempotency = randomUUID();
    expect((await send(secret, 1, idempotency)).statusCode).toBe(200);
    expect(
      (await send(secret, 1, idempotency, { [amount.id]: '16', [person.id]: '报名用户示例' }))
        .statusCode,
    ).toBe(200);
    expect((await send(secret, 1, idempotency, { ...values, [amount.id]: '42' })).statusCode).toBe(
      409,
    );
    expect(
      (await send(secret, 1, randomUUID(), { ...values, [hidden.id]: 'override' })).statusCode,
    ).toBe(400);
    expect(
      (await send(secret, 1, randomUUID(), { ...values, [amount.id]: '0xff' })).statusCode,
    ).toBe(400);
    const surface = await f.app.inject({ url: form });
    expect(surface.body).not.toContain('报名用户示例');
    expect(surface.body).not.toContain('私人默认值');
    expect(surface.body).not.toContain('shouldNotRun');
    const fields = new URLSearchParams({ version: '1', requestId: randomUUID(), ...values });
    fields.append(person.id, 'dup');
    const duplicate = await f.app.inject({
      url: form,
      method: 'POST',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      payload: fields.toString(),
    });
    expect(duplicate.statusCode).toBe(400);
    const stored = (await read()).data.databases[0].tables[0];
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].cells[hidden.id]).toBe('私人默认值');
    expect((await events()).items).toEqual([]);
    expect((await events()).events).toHaveLength(1);
    const updated = (await configure(enabled, 1)).json().secret as string;
    expect((await send(secret, 2)).statusCode).toBe(404);
    expect((await events()).events).toHaveLength(0);
    expect((await send(updated, 2)).statusCode).toBe(200);
    expect(
      (
        await f.app.inject({
          url: admin + '/' + id,
          method: 'DELETE',
          headers: { ...headers, 'if-match': '2' },
        })
      ).statusCode,
    ).toBe(200);
    expect((await send(updated, 2)).statusCode).toBe(404);
    expect((await read()).data.databases[0].tables[0].rows).toHaveLength(2);
  });
  it('materializes approved notes and tasks exactly once in the existing owner services', async () => {
    const { call, spec, configure, append, events, amount, values, step } = await setup();
    expect((await configure({ ...spec, sandboxAppend: true })).statusCode).toBe(200);
    expect((await append({ ...values, [amount.id]: '1' })).statusCode).toBe(200);
    expect((await events()).events).toHaveLength(0);
    const response = await append(values);
    const { receipt } = response.json();
    expect((await step(receipt, '任务', 'notyet')).statusCode).toBe(409);
    expect((await step(receipt, '通知', 'first')).statusCode).toBe(200);
    expect((await step(receipt, '笔记', 'first')).statusCode).toBe(409);
    const note = await step(receipt, '笔记', 'note');
    expect(note.statusCode, note.body).toBe(200);
    const task = await step(receipt, '任务', 'task');
    expect(task.statusCode, task.body).toBe(200);
    expect((await step(receipt, '任务', 'task')).json()).toEqual(task.json());
    expect((await step(receipt, '任务', 'another-key')).statusCode).toBe(409);
    expect((await step(receipt, '笔记', 'note')).json()).toEqual(note.json());
    const loaded = await call('/api/notes/' + note.json().noteId);
    expect(loaded.statusCode).toBe(200);
    expect(loaded.json().content).toContain('活动报名');
    expect(loaded.json().content).not.toContain('报名用户示例');
    const tasks = (await call('/api/to-doo/state?kind=task&limit=100')).json().tasks as {
      title: string;
      id: string;
    }[];
    expect(tasks.filter((t) => t.title.includes('活动报名'))).toHaveLength(1);
    expect(tasks.some((t) => t.id === task.json().taskId)).toBe(true);
    const ai = await step(receipt, 'AI 分析', 'ai');
    expect(ai.json()).toMatchObject({ ok: false, awaitingInput: true });
    expect(ai.json().question).toContain('活动报名');
    expect(ai.json().question).not.toContain('报名用户示例');
    expect((await step(receipt, 'AI 分析', 'ai')).json()).toEqual(ai.json());
    expect((await events()).events[0].done).toEqual(spec.rule.steps.slice(0, -1));
    const submit = (text: string, confirmed = true) =>
      call('/api/studio/apps/step', {
        id: receipt,
        step: 'AI 分析',
        requestId: 'ai',
        analysis: { text, confirmed },
      });
    expect((await submit('   ')).statusCode).toBe(400);
    expect((await submit('未经核对', false)).statusCode).toBe(400);
    expect((await events()).events[0].done).toEqual(spec.rule.steps.slice(0, -1));
    const answer = '确认席位与活动时间';
    expect((await submit(answer)).json()).toEqual({ ok: true, analysis: answer });
    expect((await submit(answer)).json()).toEqual({ ok: true, analysis: answer });
    expect((await submit('与上次不一致')).statusCode).toBe(409);
    expect((await events()).events[0].done).toEqual(spec.rule.steps);
    expect((await events()).events[0].analysis).toBeUndefined();
    expect((await call('/api/studio/apps')).json().events[0].analysis).toBe(answer);
  });
  it('deduplicates in-flight webhook approvals and recovers failed sends using the same event key', async () => {
    const { spec, configure, append, events, values, step } = await setup();
    vi.stubEnv('DOOKNOW_WEBHOOK_URL', 'https://receiver.invalid/events');
    vi.stubEnv('DOOKNOW_WEBHOOK_AUTHORIZATION', 'Bearer synthetic');
    const config: LightSpec = {
      ...spec,
      sandboxAppend: true,
      rule: { field: '', contains: '', steps: ['Webhook'] },
    };
    expect((await configure(config)).statusCode).toBe(200);
    const { receipt } = (await append(values)).json();
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mocked = vi.fn(async (_url: string, options: RequestInit) => {
      expect(options.redirect).toBe('error');
      expect(options.signal).toBeDefined();
      const h = new Headers(options.headers);
      expect(h.has('authorization')).toBe(true);
      expect(h.get('idempotency-key')).toBe(receipt);
      expect(Object.keys(JSON.parse(String(options.body))).sort()).toEqual(['app', 'event', 'row']);
      await hold;
      return new Response(null, { status: 502 });
    });
    vi.stubGlobal('fetch', mocked);
    const first = step(receipt, 'Webhook', 'attempt').then((r) => r.statusCode);
    try {
      await vi.waitFor(() => expect(mocked).toHaveBeenCalledTimes(1));
      expect((await step(receipt, 'Webhook', 'attempt')).statusCode).toBe(409);
      expect((await step(receipt, 'Webhook', 'different')).statusCode).toBe(409);
    } finally {
      release();
    }
    expect(await first).toBe(409);
    expect((await events()).events[0].done).toEqual([]);
    vi.stubEnv('DOOKNOW_WEBHOOK_URL', 'https://another.invalid/changed');
    expect((await step(receipt, 'Webhook', 'attempt')).statusCode).toBe(409);
    expect(mocked).toHaveBeenCalledTimes(1);
    vi.stubEnv('DOOKNOW_WEBHOOK_URL', 'https://receiver.invalid/events');
    mocked.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect((await step(receipt, 'Webhook', 'attempt')).statusCode).toBe(200);
    expect((await step(receipt, 'Webhook', 'attempt')).statusCode).toBe(200);
    expect(mocked).toHaveBeenCalledTimes(2);
    expect((await events()).events[0].done).toEqual(['Webhook']);
  });
});

it('revokes published forms, sandbox writes, step grants and hooks when remote auth is reset', async () => {
  const { f, id, form, admin, call, spec, configure, values, append, events, step, read } =
    await setup();
  const active = { ...spec, published: true, hook: true, sandboxAppend: true };
  const approved = await configure(active);
  expect(approved.statusCode).toBe(200);
  const { receipt } = (await append(values)).json();
  expect((await step(receipt, '通知', 'ack')).statusCode).toBe(200);
  const db = openDatabase(f.dataRoot);
  try {
    db.transaction(() => invalidateRemoteAuth(db)).immediate();
  } finally {
    db.close();
  }
  expect((await f.app.inject({ url: form })).statusCode).toBe(404);
  expect((await append(values)).statusCode).toBe(404);
  expect(
    (
      await f.app.inject({
        method: 'POST',
        url: '/api/public/hooks/' + id,
        headers: { authorization: 'Bearer ' + approved.json().secret },
        payload: { requestId: randomUUID(), version: 1, values },
      })
    ).statusCode,
  ).toBe(404);
  expect((await events()).events).toHaveLength(0);
  expect((await step(receipt, '通知', 'ack')).statusCode).toBe(404);
  expect((await step(receipt, '笔记', 'new')).statusCode).toBe(404);
  expect((await call(admin)).json().items[0]).toMatchObject({
    changed: true,
    spec: { published: false, hook: false, sandboxAppend: false },
  });
  expect((await read()).data.databases[0].tables[0].rows).toHaveLength(1);
  expect((await configure({ ...spec, published: true }, 1)).statusCode).toBe(200);
  expect((await f.app.inject({ url: form })).statusCode).toBe(200);
  expect((await events()).events).toHaveLength(0);
});

it('keeps event grants and hook credentials across appearance edits, with explicit cancellation after a policy change', async () => {
  const { f, id, spec, admin, configure, call, values, append, step, read, hidden } = await setup();
  const authorized: LightSpec = {
    ...spec,
    fields: [...spec.fields, hidden.id],
    hook: true,
    sandboxAppend: true,
  };
  const first = await configure(authorized);
  const pending = (await append(values)).json().receipt;
  const appearance = { ...authorized, title: '活动设计' };
  const change = await configure(appearance, 1);
  expect(change.json()).toMatchObject({ version: 1, secret: '', designVersion: 1 });
  expect((await configure({ ...appearance, title: '旧编辑' }, 1)).statusCode).toBe(409);
  expect((await step(pending, '通知', 'notify')).statusCode).toBe(200);
  const sent = await f.app.inject({
    url: '/api/public/hooks/' + id,
    method: 'POST',
    headers: { authorization: 'Bearer ' + first.json().secret },
    payload: { version: 1, requestId: randomUUID(), values },
  });
  expect(sent.statusCode).toBe(200);
  const changed = await call(
    admin,
    { id, version: 1, designVersion: 1, spec: { ...appearance, hook: false } },
    'PUT',
  );
  expect(changed.json().version).toBe(2);
  const item = (await call(admin + '?event=' + pending)).json().events[0];
  expect(item).toMatchObject({ id: pending, paused: '流程版本已变更', done: ['通知'] });
  expect((await step(pending, '笔记', 'after-change')).statusCode).toBe(404);
  const snapshot = await read();
  const erase = () =>
    call('/api/studio/tools/' + id + '/records', {
      version: 2,
      id: item.row,
      studioVersion: snapshot.version,
      scope: snapshot.scope,
      action: 'delete',
    });
  expect((await erase()).statusCode).toBe(409);
  expect((await call(admin + '/cancel', { id: pending, done: 0 })).statusCode).toBe(409);
  expect((await call(admin + '/cancel', { id: pending, done: 1 })).statusCode).toBe(200);
  expect((await erase()).statusCode).toBe(200);
  expect((await call(admin)).json().events.some((e: FlowItem) => e.id === pending)).toBe(false);
});
