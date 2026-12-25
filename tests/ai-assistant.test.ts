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
  expect((await req('schedules/' + id + '/run', { version: 2 })).statusCode).toBe(409);
});
