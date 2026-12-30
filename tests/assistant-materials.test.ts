import { it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { createFixture, loginFixtureOwner, type Fixture } from './support/fixture';
import { invokeProvider } from '../apps/server/ai/providers';
import { createAttachments, previewPrice } from '../apps/web/components/ai/attachment-session';
import { box, attachment } from '../apps/web/components/ai/attachment-reader';
import { type AiPreview, type AiVendor } from '../shared/ai-contracts';
import { materialProblem } from '../shared/ai-materials';
import {
  sourceAddress,
  siteAddress,
  cropBox,
  buildInput,
  clipText,
} from '../apps/clipper/materials.js';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const sample = { title: '目录色块', text: '仅选择此图片', image };
let f: Fixture | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await f?.close();
  f = undefined;
});
async function sampleApp() {
  const fixture = (f = await createFixture());
  const headers = await loginFixtureOwner(fixture);
  const post = (path: string, payload: object) =>
    fixture.app.inject({ url: '/api/ai/' + path, method: 'POST', headers, payload });
  const get = (path: string) => fixture.app.inject({ url: '/api/ai/' + path, headers });
  const result = await fixture.app.inject({
    url: '/api/ai/connections',
    method: 'PUT',
    headers,
    payload: {
      version: 0,
      provider: 'compatible',
      baseUrl: 'https://example.invalid/v1',
      name: '样本',
      apiKey: 'fixture-only',
      remoteAllowed: true,
      models: [
        {
          name: 'picture',
          label: '图',
          inputPrice: 2,
          outputPrice: 3,
          capabilities: ['vision', 'text'],
        },
        { name: 'plain', label: '字', inputPrice: 1, outputPrice: 2 },
      ],
    },
  });
  expect(result.statusCode).toBe(200);
  const info = (await get('companion')).json();
  const req = buildInput(
    [sample, { title: '删掉', text: '绝不外发' }],
    '图片中是什么？',
    info.options[0].value,
    info.scope,
    false,
    undefined,
  );
  const fake = vi.fn(
    async (_url: unknown, _options: any) =>
      new Response(
        'data: ' +
          JSON.stringify({ choices: [{ delta: { content: '参考图片 [1] [2]' } }] }) +
          '\n\ndata: [DONE]\n\n',
      ),
  );
  vi.stubGlobal('fetch', fake);
  return { post, get, info, req, fake, fixture, headers };
}
it('accepts a reviewed selection only, excludes images and text from history and local archives, limits comparison to selected sources', async () => {
  const { post, get, info, req, fake, fixture } = await sampleApp();
  expect(JSON.stringify(info)).not.toMatch(/fixture-only|privateFolders|schedules|memory/);
  const res = await post('preview', req);
  expect(res.statusCode, res.body.slice(0, 180)).toBe(200);
  expect(fake).not.toHaveBeenCalled();
  const preview = res.json<AiPreview>();
  expect(previewPrice(preview, [1])).toContain('预留');
  expect(previewPrice(preview, [1])).not.toEqual(previewPrice(preview, [2]));
  expect(preview.inputEstimate).toBeGreaterThan(4096);
  const sent = await post('answer', { id: preview.id, selected: [1] });
  const result = JSON.parse(sent.body.trim().split('\n').at(-1)!);
  expect(result.done.citations).toEqual([1]);
  const body = fake.mock.calls[0][1].body;
  expect(body).toContain('data:image/png;base64,' + image);
  expect(body).not.toContain('绝不外发');
  const id = result.conversation;
  expect((await get('conversations/' + id)).body).not.toContain(image);
  expect((await post('conversations/' + id + '/archive', {})).statusCode).toBe(200);
  const archive = readFileSync(
    join(fixture.knowledgeRoot, '_doo-data/apps/assistant/conversations', id, 'conversation.json'),
    'utf8',
  );
  expect(archive).not.toMatch(/绝不外发|仅选择此图片|iVBOR/);
  const compare = await post('preview', { ...req, compare: preview.id, conversation: id });
  expect(compare.json().sources).toEqual([preview.sources[0]]);
  expect((await post('answer', { id: preview.id, selected: [1] })).statusCode).toBe(409);
});
it('rejects stale plugin binding, text-only models, corrupted images and overlong materials before dispatch', async () => {
  const { post, req, info, fake } = await sampleApp();
  for (const patch of [
    { expectedScope: 'obsolete' },
    { model: info.options[1].value },
    { materials: [{ ...sample, image: 'bm90LXBuZw==' }] },
    { materials: Array(9).fill(sample) },
    { materials: [{ title: 'test', text: 'a'.repeat(24001) }] },
    { job: 'plan' },
  ]) {
    const r = await post('preview', { ...req, ...patch });
    expect([400, 409, 413]).toContain(r.statusCode);
  }
  expect(fake).not.toHaveBeenCalled();
});
it('does not forward an unchecked picture or include an image token estimate in a text call', async () => {
  const { post, req, fake } = await sampleApp();
  const p = (await post('preview', req)).json();
  const r = await post('answer', { id: p.id, selected: [2] });
  expect(r.statusCode).toBe(200);
  expect(fake.mock.calls[0][1].body).not.toContain(image);
  expect(fake.mock.calls[0][1].body).toContain('绝不外发');
  expect(JSON.parse(r.body.trim().split('\n').at(-1)!).done.input).toBeLessThan(4096);
});
it('extracts uploaded Office text on the instance without creating any library file or calling the model', async () => {
  const { fixture, headers, fake } = await sampleApp();
  const before = readdirSync(fixture.knowledgeRoot, { recursive: true });
  const bytes = zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>未存档段落</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  const payload = Buffer.concat([
    Buffer.from(
      '--sample\r\nContent-Disposition: form-data; name="file"; filename="demo.docx"\r\nContent-Type: application/octet-stream\r\n\r\n',
    ),
    bytes,
    Buffer.from('\r\n--sample--\r\n'),
  ]);
  const resp = await fixture.app.inject({
    method: 'POST',
    url: '/api/ai/document-text',
    headers: { ...headers, 'content-type': 'multipart/form-data; boundary=sample' },
    payload,
  });
  expect(resp.statusCode, resp.body).toBe(200);
  expect(resp.body).toContain('未存档段落');
  expect(readdirSync(fixture.knowledgeRoot, { recursive: true })).toEqual(before);
  expect(fake).not.toHaveBeenCalled();
});
it('normalizes dimensions and enforces file, content and type limits; strips source URL credentials', () => {
  expect(box({ x: 25, y: 40 }, { x: 4, y: 9 })).toEqual({ x: 4, y: 9, w: 21, h: 31 });
  expect(cropBox({ x: -9, y: 10 }, { x: 700, y: 0 }, 100, 200)).toEqual({
    x: 0,
    y: 0,
    w: 100,
    h: 10,
  });
  expect(() => attachment(new File(['a'], 'test.exe'))).toThrow();
  const s = createAttachments();
  s.addFiles([new File(['body'], '1.md'), new File(['x'], 'a.bad')]);
  expect(s.files.value).toHaveLength(1);
  expect(s.alert.value).toContain('a.bad');
  s.add({ title: 'a', text: 'a' });
  s.remove(s.files.value[0].id);
  expect(s.materials.value).toHaveLength(0);
  expect(materialProblem(Array(9).fill(sample))).not.toBe('');
  expect(sourceAddress('https://example.org/post?secret=test#token')).toBe(
    'https://example.org/post',
  );
  expect(() => siteAddress('https://foo:bar@example.org')).toThrow();
  expect(() => clipText('a', '   ')).toThrow();
});
it.each(['responses', 'openai', 'anthropic', 'gemini', 'ollama'] as AiVendor[])(
  'encodes selected images only once for %s',
  async (provider) => {
    let body = '';
    vi.stubGlobal('fetch', async (_u: string, args: any) => {
      body = args.body;
      return new Response('', { status: 400 });
    });
    await expect(
      invokeProvider({
        connection: {
          id: 'id',
          name: 'fixture',
          baseUrl: 'https://model.invalid',
          models: [],
          remoteAllowed: true,
          local: false,
          keySet: true,
          provider,
        },
        system: 's',
        user: 'hello',
        signal: new AbortController().signal,
        name: 'model',
        key: '',
        images: [image],
        onText: () => {},
      }),
    ).rejects.toThrow();
    expect(body.split(image)).toHaveLength(2);
    const parsed = JSON.parse(body);
    if (provider === 'responses') expect(parsed.input[0].content[1].type).toBe('input_image');
    if (provider === 'anthropic') expect(parsed.messages[0].content[1].source.data).toBe(image);
    if (provider === 'gemini') expect(parsed.contents[0].parts[1].inlineData.data).toBe(image);
    if (provider === 'ollama') expect(parsed.messages[1].images).toEqual([image]);
    if (provider === 'openai') expect(parsed.messages[1].content[1].image_url.url).toContain(image);
  },
);

it('pins and renames a topic with optimistic checks and starts an independent branch at the selected turn', async () => {
  const { post, get, req, fixture, headers } = await sampleApp();
  const created = await fixture.app.inject({
    url: '/api/notes',
    method: 'POST',
    headers,
    payload: { folderPath: '00-Inbox', fileName: '学习专题.md', content: '专题内容' },
  });
  const topicNote = created.json().id;
  expect(topicNote).toBeTruthy();
  async function ask(conversation?: string) {
    const pre = (await post('preview', { ...req, conversation })).json();
    const sent = await post('answer', { id: pre.id, selected: [2] });
    return JSON.parse(sent.body.trim().split('\n').at(-1)!);
  }
  const first = await ask();
  const id = first.conversation;
  await ask(id);
  await ask();
  const patch = (revision: number) =>
    fixture.app.inject({
      headers,
      url: '/api/ai/conversations/' + id,
      method: 'PUT',
      payload: { title: '备考专题', revision, pinned: true, topicNote },
    });
  expect((await patch(0)).statusCode).toBe(200);
  expect((await patch(0)).statusCode).toBe(409);
  expect((await get('conversations')).json()[0]).toMatchObject({
    id,
    topicNote,
    title: '备考专题',
    pinned: true,
    revision: 1,
    count: 2,
  });
  const branch = await post('conversations/' + id + '/branch', { turnId: first.done.id });
  expect(branch.statusCode).toBe(200);
  const copy = (await get('conversations/' + branch.json().id)).json();
  expect(copy.thread.topicNote).toBe(topicNote);
  expect(copy.turns).toHaveLength(1);
  expect(copy.turns[0].id).not.toBe(first.done.id);
  expect(copy.turns[0].tasks).toEqual([]);
  expect((await get('conversations/' + id)).json().turns).toHaveLength(2);
});

it('matches quotes only in the selected passage and returns a receipt without a second request', async () => {
  const { citationLocation } = await import('../apps/server/ai/assistant');
  const source = {
    index: 1,
    kind: 'note' as const,
    startLine: 14,
    line: 14,
    title: '正文',
    text: '第一段\n第二句原文在这里\n末行',
  };
  expect(citationLocation(source, '「第二句原文在这里」[1]')).toMatchObject({
    exactLine: true,
    line: 15,
  });
  expect(citationLocation(source, '「这是不存在的句子」[1]').exactLine).toBeUndefined();
  const { post, get, req, fake } = await sampleApp();
  const preview = (await post('preview', req)).json();
  expect((await get('answer/' + preview.id)).json().state).toBe('pending');
  await post('answer', { id: preview.id, selected: [1] });
  const receipt = (await get('answer/' + preview.id)).json();
  expect(receipt.state).toBe('done');
  expect(receipt.turn.sources[0].image).toBeUndefined();
  expect(fake).toHaveBeenCalledOnce();
});
it('splits on Markdown boundaries before cutoff without losing original line positions', async () => {
  const { sections } = await import('../apps/server/ai/evidence');
  const chapter = '第一个小节'.repeat(405) + '\n';
  const body = chapter + '## 磁盘调度\n' + '第二个小节'.repeat(362);
  const parts = sections(body, ['磁盘调度']);
  expect(parts[0].line).toBe(2);
  expect(parts[0].text.startsWith('## 磁盘调度')).toBeTruthy();
  expect(parts[1].text + parts[0].text).toBe(body);
});

it('research reuses only approved sources, checks call count, quotes the original and previews a separate synthesis', async () => {
  const { post, get, req, fake } = await sampleApp();
  const steps = ['精确依据是什么？', '哪些内容需要复核？'];
  const p = await post('preview', { ...req, research: { steps, ceiling: 3 } });
  expect(p.statusCode, p.body.slice(0, 130)).toBe(200);
  const peek = p.json();
  expect(peek.research.reserve).toBeGreaterThan(0);
  const { selectionCosts } = await import('../apps/web/components/ai/attachment-session');
  expect(selectionCosts(peek, [1, 2])?.reserve).toBe(peek.research.reserve);
  expect(selectionCosts(peek, [1])?.reserve).toBeLessThan(peek.research.reserve);
  const payload = { id: peek.id, selected: [1] };
  expect((await post('answer', payload)).statusCode).toBe(400);
  expect(fake).not.toHaveBeenCalled();
  const res = await post('answer', { ...payload, approvedCalls: 2 });
  const packets = res.body
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  expect(packets.filter((p) => p.progress).map((p) => p.progress.question)).toEqual(steps);
  const { conversation, done } = packets.at(-1);
  expect(done.research).toEqual(steps);
  expect(done.answer).toContain('## 2.');
  expect(fake).toHaveBeenCalledTimes(2);
  for (const [i, call] of fake.mock.calls.entries()) {
    expect(call[1].body).toContain(steps[i]);
    expect(call[1].body).not.toMatch(/绝不外发|参考图片/);
  }
  const merge = await post('preview', { ...req, conversation, compare: peek.id, summarize: true });
  expect(merge.statusCode, merge.body.slice(0, 150)).toBe(200);
  expect(merge.json().sources.map((s: any) => s.kind)).toEqual(['material', 'history']);
  expect(merge.json().sources[1].text).toContain(steps[0]);
  expect(fake).toHaveBeenCalledTimes(2);
  const report = await post('answer', { id: merge.json().id, selected: [1, 2] });
  expect(report.body).toContain('done');
  expect(fake).toHaveBeenCalledTimes(3);
  expect((await get('conversations/' + conversation)).json().turns).toHaveLength(2);
  expect((await post('conversations/' + conversation + '/archive', {})).statusCode).toBe(200);
});
it('declines over-budget research without network calls and stops on changed input', async () => {
  const { post, req, fake, fixture, headers } = await sampleApp();
  const steps = ['一', '二'];
  const pre = (await post('preview', { ...req, research: { steps, ceiling: 0.00001 } })).json();
  const denied = await post('answer', { id: pre.id, selected: [1], approvedCalls: 2 });
  expect(denied.body).toContain('费用限制');
  expect(fake).not.toHaveBeenCalled();
  const note = (
    await fixture.app.inject({
      url: '/api/notes',
      method: 'POST',
      headers,
      payload: { fileName: '核对.md', folderPath: '00-Inbox', content: '第一版正文' },
    })
  ).json();
  const preview = (
    await post('preview', {
      ...req,
      materials: [],
      scope: 'note',
      noteId: note.id,
      research: { steps },
    })
  ).json();
  fake.mockImplementationOnce(async () => {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(join(fixture.knowledgeRoot, note.relativePath), '外部更改');
    return new Response('data: {"choices":[{"delta":{"content":"核对 [1]"}}]}\n\ndata: [DONE]\n\n');
  });
  const result = await post('answer', { id: preview.id, selected: [1], approvedCalls: 2 });
  expect(result.body).toContain('error');
  expect(result.body).not.toContain('"done":');
  expect(fake).toHaveBeenCalledOnce();
});
it('isolates per-note and personal memory, enforces expiry, local-only and optimistic changes, and revalidates right before sending', async () => {
  const { post, get, req, fake, fixture, headers } = await sampleApp();
  const { scope } = (await get('memories')).json();
  const item = {
    title: '学习约定',
    text: '先给我线索',
    kind: 'personal',
    target: '',
    enabled: true,
    localOnly: true,
    source: '手动',
    expires: '',
  };
  const added = await post('memories', { action: 'create', scope, item });
  expect(added.statusCode, added.body).toBe(200);
  const { id, revision } = added.json().items[0];
  const selected = { ...req, memories: [{ id, revision }] };
  expect((await post('preview', selected)).statusCode).toBe(403);
  expect((await post('preview', req)).body).not.toContain(item.text);
  const update = { action: 'update', scope, id, revision, item: { ...item, localOnly: false } };
  expect((await post('memories', update)).statusCode).toBe(200);
  expect((await post('memories', update)).statusCode).toBe(409);
  const p = await post('preview', { ...req, memories: [{ id, revision: 2 }] });
  expect(p.json().sources[2].kind).toBe('memory');
  await post('memories', {
    ...update,
    revision: 2,
    item: { ...update.item, expires: '2000-01-01' },
  });
  expect((await post('answer', { id: p.json().id, selected: [1, 3] })).statusCode).toBe(409);
  expect((await post('preview', { ...req, memories: [{ id, revision: 3 }] })).statusCode).toBe(409);
  const note = (
    await fixture.app.inject({
      url: '/api/notes',
      method: 'POST',
      headers,
      payload: { fileName: '专题.md', folderPath: '00-Inbox', content: '正文' },
    })
  ).json();
  const addTopic = await post('memories', {
    action: 'create',
    scope,
    item: { ...item, kind: 'topic', target: note.id, localOnly: false },
  });
  const ref = { id: addTopic.json().items.find((m: any) => m.kind === 'topic').id, revision: 1 };
  expect((await post('preview', { ...req, memories: [ref] })).statusCode).toBe(403);
  expect(
    (await post('preview', { ...req, memories: [ref], scope: 'picked', noteIds: [note.id] }))
      .statusCode,
  ).toBe(200);
  expect(
    (await post('memories', { action: 'delete', scope: 'a'.repeat(64), ...ref })).statusCode,
  ).toBe(409);
  expect((await post('memories', { action: 'delete', scope, ...ref })).statusCode).toBe(200);
  expect(fake).not.toHaveBeenCalled();
});
it('keeps review metadata out of exports, filters pending items and reports per-model outcomes', async () => {
  const { post, get, req, fixture, headers } = await sampleApp();
  const p = (await post('preview', req)).json();
  const answer = await post('answer', { id: p.id, selected: [1] });
  const { done, conversation } = JSON.parse(answer.body.trim().split('\n').at(-1)!);
  const mark = (revision: number, pending: boolean) =>
    fixture.app.inject({
      url: '/api/ai/conversations/' + conversation + '/review',
      method: 'PUT',
      headers,
      payload: { revision, pending, turnId: done.id, feedback: 'citation' },
    });
  expect((await mark(0, true)).statusCode).toBe(200);
  expect((await mark(0, false)).statusCode).toBe(409);
  expect((await post('history/search', { pending: true })).json().items[0].threadId).toBe(
    conversation,
  );
  expect((await get('conversations/' + conversation)).json().turns[0].review).toMatchObject({
    pending: true,
    feedback: 'citation',
    revision: 1,
  });
  const stats = await get('evaluation');
  expect(stats.json()[0]).toMatchObject({ failed: 0, calls: 1, citation: 1, model: '样本 · 图' });
  expect((await mark(1, false)).statusCode).toBe(200);
  expect((await post('history/search', { pending: true })).json().items).toHaveLength(0);
  expect((await post('conversations/' + conversation + '/archive', {})).statusCode).toBe(200);
  const data = readFileSync(
    join(
      fixture.knowledgeRoot,
      '_doo-data/apps/assistant/conversations',
      conversation,
      'conversation.json',
    ),
    'utf8',
  );
  expect(data).not.toContain('"feedback"');
});
it('handles overnight quiet times and skips scheduled repeats without creating another conversation', async () => {
  const { quietNow } = await import('../shared/assistant-study');
  expect(quietNow('23:00', '22:00', '06:00')).toBe(true);
  expect(quietNow('05:00', '22:00', '06:00')).toBe(true);
  expect(quietNow('06:00', '22:00', '06:00')).toBe(false);
  expect(quietNow('08:00', '07:00', '09:00')).toBe(true);
  const { default: Database } = await import('better-sqlite3');
  const { scheduleRuns } = await import('../apps/server/ai/schedule-runs');
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE ai_runs(owner TEXT,id TEXT,day TEXT,status TEXT)');
    const runs = scheduleRuns(db);
    const s = {
      id: 'local',
      job: 'plan' as const,
      weekday: -1,
      folder: '',
      model: 'local',
      time: '08:00',
      enabled: true,
      includeTasks: false,
      changesOnly: true,
    };
    const first = runs.begin('u', s, '2026-01-01', true);
    expect(first.skipIfSame('library', 'abc')).toBe(false);
    first.complete('thread', 'library', 'abc');
    const second = runs.begin('u', s, '2026-01-02', true);
    expect(second.skipIfSame('other', 'abc')).toBe(false);
    expect(second.skipIfSame('library', 'changed')).toBe(false);
    expect(second.skipIfSame('library', 'abc')).toBe(true);
    expect(
      db.prepare('SELECT state FROM ai_schedule_results WHERE runId=?').pluck().get(second.runId),
    ).toBe('skipped');
    expect(runs.begin('u', s, '2026-01-03', false).skipIfSame('library', 'abc')).toBe(false);
  } finally {
    db.close();
  }
});

it('limits CSV selections to logical records and XLSX selections to true source addresses', async () => {
  const { tableExcerpt, gridPage } = await import('../apps/web/components/ai/table-range');
  const page = gridPage(
    [
      ['A1', 'a'],
      ['XFD1048576', 'last'],
      ['S57', 'inside'],
    ],
    { column: 17, row: 51 },
  );
  expect(page.height).toBe(1048576);
  expect(page.width).toBe(16384);
  expect([...page.cells]).toEqual([['S57', 'inside']]);
  expect(
    tableExcerpt('b2:C3', 'a,b,c,d\r\nx,"two,words","line\n""quote""",x\r\nignore,,last,no'),
  ).toEqual({
    range: 'B2:C3',
    count: 3,
    text: 'B2: "two,words"\nC2: "line\\n\\"quote\\""\nC3: "last"',
  });
  expect(
    tableExcerpt('AA5', [
      ['A5', ' | AA5: do not include'],
      ['AA5', '42'],
    ]).text,
  ).toBe('AA5: "42"');
  for (const range of ['A3:A1', 'C1:B1', 'A0', 'XFE1', 'B2:', 'A1:XFD10', 'A1:Z0', 'B1:A1:'])
    expect(() => tableExcerpt(range, 'a,b')).toThrow();
  expect(() => tableExcerpt('B1', '"no,ok')).toThrow(/引号/);
});
it('accepts changes individually and inserts at the close of the selected section, keeping Markdown intact', async () => {
  const { appendAtHeading, reviewChanges, mergeChanges, publicationChecks } =
    await import('../apps/web/components/ai/assistant-writing');
  const before = '旧一\n旧二\n\n引用 [[原文]]\n',
    after = '新一\n新二\n\n不带链接\n';
  const changes = reviewChanges(before, after);
  expect(mergeChanges(changes, [])).toBe(before);
  expect(mergeChanges(changes, [2])).toBe('旧一\n新二\n\n引用 [[原文]]\n');
  expect(mergeChanges(changes, [1, 2, 3])).toBe(after);
  expect(changes.at(-1)?.guarded).toBe(true);
  expect(reviewChanges('---\na: 1\n---', 'a')[0].guarded).toBe(true);
  const outline = [
    { line: 1, title: 'A', level: 1 },
    { line: 3, title: 'B', level: 2 },
    { line: 5, title: 'C', level: 1 },
  ];
  const body = '# A\n\n## B\n原文\n# C';
  const result = appendAtHeading(body, outline, 0, '补充')!;
  expect(result.text).toBe('# A\n\n## B\n原文\n\n补充\n\n# C');
  expect(result.text.indexOf('补充')).toBe(result.anchor);
  expect(appendAtHeading(body, outline, 7, '补充')).toBeUndefined();
  expect(publicationChecks('[[链接]]\n密钥：请删除')).toHaveLength(2);
});

it('uses calendar dates and clips settled focus intervals without sending private, unlinked or cancelled details', async () => {
  const { reportDates } = await import('../shared/assistant-study');
  const { focusReport } = await import('../apps/server/ai/focus');
  const { default: Database } = await import('better-sqlite3');
  const monday = new Date(2026, 2, 2, 20);
  expect(reportDates('week', monday)).toEqual({ first: '2026-03-02', last: '2026-03-02' });
  expect(reportDates('month', monday).first).toBe('2026-03-01');
  expect(reportDates('seven', monday).first).toBe('2026-02-24');
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE todo_entities(kind TEXT,id TEXT,data TEXT)');
    const add = (kind: string, id: string, data: object) =>
      db.prepare('INSERT INTO todo_entities VALUES(?,?,?)').run(kind, id, JSON.stringify(data));
    for (const id of ['safe', 'private']) {
      add('task', id, { title: id });
      add('occurrence', 'o' + id, { taskId: id });
      const base = {
        occurrenceId: 'o' + id,
        status: 'finished',
        mode: 'pomodoro',
        correctedMinutes: null,
        note: '不要传我',
        segments: [{ start: '2026-03-01T23:50:00Z', end: '2026-03-02T00:15:00Z' }],
      };
      add('focusSession', 's' + id, base);
      add('focusSession', 'no' + id, { ...base, status: 'cancelled' });
    }
    const period = reportDates('today', monday);
    expect(focusReport(db, period, 'UTC', (s) => !s?.includes('private'))).toBe(
      '已结束专注时长合计 15 分钟',
    );
    expect(focusReport(db, period, 'UTC', () => true, ['osafe'])).toBe(
      '已结束专注时长合计 15 分钟',
    );
    expect(focusReport(db, period, 'UTC', () => true, [])).toBe('');
  } finally {
    db.close();
  }
});
it('applies custom review windows to modified notes and rejects invalid or out-of-scope date choices', async () => {
  const { post, req, fixture, headers } = await sampleApp();
  const { utimesSync } = await import('node:fs');
  const target = (
    await fixture.app.inject({
      url: '/api/notes',
      method: 'POST',
      headers,
      payload: { fileName: '回顾.md', folderPath: '00-Inbox', content: '区间内的记录' },
    })
  ).json();
  const past = new Date(2023, 1, 15, 12);
  utimesSync(join(fixture.knowledgeRoot, target.relativePath), past, past);
  const input = {
    ...req,
    materials: [],
    scope: 'library',
    job: 'weekly',
    includeTasks: true,
    includeFocus: true,
    report: { first: '2023-02-15', last: '2023-02-16' },
  };
  const selected = await post('preview', input);
  expect(selected.statusCode, selected.body.slice(0, 250)).toBe(200);
  expect(selected.body).toContain('区间内的记录');
  expect(
    (await post('preview', { ...input, report: { first: '2023-02-14', last: '2023-02-14' } })).body,
  ).not.toContain('区间内的记录');
  expect((await post('preview', { ...input, job: 'ask' })).statusCode).toBe(400);
  expect(
    (await post('preview', { ...input, report: { first: '2024-12-01', last: '2023-12-31' } }))
      .statusCode,
  ).toBe(400);
});

it('invalidates a synthesis after one of the original memories is removed', async () => {
  const { post, get, req, fake } = await sampleApp();
  const { scope } = (await get('memories')).json();
  const item = {
    title: '讲解',
    text: '保留摘要',
    kind: 'personal',
    target: '',
    enabled: true,
    localOnly: false,
    source: '手动',
    expires: '',
  };
  const added = await post('memories', { action: 'create', scope, item });
  const { id, revision } = added.json().items[0];
  const original = (
    await post('preview', {
      ...req,
      memories: [{ id, revision }],
      research: { steps: ['一', '二'] },
    })
  ).json();
  const result = await post('answer', { id: original.id, approvedCalls: 2, selected: [1, 3] });
  const { conversation } = JSON.parse(result.body.trim().split('\n').at(-1)!);
  const input = { ...req, conversation, compare: original.id, summarize: true };
  const summary = (await post('preview', input)).json();
  expect(summary.sources.map((s: any) => s.kind)).toEqual(['material', 'history']);
  await post('memories', { action: 'delete', scope, id, revision });
  expect((await post('answer', { id: summary.id, selected: [1, 2] })).statusCode).toBe(409);
  expect((await post('preview', input)).statusCode).toBe(409);
  expect(fake).toHaveBeenCalledTimes(2);
});

it('rechecks notes used by the selected synthesis even when their raw text is not selected a second time', async () => {
  const { post, req, fixture, headers, fake } = await sampleApp();
  const notes = [];
  for (const title of ['来源一', '来源二']) {
    const note = await fixture.app.inject({
      url: '/api/notes',
      method: 'POST',
      headers,
      payload: { fileName: title + '.md', folderPath: '00-Inbox', content: title + ' 的证据' },
    });
    notes.push(note.json());
  }
  const peek = (
    await post('preview', {
      ...req,
      scope: 'picked',
      materials: [],
      noteIds: notes.map((n) => n.id),
      research: { steps: ['第一处', '第二处'] },
    })
  ).json();
  const sent = await post('answer', { id: peek.id, selected: [1, 2], approvedCalls: 2 });
  const { conversation } = JSON.parse(sent.body.trim().split('\n').at(-1)!);
  const summary = (
    await post('preview', { ...req, conversation, compare: peek.id, summarize: true })
  ).json();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(
    join(fixture.knowledgeRoot, notes.find((n) => n.id === summary.sources[1].noteId).relativePath),
    '已变化的原文',
  );
  const blocked = await post('answer', { id: summary.id, selected: [1, 3] });
  expect(blocked.statusCode, blocked.body.slice(0, 120)).toBe(409);
  expect(fake).toHaveBeenCalledTimes(2);
});

it('keeps ordinary recovery scoped for 24 h without making a second call and drops it on deletion', async () => {
  const { post, get, req, fake, fixture, headers } = await sampleApp();
  const p = (await post('preview', req)).json();
  const result = await post('answer', { id: p.id, selected: [1], background: true });
  const { conversation, done } = JSON.parse(result.body.trim().split('\n').at(-1)!);
  const read = await get('answer/' + p.id);
  expect(read.json()).toMatchObject({ state: 'done', conversation, turn: { id: done.id } });
  const { default: Database } = await import('better-sqlite3');
  const { answerRecovery } = await import('../apps/server/ai/answer-recovery');
  const db = new Database(join(fixture.dataRoot, 'app.sqlite'));
  try {
    const { owner } = db.prepare('SELECT owner FROM ai_threads WHERE id=?').get(conversation) as {
      owner: string;
    };
    const scope = db
      .prepare('SELECT scope FROM ai_thread_libraries WHERE thread=?')
      .pluck()
      .get(conversation);
    expect(db.prepare('SELECT scope FROM ai_answer_jobs WHERE id=?').pluck().get(p.id)).toBe(scope);
    const other = answerRecovery(db, () => 'different');
    expect(other.read(owner, p.id)).toBeUndefined();
    const ctl = new AbortController(),
      job = other.start(owner, crypto.randomUUID(), ctl);
    const current = db
      .prepare("SELECT id FROM ai_answer_jobs WHERE state='running'")
      .pluck()
      .get() as string;
    job.packet({ delta: '仅保留在内存' });
    expect(other.read(owner, current)).toMatchObject({ state: 'running', text: '仅保留在内存' });
    expect(answerRecovery(db, () => 'different').read(owner, current)?.state).toBe('incomplete');
    other.cancel(owner, current);
    expect(ctl.signal.aborted).toBe(true);
    job.finish();
  } finally {
    db.close();
  }
  expect(fake).toHaveBeenCalledOnce();
  await fixture.app.inject({
    method: 'DELETE',
    url: '/api/ai/conversations/' + conversation,
    headers,
  });
  expect((await get('answer/' + p.id)).statusCode).toBe(410);
});
it('keeps opt-in originals outside the library, rejects other conversations, handles duplicates, deletion and expiry', async () => {
  const { post, get, req, fixture, headers } = await sampleApp();
  const create = async () => {
    const p = (await post('preview', req)).json();
    return JSON.parse(
      (await post('answer', { id: p.id, selected: [1] })).body.trim().split('\n').at(-1)!,
    ).conversation;
  };
  const id = await create(),
    other = await create(),
    path = 'conversations/' + id + '/files';
  const upload = (name: string, text: string) =>
    fixture.app.inject({
      method: 'POST',
      url: '/api/ai/' + path + '?page=1',
      headers: { ...headers, 'content-type': 'multipart/form-data; boundary=testing' },
      payload:
        '--testing\r\nContent-Disposition: form-data; name="file"; filename="' +
        name +
        '"\r\nContent-Type: text/plain\r\n\r\n' +
        text +
        '\r\n--testing--\r\n',
    });
  const text = 'private temporary original';
  expect((await upload('invalid.png', text)).statusCode).toBe(400);
  expect((await upload('invalid.zip', text)).statusCode).toBe(400);
  const result = await upload('copy.md', text);
  expect(result.statusCode, result.body).toBe(200);
  const record = result.json();
  const usingFile = {
    ...req,
    conversation: id,
    materials: [{ title: 'copy.md', text, retained: record.id }],
  };
  const prepared = await post('preview', usingFile);
  expect(prepared.statusCode, prepared.body.slice(0, 120)).toBe(200);
  expect((await post('preview', { ...usingFile, conversation: other })).statusCode).toBe(410);
  expect((await upload('again.md', text)).json().id).toBe(record.id);
  expect((await get(path)).json()).toHaveLength(1);
  expect(record.expires - Date.now()).toBeGreaterThan(86300000);
  expect((await get(path + '/' + record.id)).body).toBe(text);
  expect((await get('conversations/' + other + '/files/' + record.id)).statusCode).toBe(410);
  expect((await get('conversations/' + id)).body).not.toContain(text);
  expect(readdirSync(fixture.knowledgeRoot, { recursive: true }).join('|')).not.toContain(
    'copy.md',
  );
  expect(
    (
      await fixture.app.inject({
        method: 'DELETE',
        url: '/api/ai/' + path + '/' + record.id,
        headers,
      })
    ).statusCode,
  ).toBe(200);
  expect((await get(path + '/' + record.id)).statusCode).toBe(410);
  expect((await post('answer', { id: prepared.json().id, selected: [1] })).statusCode).toBe(410);
  const expiring = (await upload('expire.md', text)).json();
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(join(fixture.dataRoot, 'app.sqlite'));
  db.prepare('UPDATE ai_session_files SET expires=0 WHERE id=?').run(expiring.id);
  db.close();
  expect((await get(path + '/' + expiring.id)).statusCode).toBe(410);
  await fixture.app.inject({ method: 'DELETE', url: '/api/ai/conversations/' + id, headers });
  expect(readdirSync(join(fixture.dataRoot, 'assistant-temporary'))).toEqual([]);
});
it('links review cards and actions to saved turns and uses conflict checks for independent clients', async () => {
  const { post, get, req, fixture, headers } = await sampleApp();
  const p = (await post('preview', req)).json();
  const { conversation, done } = JSON.parse(
    (await post('answer', { id: p.id, selected: [1] })).body.trim().split('\n').at(-1)!,
  );
  const ref = { thread: conversation, turnId: done.id };
  const card = {
    ...ref,
    revision: 0,
    question: '排队的影响？',
    detail: '注意基准时间',
    mastered: false,
    due: '2000-01-01',
  };
  expect((await post('cards', { ...card, thread: crypto.randomUUID() })).statusCode).toBe(404);
  expect((await post('cards', card)).json().items[0]).toMatchObject({
    ...ref,
    revision: 1,
    mastered: false,
    seq: 1,
  });
  expect((await post('cards', card)).statusCode).toBe(409);
  expect((await get('alerts')).json()).toMatchObject([
    { thread: conversation, question: card.question },
  ]);
  expect((await post('cards', { ...card, revision: 1, mastered: true })).statusCode).toBe(200);
  expect((await get('alerts')).json()).toEqual([]);
  const event = {
    ...ref,
    kind: 'note',
    label: '创建笔记',
    state: 'done',
    requestId: crypto.randomUUID(),
  };
  expect((await post('activity', event)).statusCode).toBe(200);
  await post('activity', { ...event, state: 'check' });
  const activity = await get('activity');
  expect(activity.statusCode, activity.body).toBe(200);
  expect(activity.json().items).toMatchObject([{ ...event }]);
  const url = '/api/ai/positions/media-' + 'a'.repeat(64);
  const put = (revision: number) =>
    fixture.app.inject({
      method: 'PUT',
      url,
      headers,
      payload: { offset: 31, stamps: [9, 21], revision },
    });
  expect((await put(0)).json().revision).toBe(1);
  expect((await put(0)).statusCode).toBe(409);
  expect((await fixture.app.inject({ method: 'GET', url, headers })).json()).toMatchObject({
    offset: 31,
    stamps: [9, 21],
  });
  expect((await get('positions/voice-' + crypto.randomUUID())).statusCode).toBe(404);
  await fixture.app.inject({
    method: 'DELETE',
    url: '/api/ai/conversations/' + conversation,
    headers,
  });
  expect((await get('activity')).json().items).toEqual([]);
  expect((await get('cards')).json().items).toEqual([]);
});

it('reports search coverage, prioritizes a chosen original passage and rejects a stale revision', async () => {
  const { req, post, fixture, headers, fake } = await sampleApp();
  const content = Array.from(
    { length: 16 },
    (_, i) =>
      '## 片段 ' +
      (i + 1) +
      '\n' +
      (i === 0 ? '排队耗时对照' : '普通段落') +
      'x'.repeat(2500) +
      '\n\n',
  ).join('');
  const page = await fixture.app.inject({
    url: '/api/notes',
    method: 'POST',
    headers,
    payload: { fileName: '分段对照.md', folderPath: '00-Inbox', content },
  });
  const input = {
    ...req,
    scope: 'note',
    noteId: page.json().id,
    materials: [],
    question: '排队耗时对照',
  };
  const preview = (await post('preview', input)).json();
  const doc = preview.coverage[0];
  expect(doc.total).toBe(16);
  expect(doc.parts).toContain(1);
  expect(doc.parts).not.toContain(15);
  const passage = { id: doc.id, hash: doc.hash, part: 15 };
  const more = (await post('preview', { ...input, passage })).json();
  expect(more.sources[0].text).toContain('片段 15');
  expect(
    (await post('preview', { ...input, passage: { ...passage, hash: 'old' } })).statusCode,
  ).toBe(409);
  expect((await post('preview', { ...input, scope: 'library', passage })).statusCode).toBe(400);
  expect(fake).not.toHaveBeenCalled();
});
it('chooses only the requested execution period and excludes unselected private tasks and events', async () => {
  const { req, post, get, fixture, headers, fake } = await sampleApp();
  for (const title of ['选中的甲任务', '未选择乙任务']) {
    const response = await fixture.app.inject({
      method: 'POST',
      url: '/api/to-doo/commands',
      headers,
      payload: {
        requestId: crypto.randomUUID(),
        action: 'create_task',
        payload: { title, estimateMinutes: 20 },
      },
    });
    expect(response.statusCode).toBe(200);
  }
  const data = (
    await fixture.app.inject({ url: '/api/to-doo/state?kinds=task,occurrence&limit=1000', headers })
  ).json();
  const task = data.tasks.find((v: any) => v.title === '选中的甲任务');
  const occurrence = data.occurrences.find((v: any) => v.taskId === task.id);
  const input = {
    ...req,
    materials: [],
    scope: 'none',
    taskPicks: [occurrence.id],
    includeTasks: true,
  };
  const preview = await post('preview', input);
  expect(preview.statusCode, preview.body.slice(0, 100)).toBe(200);
  expect(preview.json().sources).toMatchObject([
    { kind: 'tasks', taskId: task.id, occurrenceId: occurrence.id },
  ]);
  expect(preview.body).not.toContain('未选择乙任务');
  expect((await post('preview', { ...input, includeTasks: false })).statusCode).toBe(400);
  const result = await post('answer', { id: preview.json().id, selected: [1] });
  const { conversation } = JSON.parse(result.body.trim().split('\n').at(-1)!);
  expect(fake.mock.calls[0][1].body).not.toContain('未选择乙任务');
  expect((await get('conversations/' + conversation)).json().turns[0].sources[0].occurrenceId).toBe(
    occurrence.id,
  );
  expect((await post('conversations/' + conversation + '/archive', {})).statusCode).toBe(200);
});

it('accepts a single parent level from an approved task request and rejects cyclic or forward references', async () => {
  const { post, req, fake } = await sampleApp();
  const ask = async (parent: number) => {
    const content = JSON.stringify({
      tasks: [
        { title: '整理讲义', source: 1 },
        { title: '列出概念', source: 1, parent },
      ],
    });
    fake.mockImplementationOnce(
      async () =>
        new Response(
          'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n',
        ),
    );
    const p = (await post('preview', { ...req, job: 'tasks', question: '请拆分为子任务' })).json();
    const result = await post('answer', { id: p.id, selected: [1] });
    return JSON.parse(result.body.trim().split('\n').at(-1)!).done;
  };
  const valid = await ask(1);
  expect(valid.tasks[1]).toMatchObject({ parentSlot: 0, title: '列出概念', source: 1 });
  const invalid = await ask(2);
  expect(invalid.tasks).toEqual([]);
  expect(invalid.warning).toContain('格式');
});

it('ranks the expected study passage across short Chinese queries when hybrid search is unavailable', async () => {
  const { fixture, headers, req, fake } = await sampleApp();
  const { randomUUID } = await import('node:crypto');
  const cases = [
    [
      '处理器调度',
      '周转时间等于完成时刻减去到达时刻。响应时间只计算到第一次响应。',
      '周转时间怎么计算？',
    ],
    [
      '并行加速',
      '固定的串行部分限制加速比。阿姆达尔定律讨论系统整体加速的上限。',
      '阿姆达尔定律为什么有上限？',
    ],
    [
      '缓存策略',
      '最近最少使用算法会移除上次访问距现在最久的页面。',
      '最近最少使用如何选择淘汰页面？',
    ],
    [
      '线程管理',
      '条件变量的唤醒只让线程进入就绪状态，还需要重新参与处理器调度。',
      '为什么线程唤醒后还要调度？',
    ],
    ['磁盘服务', '磁盘队列等待时间长时要检查存储请求排队情况。', '磁盘队列等待时间长怎么办？'],
    [
      '资源互斥',
      '死锁的必要条件包含循环等待、互斥、占有并等待、不可抢占。',
      '死锁有哪些必要条件？',
    ],
  ];

  for (const [name, body] of [
    ...cases,
    ['进程切换', '切换处理器时要重新载入程序上下文，这个过程也消耗时间。'],
    ['文件系统', '某些操作需要等待文件系统写入磁盘，但不能推断请求已经完成。'],
  ]) {
    const n = await fixture.app.inject({
      url: '/api/notes',
      method: 'POST',
      headers,
      payload: {
        fileName: name + '.md',
        folderPath: '00-Inbox',
        content: '# ' + name + '\n\n' + body,
        requestId: randomUUID(),
      },
    });
    expect(n.statusCode).toBe(201);
  }
  for (const [target, body, question] of cases) {
    const result = await fixture.app.inject({
      url: '/api/ai/preview',
      method: 'POST',
      headers,
      payload: {
        ...req,
        materials: [],
        question,
        job: 'ask',
        scope: 'library',
        temporary: false,
        includeMemory: false,
        includeHistory: false,
        includeTasks: false,
      },
    });
    expect(result.statusCode).toBe(200);
    const sources = result.json().sources;
    const rank = sources.findIndex((s: any) => s.text.includes(body)) + 1;
    expect(rank, question).toBe(1);
  }

  expect(fake).not.toHaveBeenCalled();
});
