import { readFileSync } from 'node:fs';
import { compileScript, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import ts from 'typescript';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { ApiError } from '../apps/web/api';
import * as mediaKinds from '../apps/web/studio/media-kinds';
import * as publications from '../apps/web/studio/publication-catalog';
import { sha256Hex } from '../shared/sha256';

const api = vi.fn();
const open = vi.fn();
let close: (() => void) | undefined;
const scripts = new Map<string, string>();
function mount(name: 'Media' | 'LibraryReview', props: Record<string, string> = {}) {
  if (!scripts.has(name)) {
    const path = new URL('../apps/web/studio/' + name + '.vue', import.meta.url);
    const parsed = parse(readFileSync(path, 'utf8'));
    const source = compileScript(parsed.descriptor, { id: 'test-' + name }).content;
    scripts.set(
      name,
      ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    );
  }
  const mock: { exports: any } = { exports: {} };
  new Function('require', 'module', 'exports', scripts.get(name)!)(
    (id: string) => {
      if (id === 'vue') return Vue;
      if (id === '../components/PageState.vue' || id === './OfficeAuditDetails.vue')
        return { default: {} };
      if (id === './media-kinds') return mediaKinds;
      if (id === './publication-catalog') return publications;
      if (id === '../api') return { api, ApiError };
      if (id === '../../../shared/sha256') return { sha256Hex };
      if (id === './mini') return { uuid: () => crypto.randomUUID(), download: vi.fn() };
      if (id === '../diagrams/operation-previews')
        return { withOperationPreviews: (work: () => Promise<unknown>) => work() };
      if (id === './sync' || id === '../mcp-permissions') return {};
      throw Error('Unexpected dependency ' + id);
    },
    mock,
    mock.exports,
  );
  const component = mock.exports.default;
  const original = component.setup;
  let state: any;
  component.setup = (props: any, ctx: any) => {
    state = original(props, ctx);
    return state;
  };
  component.render = () => null;
  const renderer = Vue.createRenderer<any, any>({
    insert() {},
    remove() {},
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    setText() {},
    setElementText() {},
    parentNode: () => null,
    nextSibling: () => null,
    patchProp() {},
  });
  const app = renderer.createApp(component, {
    entries: [],
    scope: 'test-owner',
    onOpen: open,
    ...props,
  });
  const exposed = app.mount({}) as unknown as {
    requestLeave: () => boolean;
    hasUnsavedChanges: () => boolean;
  };
  close = () => app.unmount();
  return { state, exposed };
}
function gate<T>() {
  let resolve!: (data: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const files = ['first.txt', 'second.txt'].map((name, i) => ({
  path: '00-Inbox/' + name,
  size: i + 1,
  date: '2026-01-01T00:00:00.000Z',
  hash: String(i + 1).repeat(64),
  refs: [],
}));
async function review() {
  const app = mount('LibraryReview');
  await vi.waitFor(() => expect(app.state.busy.value).toBe(false));
  app.state.report.value = { files, issues: [], partial: false, scanned: files.length };
  app.state.checked.value = files.map((f) => f.path);
  app.state.destination.value = '40-Resources';
  app.state.prefix.value = 'checked-';
  return app;
}
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('confirm', () => true);
  api.mockReset().mockImplementation(async (url: string) => {
    if (url === '/api/ai/settings') return { connections: [], preferences: { privateFolders: [] } };
    if (url === '/api/resource-sites') return { items: [] };
    if (url === '/api/library-files/audit')
      return { files, issues: [], partial: false, scanned: 2 };
    return {};
  });
  open.mockReset();
});
afterEach(() => {
  close?.();
  close = undefined;
  vi.unstubAllGlobals();
});
it.each(['文件检查', '同步设置'])(
  'opens %s without requesting publication or AI permissions',
  (section) => {
    const { state } = mount('LibraryReview', { section });
    expect(state.category.value).toBe(section);
    expect(api).not.toHaveBeenCalled();
  },
);
it('keeps independent publication statuses when one of the summary sources fails', async () => {
  api.mockImplementation(async (url: string) => {
    if (url === '/api/blog?limit=100') throw Error('离线');
    if (url === '/api/studio/shares') return [{ id: 'a' }];
    if (url === '/api/studio/apps?overview=1')
      return { items: [{ published: true }, { published: false }] };
    return { items: [] };
  });
  const { state } = mount('LibraryReview', { section: '公开范围' });
  await vi.waitFor(() => expect(state.busy.value).toBe(false));
  expect(state.failures.value).toEqual(['博客']);
  expect(state.publications.value).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ target: 'shares', status: '1 篇有效' }),
      expect.objectContaining({ target: 'light-apps', status: '1 个公开' }),
    ]),
  );
  expect(api).toHaveBeenCalledTimes(5);
});
it.each([
  ['reading', ['media', 'book'], new File(['picture'], 'image.png', { type: 'image/png' })],
  ['ocr', ['image'], new File(['sound'], 'voice.mp3', { type: 'audio/mpeg' })],
] as const)(
  'scopes %s inputs and rejects incompatible files without clearing a draft',
  async (mode, kinds, file) => {
    const { state } = mount('Media', { mode });
    expect(state.choices.value.map((item: { kind: string }) => item.kind)).toEqual(kinds);
    state.text.value = '摘录';
    await state.choose({ target: { files: [file] } });
    expect(state.text.value).toBe('摘录');
    expect(api).not.toHaveBeenCalled();
  },
);
it('holds incoming OCR for review if the owner typed while recognition was pending', async () => {
  const { state, exposed } = mount('Media');
  const image = { width: 400, height: 300, close: vi.fn() };
  vi.stubGlobal('createImageBitmap', async () => image);
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toDataURL: () => 'data:image/png;base64,AA==',
    }),
  });
  const wait = gate<{ text: string }>();
  api.mockReturnValueOnce(wait.promise);
  const request = state.choose({
    target: { files: [new File(['picture'], 'image.png', { type: 'image/png' })] },
  });
  await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
  expect(exposed.requestLeave()).toBe(false);
  state.text.value = '手工输入';
  wait.resolve({ text: '识别文字' });
  await request;
  expect(state.text.value).toBe('手工输入');
  expect(state.recognition.value).toBe('识别文字');
  expect(image.close).toHaveBeenCalled();
  await state.save();
  expect(api).toHaveBeenCalledTimes(1);
  state.appendRecognition();
  expect(state.text.value).toBe('手工输入\n\n识别文字');
  expect(state.recognition.value).toBe('');
});
it('uses the same pending media request after a lost response and retains any newer edits', async () => {
  const { state, exposed } = mount('Media');
  state.title.value = '会议';
  state.text.value = '准备提交';
  api.mockRejectedValueOnce(new TypeError('disconnect'));
  await state.save();
  expect(exposed.hasUnsavedChanges()).toBe(true);
  const original = api.mock.calls[0][2];
  expect(original.content).toBe('准备提交');
  state.text.value = '准备提交\n继续输入';
  state.title.value = '新名称';
  api.mockResolvedValueOnce({ id: 'original', content: original.content });
  await state.save();
  expect(api.mock.calls[1][2]).toEqual(original);
  expect(open).not.toHaveBeenCalled();
  expect(state.pending.value).toBeUndefined();
  expect(state.text.value).toBe('准备提交\n继续输入');
  expect(state.lastSaved.value.id).toBe('original');
  api.mockResolvedValueOnce({ id: 'next', content: state.text.value });
  await state.save();
  expect(api.mock.calls[2][2].requestId).not.toBe(original.requestId);
  expect(state.text.value).toBe('');
  expect(open).toHaveBeenCalledWith('next');
  expect(exposed.hasUnsavedChanges()).toBe(false);
});
it('does not clear slow-save edits or navigate away after the component has closed', async () => {
  const { state } = mount('Media');
  state.title.value = '音频';
  state.text.value = '先保存';
  const wait = gate<{ id: string; content: string }>();
  api.mockReturnValueOnce(wait.promise);
  const first = state.save();
  await state.save();
  expect(api).toHaveBeenCalledTimes(1);
  state.text.value += '后补文字';
  wait.resolve({ id: 'a', content: '先保存' });
  await first;
  expect(state.text.value).toBe('先保存后补文字');
  expect(open).not.toHaveBeenCalled();
  const late = gate<{ id: string; content: string }>();
  api.mockReturnValueOnce(late.promise);
  const leaving = state.save();
  close?.();
  close = undefined;
  late.resolve({ id: 'b', content: state.text.value });
  await leaving;
  expect(open).not.toHaveBeenCalled();
});
it('freezes all approved paths, screen identity and input versions even if the controls are changed mid-batch', async () => {
  const { state, exposed } = await review();
  const wait = gate<object>();
  api.mockReturnValueOnce(wait.promise);
  const moving = state.run(() => state.batch('move'));
  expect(exposed.requestLeave()).toBe(false);
  state.destination.value = '不应使用';
  state.prefix.value = '其他-';
  state.checked.value = [];
  wait.resolve({});
  await moving;
  const posts = api.mock.calls
    .filter(([url]) => url === '/api/library-files/move')
    .map(([, , body]) => body);
  expect(posts).toHaveLength(2);
  expect(posts[1]).toMatchObject({
    path: files[1].path,
    folder: '40-Resources',
    name: 'checked-second.txt',
    scope: 'test-owner',
    hash: files[1].hash,
    expectedSize: 2,
    expectedDate: files[1].date,
    updateReferences: true,
  });
  expect(posts[0].requestId).not.toEqual(posts[1].requestId);
  expect(exposed.hasUnsavedChanges()).toBe(false);
});
it('keeps an uncertain receipt for an exact retry, excludes confirmed refusals and never processes hidden selections', async () => {
  const { state, exposed } = await review();
  state.q.value = 'first';
  await state.run(() => state.batch('cleanup'));
  expect(state.error.value).toContain('筛选');
  expect(api.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(0);
  state.q.value = '';
  api
    .mockRejectedValueOnce(new Error('no response'))
    .mockRejectedValueOnce(new ApiError(409, { code: 'LIBRARY_FILE_LINKED', error: '仍有关联' }));
  await state.run(() => state.batch('cleanup'));
  expect(state.pending.value).toHaveLength(1);
  expect(exposed.hasUnsavedChanges()).toBe(true);
  expect(state.result.value[1]).toContain('仍有关联');
  await state.run(state.retryBatch);
  const calls = api.mock.calls.filter(([url]) => url === '/api/library-files/cleanup');
  expect(calls).toHaveLength(3);
  expect(calls[2][2]).toEqual(calls[0][2]);
  expect(exposed.hasUnsavedChanges()).toBe(false);
});
it('stops issuing writes after the application unmounts', async () => {
  const { state } = await review();
  const wait = gate<object>();
  api.mockReturnValueOnce(wait.promise);
  const moving = state.run(() => state.batch('move'));
  close?.();
  close = undefined;
  wait.resolve({});
  await moving;
  expect(api.mock.calls.filter(([url]) => url === '/api/library-files/move')).toHaveLength(1);
});

it('loads a selected library image with attribution and never contacts transcription', async () => {
  const file = { id: 'test', path: '00-Inbox/日期 (示例).png', name: '日期 (示例).png' };
  const { state } = mount('Media', { mode: 'ocr' });
  const fetch = vi.fn().mockResolvedValue(new Response(new Blob(['bytes'], { type: 'image/png' })));
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('createImageBitmap', async () => ({ width: 24, height: 24, close: vi.fn() }));
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toDataURL: () => 'data:image/png;base64,AA==',
    }),
  });
  api.mockResolvedValue({ text: '可核对文字' });
  await state.loadLibrary(file);
  expect(fetch.mock.calls[0][0]).toContain('/api/library-files/download?');
  expect(api.mock.calls.map(([url]) => url)).toEqual(['/api/studio/ocr']);
  expect(state.attributed.value).toContain('可核对文字');
  expect(state.attributed.value).toContain('%28');
  expect(state.attributed.value).toContain('.png)');
});
it('links current original paths across independently public channels and shows expiring access', () => {
  const now = Date.now();
  const entries = [{ id: 'n', type: 'note' as const, path: '资料/原笔记.md', name: '原笔记.md' }];
  const rows = publications.publicationRows(
    {
      entries,
      shares: [{ id: 'n', permission: 'edit', path: entries[0].path, expires: now + 5000 }],
      sites: [
        {
          id: 's',
          title: '站',
          enabled: true,
          articles: 1,
          nextExpiry: null,
          needsApproval: false,
          pages: [{ id: 'a', sourceNoteId: 'n', title: '副本', section: '简介', end: null }],
        },
      ],
      blog: {
        settings: { enabled: true },
        posts: [{ id: 'p', title: '博客文章', sourceNoteId: 'n', state: 'published' }],
      } as any,
      forms: [{ id: 'f', title: '报名', changed: false, published: true }],
    },
    now,
  );
  expect(rows.filter((item) => item.sourceNoteId === 'n')).toHaveLength(3);
  expect(rows.find((item) => item.target === 'sites')?.source).toContain('资料/原笔记.md');
  expect(rows.filter((r) => publications.expiring(r, now))).toHaveLength(1);
  expect(rows.filter((r) => r.editable)).toHaveLength(1);
});
