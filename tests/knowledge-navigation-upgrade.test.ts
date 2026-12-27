import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createFixture, loginFixtureOwner } from './support/fixture';
import {
  mediaVersion,
  playbackStamps,
  playbackTime,
  restoredPlayback,
} from '../apps/web/studio/media-kinds';
import type { AiHistoryPage } from '../shared/ai-contracts';

it('matches saved answers by owner, project, schedule, source and date and continues beyond one page', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const get = async (url: string) => (await f.app.inject({ url, headers })).json();
    const post = async (url: string, payload: object) => {
      const res = await f.app.inject({ url, method: 'POST', headers, payload });
      expect(res.statusCode, res.body).toBe(200);
      return res.json();
    };
    const search = async (payload: object): Promise<AiHistoryPage> =>
      post('/api/ai/history/search', payload);
    expect(
      (
        await f.app.inject({
          url: '/api/ai/history/search',
          method: 'POST',
          payload: { q: '项目' },
        })
      ).statusCode,
    ).toBe(401);
    const note = await f.app.inject({
      url: '/api/notes',
      headers,
      method: 'POST',
      payload: {
        folderPath: '00-Inbox',
        fileName: '对照.md',
        content: '示例',
        requestId: randomUUID(),
      },
    });
    expect(note.statusCode).toBe(201);
    const noteId = note.json().id,
      project = randomUUID(),
      plan = randomUUID(),
      thread = randomUUID();
    const studio = await get('/api/studio');
    studio.data.projects.push({
      id: project,
      name: '阅读计划',
      notes: [noteId],
      files: [],
      tasks: [],
      journal: [],
    });
    expect(
      (await f.app.inject({ url: '/api/studio', headers, method: 'PUT', payload: studio }))
        .statusCode,
    ).toBe(200);
    const db = new Database(join(f.dataRoot, 'app.sqlite'), { fileMustExist: true });
    const date = '2026-12-25T16:00:00.000Z';
    try {
      const owner = db.prepare('SELECT id FROM user LIMIT 1').pluck().get() as string;
      const bind = db.prepare('INSERT INTO ai_thread_libraries VALUES(?,?,?)');
      const insert = db.prepare('INSERT INTO ai_threads VALUES(?,?,?,?,?)');
      const add = db.prepare('INSERT INTO ai_turns VALUES(?,?,?,?,?)');
      const sample = {
        id: randomUUID(),
        question: '会议',
        answer: '核对 80% 的任务',
        project: { id: project },
        created: date,
        sources: [{ kind: 'note', noteId, path: '00-Inbox/对照.md' }],
      };
      insert.run(owner, thread, '项目总结', date, 13);
      bind.run(owner, thread, studio.scope);
      for (let i = 1; i <= 13; i++)
        add.run(owner, thread, i, '', JSON.stringify({ ...sample, id: randomUUID() }));
      db.prepare(
        "INSERT INTO ai_schedule_results(runId,owner,id,day,job,folder,time,startedAt,mode,state,status,threadId) VALUES(?, ?, ?, ?, 'plan', '', '12:00', ?, 'manual', 'success', '完成', ?)",
      ).run(randomUUID(), owner, plan, '2026-12-25', date, thread);
      insert.run('another-owner', thread, '未授权', date, 1);
      add.run('another-owner', thread, 1, '', JSON.stringify(sample));
      const hidden = randomUUID();
      insert.run(owner, hidden, '已失效引用', date, 1);
      bind.run(owner, hidden, studio.scope);
      const other = randomUUID();
      insert.run(owner, other, '其他库', date, 1);
      bind.run(owner, other, 'another-library');
      add.run(owner, other, 1, '', JSON.stringify(sample));
      add.run(
        owner,
        hidden,
        1,
        '',
        JSON.stringify({
          ...sample,
          sources: [{ kind: 'note', noteId: randomUUID(), path: '已删除.md' }],
        }),
      );
    } finally {
      db.close();
    }
    const result = await search({
      q: '80%',
      note: noteId,
      project,
      from: date,
      until: '2026-12-26T16:00:00.000Z',
    });
    expect(result.items).toHaveLength(12);
    expect(result.more).toBe(true);
    expect((await search({ q: '80%', offset: 12 })).items).toMatchObject([
      { seq: 1, threadId: thread },
    ]);
    expect((await search({ q: '项目总结', plan })).items).toMatchObject([
      { threadId: thread, seq: 1 },
    ]);
    expect((await search({ q: '未授权' })).items).toEqual([]);
    expect((await search({ q: '其他库' })).items).toEqual([]);
    expect((await search({ q: '已失效引用' })).items).toEqual([]);
    expect((await search({ until: date })).items).toEqual([]);
    for (let n = 0; n < 11; n++)
      await post('/api/to-doo/commands', {
        action: 'create_task',
        payload: { title: '分页演示' + n },
        requestId: randomUUID(),
      });
    const first = await post('/api/to-doo/note-tasks', { q: '分页演示' });
    const last = await post('/api/to-doo/note-tasks', { q: '分页演示', offset: 10 });
    expect(last.total).toBe(11);
    expect(last.items).toHaveLength(1);
    expect(new Set([...first.items, ...last.items].map((row) => row.task)).size).toBe(11);
  } finally {
    await f.close();
  }
});
it('keeps positions and timestamp links only for the matching media version', async () => {
  const original = await mediaVersion(new Blob(['a']), () => true);
  const changed = await mediaVersion(new Blob(['b']), () => true);
  expect(original).not.toBe(changed);
  const stamps = playbackStamps('[00:00:31] 甲 [00:00:31] 乙 [00:72:02] 无效 [27:00:00]');
  expect(stamps.map(playbackTime)).toEqual(['00:00:31', '27:00:00']);
  const saved = JSON.stringify({ version: original, seconds: 123, stamps });
  expect(restoredPlayback(saved, original!).mark).toMatchObject({ seconds: 123, stamps });
  expect(restoredPlayback(saved, changed!)).toMatchObject({
    replaced: true,
    mark: { seconds: 0, stamps: [] },
  });
  expect(restoredPlayback('broken', changed!).mark.seconds).toBe(0);
});
