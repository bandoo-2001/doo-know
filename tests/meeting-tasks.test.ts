import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { officeDigest } from '../packages/core/office/documents';
import { afterEach, expect, it } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import type { ToDooSnapshot } from '../shared/to-doo-contracts';
import type { TrackedTask } from '../apps/web/components/ai/meeting-tasks';

let active: Fixture | undefined;
afterEach(async () => {
  await active?.close();
  active = undefined;
});
async function setup() {
  const f = (active = await createFixture());
  const headers = await loginFixtureOwner(f);
  const call = (url: string, payload: Record<string, unknown>) =>
    f.app.inject({ url, headers, method: 'POST', payload });
  const post = async (url: string, payload: Record<string, unknown>) => {
    const response = await call(url, payload);
    expect(response.statusCode, response.body).toBeGreaterThanOrEqual(200);
    expect(response.statusCode, response.body).toBeLessThan(300);
    return response.json();
  };
  const url = '/api/to-doo/meeting-tasks';
  const note = (fileName: string, requestId: string = randomUUID(), content = '会议原文') =>
    post('/api/notes', { requestId, fileName, folderPath: '00-Inbox', content });
  const source = await note('原文.md');
  const turn = randomUUID();
  const item = {
    slot: 0,
    title: '跟进 项目',
    date: '2028-05-01',
    source: {
      id: source.id,
      kind: 'note',
      line: 1,
      hash: createHash('sha256').update('会议原文').digest('hex'),
    },
  };
  const status = async () =>
    (
      await f.app.inject({ url: '/api/to-doo/state?kinds=task,occurrence&limit=200', headers })
    ).json<ToDooSnapshot>();
  const noteTasks = async (noteId: string) =>
    (await post('/api/to-doo/note-tasks', { noteId })).items;
  const review = (id = turn, proposal: Record<string, unknown> = item) =>
    post(url, { turn: id, action: 'review', items: [proposal] });
  const state = await review();
  const payload = { turn, scope: state.scope, item, minutesId: null };
  const add = (extra: Record<string, unknown> = {}) =>
    post(url, { ...payload, action: 'create', ...extra });
  const attach = (task: TrackedTask, minutesId: string, extra: Record<string, unknown> = {}) =>
    post(url, {
      ...payload,
      action: 'link',
      taskId: task.id,
      revision: task.revision,
      minutesId,
      ...extra,
    });
  const minutes = async () => await note('会议纪要.md', state.noteRequest, '## 决策\n\n继续推进');
  const command = (
    action: string,
    payload: Record<string, unknown>,
    requestId: string = randomUUID(),
  ) => post('/api/to-doo/commands', { requestId, action, payload });
  return {
    f,
    source,
    turn,
    item,
    call,
    post,
    url,
    review,
    state,
    payload,
    add,
    attach,
    minutes,
    note,
    status,
    noteTasks,
    command,
  };
}
it('links source and minutes when the note is saved first, with exact retries and current completion status', async () => {
  const { source, turn, state, minutes, review, add, status, noteTasks, command } = await setup();
  expect(state.minutes).toBeNull();
  expect((await status()).tasks).toEqual([]);
  const saved = await minutes();
  expect((await minutes()).id).toBe(saved.id);
  const read = await review(turn);
  expect(read.minutes).toEqual({ id: saved.id, title: '会议纪要' });
  expect(read.noteRequest).toBe(state.noteRequest);
  const { task } = await add({ minutesId: saved.id });
  expect(task.linked).toBe(true);
  expect((await add({ minutesId: saved.id })).task.id).toBe(task.id);
  const data = await status();
  expect(data.tasks).toHaveLength(1);
  const created = data.tasks[0];
  expect(created.source?.noteId).toBe(source.id);
  expect(created.noteRefs.map((r) => r.noteId)).toEqual([source.id, saved.id]);
  for (const id of [source.id, saved.id]) expect((await noteTasks(id))[0].task).toBe(task.id);
  const occurrence = data.occurrences[0];
  await command('set_occurrence_status', {
    id: occurrence.id,
    expectedRevision: occurrence.revision,
    status: 'done',
  });
  expect((await review()).items[0].task.status).toBe('done');
});
it('links the saved minutes after the task, rejecting stale versions and preserving edits, dates and other references', async () => {
  const {
    source,
    add,
    minutes,
    attach,
    review,
    status,
    note,
    call,
    url,
    payload,
    command,
    noteTasks,
  } = await setup();
  const { task } = await add();
  expect(task.linked).toBe(false);
  const related = await note('相关资料.md');
  const initial = (await status()).tasks[0];
  await command('update_task', {
    id: task.id,
    expectedRevision: task.revision,
    patch: {
      description: '其他设备补充的说明',
      noteRefs: [...initial.noteRefs, { noteId: related.id, role: 'review' }],
    },
  });
  const saved = await minutes();
  const stale = await call(url, {
    ...payload,
    action: 'link',
    taskId: task.id,
    revision: task.revision,
    minutesId: saved.id,
  });
  expect(stale.statusCode).toBe(409);
  expect(await noteTasks(saved.id)).toHaveLength(0);
  const current = (await review()).items[0].task;
  expect((await attach(current, saved.id)).task.linked).toBe(true);
  expect((await attach(current, saved.id)).task.linked).toBe(true);
  const after = await status();
  expect(after.tasks).toHaveLength(1);
  expect(after.tasks[0].description).toBe('其他设备补充的说明');
  expect(after.tasks[0].noteRefs.map((n) => n.noteId)).toEqual([source.id, related.id, saved.id]);
  expect(after.occurrences[0].due?.date).toBe('2028-05-01');
});
it('does not merge similar actions or create duplicates across turns until the owner chooses a match', async () => {
  const { item, review, add, status, note, noteTasks, attach } = await setup();
  const first = await add();
  const second = randomUUID();
  const variant = { ...item, title: '  跟进   项目 ', date: '2029-01-01' };
  const reviewed = await review(second, variant);
  expect(reviewed.items[0].matches[0].id).toBe(first.task.id);
  const saved = await note('第二份纪要.md', reviewed.noteRequest);
  const duplicate = await add({ turn: second, item: variant, minutesId: saved.id });
  expect(duplicate.task).toBeUndefined();
  expect(duplicate.matches[0].date).toBe(item.date);
  expect(await noteTasks(saved.id)).toHaveLength(0);
  await attach(duplicate.matches[0], saved.id, { turn: second, item: variant });
  expect((await noteTasks(saved.id))[0].task).toBe(first.task.id);
  expect((await status()).tasks).toHaveLength(1);
  const different = await note('另一场会议.md');
  const other = await add({
    turn: randomUUID(),
    item: { ...item, source: { ...item.source, id: different.id } },
  });
  expect(other.task.id).not.toBe(first.task.id);
  expect((await status()).tasks).toHaveLength(2);
});
it('rejects stale bindings, missing or changed sources, unrelated candidate IDs and unconfirmed minutes', async () => {
  const { f, payload, call, url, minutes, command, item, status } = await setup();
  expect(
    (await f.app.inject({ url, method: 'POST', payload: { ...payload, action: 'create' } }))
      .statusCode,
  ).toBe(401);
  const other = await command('create_task', { title: item.title });
  const first = (await status()).tasks[0];
  const checks = [
    { scope: '0'.repeat(64) },
    { item: { ...item, source: { ...item.source, id: randomUUID() } } },
    { item: { ...item, source: { ...item.source, hash: '0'.repeat(64) } } },
    { minutesId: item.source.id },
    { item: { ...item, source: undefined } },
    { action: 'link', taskId: other.ids[0], revision: first.revision },
  ];
  for (const check of checks)
    expect((await call(url, { ...payload, action: 'create', ...check })).statusCode).toBe(409);
  await minutes();
  expect((await call(url, { ...payload, action: 'create' })).statusCode).toBe(409);
  expect((await status()).tasks).toEqual([first]);
});
it('recognizes a prior direct AI create receipt for the same source and preserves existing references', async () => {
  const { turn, item, command, review, minutes, attach, status } = await setup();
  const legacy = await command(
    'create_task',
    { title: item.title, noteRefs: [{ noteId: item.source.id, role: 'source' }] },
    'ai-' + turn + '-0',
  );
  const existing = (await review()).items[0].task;
  expect(existing.id).toBe(legacy.ids[0]);
  const saved = await minutes();
  await attach(existing, saved.id);
  expect((await status()).tasks[0].noteRefs.map((r) => r.noteId)).toEqual([
    item.source.id,
    saved.id,
  ]);
});
it('keeps office source IDs separate from note IDs and supports genuinely uncited items after saving minutes', async () => {
  const { f, item, add, review, status, minutes, attach } = await setup();
  const path = '00-Inbox/会议.pdf',
    bytes = Buffer.from('%PDF-1.4\n%%EOF');
  await writeFile(join(f.knowledgeRoot, path), bytes);
  const office = {
    ...item,
    source: { kind: 'office', id: 'file-' + officeDigest(path), hash: officeDigest(bytes) },
  };
  const first = await add({ item: office });
  expect((await review(randomUUID(), office)).items[0].matches[0].id).toBe(first.task.id);
  const saved = await minutes();
  await attach(first.task, saved.id, { item: office });
  const second = await add({ item: { slot: 1, title: '补充确认' }, minutesId: saved.id });
  const data = await status();
  const officeTask = data.tasks.find((t) => t.id === first.task.id)!;
  expect(officeTask.description).toContain('/?file=' + office.source.id);
  expect(officeTask.noteRefs.map((t) => t.noteId)).toEqual([saved.id]);
  expect(data.tasks.find((t) => t.id === second.task.id)?.source?.noteId).toBe(saved.id);
});
it('recovers failed file-name attempts and refuses to reinterpret a previous task under different details', async () => {
  const { call, state, review, note, add, payload, item, url, status } = await setup();
  const collision = await call('/api/notes', {
    requestId: state.noteRequest,
    fileName: '原文.md',
    content: '草稿',
    folderPath: '00-Inbox',
  });
  expect(collision.statusCode).toBe(409);
  const next = await review();
  expect(next.noteRequest).not.toBe(state.noteRequest);
  const saved = await note('新的纪要.md', next.noteRequest);
  await add({ minutesId: saved.id });
  const substitute = await call(url, {
    ...payload,
    minutesId: saved.id,
    action: 'create',
    item: { ...item, title: '另一条事项' },
  });
  expect(substitute.statusCode).toBe(409);
  const data = await status();
  expect(data.tasks.map((t) => t.title)).toEqual([item.title]);
});
