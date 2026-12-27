import { expect, it, afterEach, beforeEach, vi } from 'vitest';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import { invokeProvider } from '../apps/server/ai/providers';
import { answerMarkdown } from '../apps/web/components/ai/answer-markdown';
import type { AiState, AiVendor, AiPreview } from '../shared/ai-contracts';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let f: Fixture, headers: Awaited<ReturnType<typeof loginFixtureOwner>>;
const req = (
  url: string,
  payload?: any,
  method: 'POST' | 'PUT' | 'DELETE' | 'GET' = payload ? 'POST' : 'GET',
) => f.app.inject({ url: '/api/ai/' + url, method, headers, payload });
const settings = async () => (await req('settings')).json<AiState>();
const token = 'synthetic-private-credential';
const connect = (
  baseUrl = 'https://model.invalid/v1',
  version = 0,
  provider: AiVendor = 'compatible',
) => ({
  version,
  baseUrl,
  name: provider,
  provider,
  apiKey: token,
  remoteAllowed: true,
  models: [
    { name: 'demo', label: 'Demo', inputPrice: 2, outputPrice: 6 },
    { name: 'second', label: '备选', inputPrice: 1, outputPrice: 4 },
  ],
});
const fake = vi.fn();
beforeEach(async () => {
  f = await createFixture();
  headers = await loginFixtureOwner(f);
  fake.mockReset();
  fake.mockImplementation(
    () =>
      new Response(
        'data: ' +
          JSON.stringify({
            choices: [{ delta: { content: '原文回答 [1] [99]' } }],
            usage: { prompt_tokens: 12, completion_tokens: 7 },
          }) +
          '\n\ndata: [DONE]\n\n',
      ),
  );
  vi.stubGlobal('fetch', fake);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await f?.close();
});
async function setup() {
  const created = await f.app.inject({
    url: '/api/notes',
    method: 'POST',
    headers,
    payload: {
      folderPath: '00-Inbox',
      fileName: '照片管理.md',
      content: '# 备份\n\n选择凌晨同步照片。',
    },
  });
  expect(created.statusCode).toBe(201);
  const result = await req('connections', connect(), 'PUT');
  expect(result.statusCode).toBe(200);
  return {
    question: '何时备份照片？',
    job: 'ask',
    model: result.json().preferences.roles.chat,
    scope: 'note',
    noteId: created.json().id,
    includeMemory: false,
    includeTasks: false,
    includeHistory: true,
    temporary: false,
  };
}
it('requires a session and CSRF, masks credentials and never reuses them on another host', async () => {
  expect((await f.app.inject({ url: '/api/ai/settings' })).statusCode).toBe(401);
  expect(
    (
      await f.app.inject({
        url: '/api/ai/connections',
        method: 'PUT',
        headers: { cookie: headers.cookie },
        payload: connect(),
      })
    ).statusCode,
  ).toBe(403);
  const input = await setup();
  const state = await settings();
  expect(JSON.stringify(state)).not.toContain(token);
  expect(state.connections[0].keySet).toBe(true);
  const change = {
    ...connect('https://other.invalid/v1', 1),
    id: state.connections[0].id,
    apiKey: undefined,
  };
  expect((await req('connections', change, 'PUT')).statusCode).toBe(400);
  expect(
    (await req('connections', { ...change, baseUrl: 'http://192.168.0.2', apiKey: token }, 'PUT'))
      .statusCode,
  ).toBe(400);
  expect((await req('test', { model: input.model })).statusCode).toBe(200);
  expect(fake.mock.calls[0][1].headers.authorization).toBe('Bearer ' + token);
  expect(fake.mock.calls[0][1].body).not.toContain('照片');
  expect(fake.mock.calls[0][1].redirect).toBe('error');
  expect(
    (await req('connections', { ...change, apiKey: null }, 'PUT')).json().connections[0].keySet,
  ).toBe(false);
});
it('previews real evidence, verifies citation numbers, compares without prior answers and migrates only on request', async () => {
  const input = await setup();
  const preview = (await req('preview', input)).json<AiPreview>();
  expect(preview.sources[0].text).toContain('凌晨');
  expect(fake).not.toHaveBeenCalled();
  const payload = { id: preview.id, selected: [1] };
  const answer = await req('answer', payload);
  expect(answer.statusCode).toBe(200);
  const done = JSON.parse(answer.body.trim().split('\n').at(-1)!);
  expect(done.done.citations).toEqual([1]);
  expect(done.done.answer).not.toContain('99');
  expect(done.done.cost).toBeCloseTo(0.000066, 7);
  expect((await req('answer', payload)).statusCode).toBe(409);
  const conversation = done.conversation;
  const follow = (await req('preview', { ...input, conversation })).json();
  expect(follow.sources.at(-1).kind).toBe('history');
  const compare = (
    await req('preview', {
      ...input,
      conversation,
      model: input.model.replace('demo', 'second'),
      compare: preview.id,
    })
  ).json();
  expect(compare.sources).toEqual(preview.sources);
  expect((await req('archives')).json()).toEqual([]);
  const archive = await req('conversations/' + conversation + '/archive', {});
  expect(archive.statusCode).toBe(200);
  expect(
    readFileSync(
      join(
        f.knowledgeRoot,
        '_doo-data/apps/assistant/conversations',
        conversation,
        'conversation.json',
      ),
      'utf8',
    ),
  ).not.toContain(token);
  const restored = (await req('archives/' + conversation + '/restore', {})).json();
  expect((await req('conversations/' + restored.id)).json().turns[0].answer).toEqual(
    done.done.answer,
  );
  expect((await req('conversations')).json()).toHaveLength(2);
  expect((await req('conversations/' + conversation, undefined, 'DELETE')).statusCode).toBe(200);
  expect((await req('conversations')).json()).toHaveLength(1);
  expect((await settings()).usage[0].input).toBe(12);
});
it('blocks stale previews, private directories, cross-scope selection and budget overruns before network calls', async () => {
  const input = await setup();
  const preview = (await req('preview', input)).json();
  const state = await settings();
  const p = state.preferences;
  const save = async (version: number) => req('settings', { version, preferences: p }, 'PUT');
  p.privateFolders = ['00-Inbox'];
  expect((await save(1)).statusCode).toBe(200);
  expect((await req('answer', { id: preview.id, selected: [1] })).statusCode).toBe(409);
  expect((await req('preview', input)).statusCode).toBe(403);
  expect(
    (await req('preview', { ...input, scope: 'selection', selection: 'private' })).statusCode,
  ).toBe(403);
  expect((await req('preview', { ...input, scope: 'library' })).statusCode).toBe(422);
  p.monthlyBudget = 0.002;
  expect((await save(2)).statusCode).toBe(200);
  expect((await req('test', { model: input.model })).statusCode).toBe(200);
  const free = (await req('preview', { ...input, scope: 'none', job: 'chat' })).json();
  const failed = await req('answer', { id: free.id, selected: [] });
  expect(failed.body).toContain('月度预算');
  expect(fake).toHaveBeenCalledTimes(1);
  p.schedules = [
    {
      id: randomUUID(),
      job: 'plan',
      weekday: -1,
      folder: '',
      model: input.model,
      time: '12:00',
      enabled: true,
      includeTasks: true,
    },
  ];
  expect((await save(3)).statusCode).toBe(400);
});
it('isolates temporary history and supports local graph routing and structured To Doo drafts', async () => {
  const input = await setup();
  const state = (
    await req('connections', connect('http://127.0.0.1:11434', 1, 'ollama'), 'PUT')
  ).json<AiState>();
  const model = state.connections[1].id + '/demo';
  const p = state.preferences;
  p.privateFolders = ['00-Inbox'];
  p.roles.graph = model;
  expect((await req('settings', { version: 2, preferences: p }, 'PUT')).statusCode).toBe(200);
  expect((await f.app.inject({ url: '/api/graph/settings', headers })).json().managed).toBe(true);
  const preview = (await req('preview', { ...input, job: 'tasks', model, temporary: true })).json();
  fake.mockImplementation(
    () =>
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              tasks: [{ title: '检查照片', date: '2026-10-10', source: 1 }],
            }),
          },
          done: true,
        }),
      ),
  );
  const result = await req('answer', { id: preview.id, selected: [1] });
  expect(JSON.parse(result.body.trim().split('\n').at(-1)!).done.tasks[0].title).toBe('检查照片');
  expect((await req('conversations')).json()).toEqual([]);
});
it('parses split native streams without disclosing thought blocks', async () => {
  const samples: [AiVendor, unknown[]][] = [
    [
      'responses',
      [
        { type: 'response.reasoning_summary_text.delta', delta: 'hidden' },
        { type: 'response.output_text.delta', delta: '测试' },
        { type: 'response.completed', response: { usage: { input_tokens: 21, output_tokens: 2 } } },
      ],
    ],
    [
      'openai',
      [
        {
          choices: [{ delta: { content: '测试' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 21, completion_tokens: 2 },
        },
      ],
    ],
    [
      'qwen',
      [
        {
          choices: [{ delta: { content: '测试' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 21, completion_tokens: 2 },
        },
      ],
    ],
    [
      'gemini',
      [
        {
          candidates: [
            {
              content: { parts: [{ thought: true, text: 'hidden' }, { text: '测试' }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 21, totalTokenCount: 23 },
        },
      ],
    ],
    [
      'anthropic',
      [
        { type: 'message_start', message: { usage: { input_tokens: 21 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '测试' } },
        { type: 'message_delta', usage: { output_tokens: 2 } },
        { type: 'message_stop' },
      ],
    ],
    [
      'deepseek',
      [
        {
          choices: [
            { delta: { content: '测试', reasoning_content: 'hidden' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 21, completion_tokens: 2 },
        },
      ],
    ],
  ];
  for (const [provider, events] of samples) {
    const bytes = Buffer.from(
      events.map((e) => 'data: ' + JSON.stringify(e) + '\r\n\r\n').join(''),
    );
    fake.mockImplementation(
      () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (const b of bytes) c.enqueue(Uint8Array.of(b));
              c.close();
            },
          }),
        ),
    );
    const result = await invokeProvider({
      connection: {
        ...connect('https://model.invalid/v1', 0, provider),
        local: false,
        id: randomUUID(),
        keySet: true,
      },
      name: 'x',
      key: token,
      user: 'test',
      system: 'test',
      signal: new AbortController().signal,
      onText: () => {},
    });
    expect(result).toMatchObject({ text: '测试', input: 21, output: 2, estimated: false });
  }
});
it('revalidates evidence after preview, including an external edit before sending', async () => {
  const input = await setup();
  const preview = (await req('preview', input)).json();
  writeFileSync(join(f.knowledgeRoot, '00-Inbox', '照片管理.md'), 'changed outside');
  const reply = await req('answer', { id: preview.id, selected: [1] });
  expect(reply.statusCode).toBe(409);
  expect(fake).not.toHaveBeenCalled();
});
it('finds cross-note evidence without an index and excludes private notes and linked tasks', async () => {
  const input = await setup();
  const create = async (url: string, payload: unknown) =>
    f.app.inject({ method: 'POST', url, headers, payload: payload as object });
  const other = await create('/api/notes', {
    folderPath: '',
    fileName: '恢复.md',
    content: '备份照片恢复后检查原图。',
  });
  expect(other.statusCode).toBe(201);
  const library = { ...input, scope: 'library', question: '备份照片' };
  const picked = { ...library, scope: 'picked', noteIds: [input.noteId, other.json().id] };
  const selected = (await req('preview', picked)).json<AiPreview>();
  expect(selected.sources.map((v) => v.noteId).sort()).toEqual([...picked.noteIds].sort());
  const single = (
    await req('preview', { ...picked, noteIds: [other.json().id] })
  ).json<AiPreview>();
  expect(single.sources.map((v) => v.noteId)).toEqual([other.json().id]);
  expect((await req('preview', { ...picked, noteIds: [] })).statusCode).toBe(400);
  expect(
    (await req('preview', { ...picked, noteIds: [input.noteId, input.noteId] })).statusCode,
  ).toBe(400);
  const all = (await req('preview', library)).json<AiPreview>();
  expect(all.sources.map((s) => s.noteId)).toEqual(
    expect.arrayContaining([input.noteId, other.json().id]),
  );
  const restricted = (
    await req('preview', { ...library, scope: 'folder', folder: '00-Inbox' })
  ).json<AiPreview>();
  expect(restricted.sources.map((s) => s.noteId)).toEqual([input.noteId]);
  for (const linked of [true, false]) {
    const res = await create('/api/to-doo/commands', {
      action: 'create_task',
      requestId: randomUUID(),
      payload: {
        title: linked ? '私人待办' : '检查公开报告',
        noteRefs: linked ? [{ noteId: input.noteId, role: 'source' }] : [],
      },
    });
    expect(res.statusCode, res.body).toBe(200);
  }
  const p = (await settings()).preferences;
  p.privateFolders = ['00-Inbox'];
  await req('settings', { version: 1, preferences: p }, 'PUT');
  expect((await req('preview', picked)).statusCode).toBe(403);
  const next = await req('preview', { ...library, job: 'weekly', includeTasks: true });
  expect(next.statusCode, next.body).toBe(200);
  expect(next.body).toContain('检查公开报告');
  expect(next.body).not.toContain('私人待办');
  expect(next.body).not.toContain('选择凌晨');
  expect(next.body).toContain('原图');
});
it('renders only verified citations, keeping untrusted markup, images and code inert', () => {
  const html = answerMarkdown(
    '**依据** [2] [7] \n\n<img src=x onerror="run()"> ![image](https://example.invalid) [link](https://example.invalid)\n\n`[2]`',
    [{ index: 2, kind: 'note', title: '" onclick="run()' }],
  );
  expect(html).toContain('<strong>依据</strong>');
  expect(html.match(/<button/g)).toHaveLength(1);
  expect(html).toContain('data-source="2"');
  expect(html).not.toMatch(/<img|<a |onclick="run\(\)"/);
});
it('reports provider failures safely and rejects interrupted streams', async () => {
  const input = await setup();
  for (const response of [
    new Response(token, { status: 401 }),
    new Response('data: {"choices":[{"delta":{"content":"half"}}]}\n\n'),
  ]) {
    fake.mockResolvedValueOnce(response);
    const preview = (await req('preview', input)).json();
    const answer = await req('answer', { id: preview.id, selected: [1] });
    expect(answer.body).toContain('"error"');
    expect(answer.body).not.toContain(token);
    expect((await req('conversations')).json()).toEqual([]);
  }
});
it('executes a scheduled local report as a new read-only conversation, scoped to the configured folder', async () => {
  await setup();
  const state = (
    await req('connections', connect('http://127.0.0.1:11434', 1, 'ollama'), 'PUT')
  ).json<AiState>();
  const model = state.connections[1].id + '/demo';
  const p = state.preferences,
    id = randomUUID();
  p.privateFolders = ['00-Inbox'];
  p.memory = '不得用于定时任务';
  p.schedules = [
    {
      id,
      job: 'weekly',
      weekday: -1,
      folder: '00-Inbox',
      model,
      time: '11:00',
      enabled: false,
      includeTasks: false,
    },
  ];
  const other = randomUUID();
  p.schedules.push({ ...p.schedules[0], id: other, time: '14:00' });
  expect((await req('settings', { version: 2, preferences: p }, 'PUT')).statusCode).toBe(200);
  fake.mockResolvedValueOnce(
    new Response(JSON.stringify({ message: { content: '报告 [1]' }, done: true })),
  );
  const result = await req('schedules/' + id + '/run', { version: 3 });
  expect(result.statusCode, result.body).toBe(200);
  expect(fake.mock.calls[0][0]).toEqual('http://127.0.0.1:11434/api/chat');
  expect(fake.mock.calls[0][1].body).toContain('凌晨同步');
  expect(fake.mock.calls[0][1].body).not.toContain('不得用于定时任务');
  expect((await req('conversations')).json()[0].title).toContain('周报');
  const thread=(await req('conversations')).json()[0];
  expect((await settings()).runs[0]).toMatchObject({id,runId:result.json().runId,threadId:thread.id,state:'success',mode:'manual'});
  fake.mockRejectedValueOnce(new Error('internal'));
  const failed=await req('schedules/'+other+'/run',{version:3});
  expect(failed.statusCode).toBeGreaterThanOrEqual(400);
  const results=(await req('schedule-results')).json<AiState['runs']>();
  const failure=results.find(run=>run.id===other)!;
  expect(failure).toMatchObject({state:'failed',threadId:null});
  expect(failure.status).not.toContain('internal');
  expect((await req('schedules/'+id+'/run',{version:3,retryOf:failure.runId})).statusCode).toBe(409);
  fake.mockResolvedValueOnce(new Response(JSON.stringify({message:{content:'另一个周报 [1]'},done:true})));
  expect((await req('schedules/'+other+'/run',{version:3,retryOf:failure.runId})).statusCode).toBe(200);
  expect((await req('schedules/'+other+'/run',{version:3,retryOf:failure.runId})).statusCode).toBe(409);
  const retry=(await settings()).runs.find(run=>run.retryOf===failure.runId)!;
  expect(retry).toMatchObject({id:other,mode:'retry',state:'success'});
  expect(retry.threadId).not.toBe(thread.id);
  expect((await req('conversations/'+retry.threadId)).json().turns[0].answer).toContain('另一个周报');
  await req('conversations/'+thread.id,undefined,'DELETE');
  expect((await settings()).runs.find(run=>run.id===id)?.threadId).toBeNull();
  expect((await req('schedules/' + id + '/run', { version: 2 })).statusCode).toBe(409);
});

it('mixes selected spreadsheet evidence with a note and rechecks both file version and privacy', async () => {
  const input = await setup();
  const { default: write } = await import('write-excel-file/node');
  const { officeDigest } = await import('../packages/core/office/documents');
  const path = '00-Inbox/现场记录.xlsx',
    file = join(f.knowledgeRoot, path);
  writeFileSync(
    file,
    await write([
      ['项目', '时间'],
      ['照片同步', '凌晨两点'],
    ]).toBuffer(),
  );
  const id = 'file-' + officeDigest(path);
  const request = {
    ...input,
    question: '凌晨两点',
    noteId: undefined,
    scope: 'picked',
    noteIds: [id, input.noteId],
  };
  const response = await req('preview', request);
  expect(response.statusCode, response.body.slice(0, 160)).toBe(200);
  const preview = response.json<AiPreview>();
  const office = preview.sources.find((s) => s.officeId === id);
  expect(office?.text).toContain('凌晨两点');
  expect(office?.path).toBe(path);
  expect(office?.cell).toBe('B2');
  const inspect = () =>
    req('office-citation', {
      officeId: id,
      hash: office?.hash,
      segment: office?.segment,
      line: office?.line,
      cell: office?.cell,
    });
  const context = await inspect();
  expect(context.statusCode, context.body.slice(0, 120)).toBe(200);
  expect(
    context
      .json()
      .rows.some((row: { cells: { name: string; text: string }[] }) =>
        row.cells.some((c) => c.name === 'B2' && c.text === '凌晨两点'),
      ),
  ).toBe(true);
  expect(preview.sources.some((s) => s.noteId === input.noteId)).toBe(true);
  writeFileSync(
    file,
    await write([
      ['项目', '时间'],
      ['照片同步', '下午'],
    ]).toBuffer(),
  );
  expect((await inspect()).statusCode).toBe(409);
  expect((await req('answer', { id: preview.id, selected: [office!.index] })).statusCode).toBe(409);
  const { preferences } = await settings();
  preferences.privateFolders = ['00-Inbox'];
  expect((await req('settings', { version: 1, preferences }, 'PUT')).statusCode).toBe(200);
  expect((await req('preview', { ...request, noteIds: [id] })).statusCode).toBe(403);
  expect(fake).not.toHaveBeenCalled();
});

it('keeps project evidence scoped, filters dates and checks the saved membership before every send', async () => {
  const setupInput = await setup();
  const session = () => f.app.inject({ url: '/api/studio', headers });
  const update = (snapshot: Record<string, unknown>) =>
    f.app.inject({ url: '/api/studio', method: 'PUT', headers, payload: snapshot });
  const makeTask = async (title: string, linked = false) => {
    const result = await f.app.inject({
      url: '/api/to-doo/commands',
      method: 'POST',
      headers,
      payload: {
        requestId: randomUUID(),
        action: 'create_task',
        payload: { title, noteRefs: linked ? [{ noteId: setupInput.noteId, role: 'source' }] : [] },
      },
    });
    expect(result.statusCode).toBe(200);
    return result.json().ids[0];
  };
  const task = await makeTask('只属于第一项目'),
    privateTask = await makeTask('私有任务', true);
  await makeTask('其他任务');
  const studio = (await session()).json();
  const id = randomUUID();
  const project = {
    id,
    name: '测试',
    notes: [setupInput.noteId],
    files: [],
    tasks: [task, privateTask],
    journal: [
      { at: '2024-02-29T10:00:00.000Z', text: '本期核验' },
      { at: '2024-03-05T10:00:00.000Z', text: '不在范围' },
    ],
  };
  studio.data.projects.push(project, { ...project, id: randomUUID(), notes: [], tasks: [] });
  expect((await update(studio)).statusCode).toBe(200);
  const { noteId, ...input } = setupInput;
  const focus = { id, date: '2024-02-12', period: 'month', journal: true };
  const range = { ...input, project: focus, scope: 'none', includeTasks: true };
  const response = await req('preview', range);
  expect(response.statusCode, response.body.slice(0, 160)).toBe(200);
  expect(response.body).toContain('本期核验');
  expect(response.body).not.toContain('不在范围');
  expect(response.body).not.toContain('只属于第一项目');
  const query = {
    ...range,
    scope: 'picked',
    noteIds: [noteId],
    project: { ...focus, period: 'all' },
  };
  const all = await req('preview', query);
  expect(all.statusCode, all.body.slice(0, 160)).toBe(200);
  expect(all.body).toContain('只属于第一项目');
  expect(all.body).not.toContain('其他任务');
  expect((await req('preview', { ...query, scope: 'library' })).statusCode).toBe(400);
  expect((await req('preview', { ...query, includeMemory: true })).statusCode).toBe(400);
  expect(
    (await req('preview', { ...query, project: { ...focus, id: studio.data.projects[1].id } }))
      .statusCode,
  ).toBe(403);
  const remote = (await session()).json();
  remote.data.projects[0].tasks = [privateTask];
  expect((await update(remote)).statusCode).toBe(200);
  expect((await req('answer', { id: all.json().id, selected: [1] })).statusCode).toBe(409);
  const { preferences } = await settings();
  preferences.privateFolders = ['00-Inbox'];
  await req('settings', { version: 1, preferences }, 'PUT');
  expect((await req('preview', range)).statusCode).toBe(403);
  const hidden = await req('preview', {
    ...range,
    project: { ...focus, period: 'all', journal: false },
  });
  expect(hidden.statusCode).toBe(422);
  expect(hidden.body).not.toContain('私有任务');
  expect(fake).not.toHaveBeenCalled();
});

it('validates and cites meeting minutes without creating tasks before approval', async () => {
  const input = await setup();
  const preview = await req('preview', { ...input, job: 'tasks', meeting: true });
  expect(preview.statusCode).toBe(200);
  fake.mockImplementation(
    () =>
      new Response(
        'data: ' +
          JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    summary: [{ source: 1, text: '核对时间' }],
                    decisions: [
                      { source: 1, text: '安排凌晨检查' },
                      { source: 42, text: '没有证据的决定' },
                    ],
                    tasks: [{ source: 1, title: '核对照片', date: null }],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          }) +
          '\n\ndata: [DONE]\n\n',
      ),
  );
  const response = await req('answer', { id: preview.json().id, selected: [1] });
  const { done } = JSON.parse(response.body.trim().split('\n').at(-1)!);
  expect(done.meeting).toBe(true);
  expect(done.answer).toContain('核对时间 [1]');
  expect(done.answer).toContain('安排凌晨检查 [1]');
  expect(done.answer).not.toContain('没有证据');
  expect(done.tasks).toHaveLength(1);
  const tasks = (await f.app.inject({ url: '/api/to-doo/state?kind=task', headers })).json();
  expect(tasks.tasks).toHaveLength(0);
});

it('previews multi-note organization, rechecks publication and supports version-safe undo without overwriting manual edits', async () => {
  const meta = await setup(),
    other = await f.app.inject({
      method: 'POST',
      url: '/api/notes',
      headers,
      payload: { folderPath: '00-Inbox', fileName: '复核.md', content: '第二篇' },
    }),
    id = other.json().id;
  const note = (id: string) =>
    f.app.inject({ url: '/api/notes/' + id, headers }).then((res) => res.json());
  const original = await note(meta.noteId);
  const preview = (
    await req('preview', { ...meta, scope: 'picked', noteIds: [meta.noteId, id] })
  ).json<AiPreview>();
  const items = preview.sources.map((s) => ({
    id: s.noteId,
    path: s.path,
    hash: s.hash,
    title: '更新标题',
    tags: ['新标签'],
  }));
  const response = await req('approvals', { items });
  expect(response.statusCode, response.body.slice(0, 120)).toBe(200);
  const { ticket, items: pending } = response.json();
  expect(pending).toHaveLength(2);
  expect((await note(meta.noteId)).content).toBe(original.content);
  const apply = (id: string, op: string) => req('approvals/apply', { ticket, id, op });
  expect((await apply(meta.noteId, 'status')).json().status).toBe('pending');
  expect((await apply(meta.noteId, 'undo')).statusCode).toBe(409);
  expect((await apply(meta.noteId, 'save')).json().status).toBe('saved');
  const saved = await note(meta.noteId);
  expect(saved.content).toMatch(/新标签/);
  expect((await apply(meta.noteId, 'save')).json().status).toBe('saved');
  expect((await note(meta.noteId)).modifiedAt).toBe(saved.modifiedAt);
  expect((await apply(meta.noteId, 'undo')).json().status).toBe('restored');
  expect((await note(meta.noteId)).content).toBe(original.content);
  await f.app.inject({ method: 'POST', url: '/api/notes/' + id + '/share', headers, payload: {} });
  expect((await apply(id, 'save')).statusCode).toBe(409);
  await f.app.inject({ method: 'DELETE', url: '/api/notes/' + id + '/share', headers });
  expect((await apply(id, 'save')).statusCode).toBe(200);
  const second = await note(id);
  const edited = await f.app.inject({
    method: 'PUT',
    url: '/api/notes/' + id,
    headers,
    payload: {
      content: '手工修改',
      expectedModifiedAt: second.modifiedAt,
      requestId: randomUUID(),
    },
  });
  expect(edited.statusCode).toBe(200);
  expect((await apply(id, 'undo')).statusCode).toBe(409);
  expect((await note(id)).content).toBe('手工修改');
  expect((await apply(randomUUID(), 'save')).statusCode).toBe(409);
  expect(
    (await req('approvals/apply', { ticket, id, op: 'save', content: 'bad' })).statusCode,
  ).toBe(400);
  await f.app.inject({ method: 'DELETE', url: '/api/ai/approvals/' + ticket, headers });
  expect((await apply(id, 'status')).statusCode).toBe(409);
  expect(fake).not.toHaveBeenCalled();
});
it('never mixes history or comparisons across distinct projects even with the same note references', async () => {
  const { noteId, ...base } = await setup();
  const current = (await f.app.inject({ url: '/api/studio', headers })).json();
  const projects = ['A', 'B'].map((name) => ({
    id: randomUUID(),
    name,
    notes: [noteId],
    tasks: [],
    files: [],
    journal: [],
  }));
  current.data.projects.push(...projects);
  expect(
    (await f.app.inject({ method: 'PUT', url: '/api/studio', headers, payload: current }))
      .statusCode,
  ).toBe(200);
  const payload = (idx: number) => ({
    ...base,
    scope: 'picked',
    noteIds: [noteId],
    includeHistory: true,
    project: {
      id: projects[idx].id,
      period: 'day',
      date: '2026-08-18',
      timeZone: 'Asia/Shanghai',
      journal: false,
    },
  });
  const initial = (await req('preview', payload(0))).json();
  const done = await req('answer', { id: initial.id, selected: [1] });
  const { conversation } = JSON.parse(done.body.trim().split('\n').at(-1)!);
  expect(
    (await req('preview', { ...payload(0), conversation }))
      .json()
      .sources.some((s: { kind: string }) => s.kind === 'history'),
  ).toBe(true);
  expect(
    (await req('preview', { ...payload(1), conversation }))
      .json()
      .sources.some((s: { kind: string }) => s.kind === 'history'),
  ).toBe(false);
  expect((await req('preview', { ...payload(1), compare: initial.id })).statusCode).toBe(409);
  expect(fake).toHaveBeenCalledTimes(1);
});

it('checks AI destination previews against real directory identity, note hash, and pending publications', async () => {
  const input = await setup();
  const preview = (await req('preview', input)).json<AiPreview>(),
    source = preview.sources[0];
  const create = await f.app.inject({
    method: 'POST',
    url: '/api/folders',
    headers,
    payload: { parent: '', name: '目标资料' },
  });
  expect(create.statusCode).toBe(201);
  const candidate = { id: input.noteId, path: source.path, hash: source.hash, folder: '目标资料' };
  const missing = await req('move-preview', {
    items: [{ ...candidate, folder: '目标资料/不存在' }],
  });
  expect(missing.json().skipped[0]).toContain('不存在');
  expect(
    (await req('move-preview', { items: [{ ...candidate, folder: '../其他' }] })).statusCode,
  ).toBe(400);
  const result = await req('move-preview', { items: [candidate] });
  expect(result.statusCode, result.body.slice(0, 120)).toBe(200);
  const { libraryId, structureRevision, moves } = result.json();
  expect(moves[0]).toMatchObject({
    from: source.path,
    to: '目标资料/照片管理.md',
    action: { type: 'move_note', noteId: input.noteId, expectedContentHash: source.hash },
  });
  const folder = await f.app.inject({ method: 'GET', url: '/api/notes/' + input.noteId, headers });
  expect(folder.json().relativePath).toBe(source.path);
  const data = {
    requestId: randomUUID(),
    libraryId,
    expectedStructureRevision: structureRevision,
    actions: [moves[0].action],
  };
  const move = await f.app.inject({
    method: 'POST',
    url: '/api/organization/operations',
    headers,
    payload: data,
  });
  expect(move.statusCode, move.body.slice(0, 160)).toBe(200);
  const id = move.json().operation.operationId;
  const state = async () =>
    (await f.app.inject({ url: '/api/organization/operations/' + id, headers })).json().status;
  await vi.waitFor(async () => expect(await state()).toBe('succeeded'), { timeout: 10000 });
  const updated = await f.app.inject({ method: 'GET', url: '/api/notes/' + input.noteId, headers });
  expect(updated.json().relativePath).toBe('目标资料/照片管理.md');
  expect((await req('move-preview', { items: [candidate] })).json().skipped).toHaveLength(1);
  expect(fake).not.toHaveBeenCalled();
});
it('runs a bounded local review retaining line evidence for conflicting numeric values', async () => {
  const names = ['场地设备', '场地复查'];
  const ids = [];
  for (const [i, name] of names.entries()) {
    const result = await f.app.inject({
      method: 'POST',
      url: '/api/notes',
      headers,
      payload: {
        folderPath: '00-Inbox',
        fileName: name + '.md',
        content: '# 检查记录\n预算上限：' + (i + 2) + ' 万\n待补充说明',
      },
    });
    ids.push(result.json().id);
  }
  const review = await req('knowledge-review', { ids, days: 180 });
  expect(review.statusCode).toBe(200);
  expect(review.json().issues).toContainEqual(
    expect.objectContaining({
      line: 2,
      id: ids[1],
      kind: '同名字段取值不同',
      other: expect.objectContaining({ line: 2, id: ids[0] }),
    }),
  );
  expect(
    (await req('knowledge-review', { ids: Array(41).fill(ids[0]), days: 180 })).statusCode,
  ).toBe(400);
  expect(fake).not.toHaveBeenCalled();
});
