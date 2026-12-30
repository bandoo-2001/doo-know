import { readFileSync } from 'node:fs';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as memory from '../apps/web/studio/page-memory';
import * as integrity from '../shared/studio-integrity';
import * as browser from '../apps/web/studio/browser';
import { ApiError } from '../apps/web/api';
import { emptyStudio } from '../shared/studio';

const api = vi.fn(),
  confirm = vi.fn(),
  emit = vi.fn();
const base = { scope: 'scope', id: 'item', token: 'start' };
const context = {
  base,
  entry: {
    id: 'item',
    source: 'file-name',
    name: '文档',
    progress: 25,
    page: 250,
    pages: 1000,
    sourceVersion: 'v1',
    quotes: [],
  },
};
const scripts = new Map<string, string>();
let close: (() => void) | undefined;
function compile(file: string) {
  if (!scripts.has(file)) {
    const { descriptor } = parse(
      readFileSync(new URL('../apps/web/' + file + '.vue', import.meta.url), 'utf8'),
    );
    const script = compileScript(descriptor, { id: file });
    const template = compileTemplate({
      id: file,
      filename: file + '.vue',
      source: descriptor.template!.content,
      compilerOptions: { isTS: true, bindingMetadata: script.bindings },
    });
    expect(template.errors).toEqual([]);
    scripts.set(
      file,
      ts.transpileModule(script.content, {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText,
    );
  }
  return scripts.get(file)!;
}
async function mount(file: string, props: Record<string, unknown>) {
  const mod: { exports: any } = { exports: {} };
  const modules: Record<string, unknown> = {
    vue: Vue,
    '../components/PageState.vue': { default: { render: () => null } },
    './QuoteLibrary.vue': { default: { render: () => null } },
    './page-memory': memory,
    '../../../shared/studio-integrity': integrity,
    './browser': browser,
    '../api': { api, ApiError },
  };
  new Function('require', 'module', 'exports', compile(file))(
    (id: string) => {
      if (!(id in modules)) throw Error(id);
      return modules[id];
    },
    mod,
    mod.exports,
  );
  const component = mod.exports.default,
    setup = component.setup;
  let state: any;
  component.setup = (input: unknown, ctx: Record<string, unknown>) => {
    state = setup(input, { ...ctx, emit });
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
  const app = renderer.createApp(component, props);
  app.mount({});
  close = () => app.unmount();
  await Vue.nextTick();
  await Vue.nextTick();
  return state;
}
beforeEach(() => {
  api.mockReset().mockResolvedValue(context);
  emit.mockReset();
  vi.stubGlobal('confirm', confirm.mockReset().mockReturnValue(false));
  vi.stubGlobal('prompt', () => '个人批注');
  vi.stubGlobal('window', { getSelection: () => null });
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  close?.();
  close = undefined;
  vi.unstubAllGlobals();
});

const note = { type: 'note', id: 'n', path: '笔记.md', name: '笔记', updatedAt: 'v1' };
const pdf = {
  type: 'office',
  id: 'file-name',
  path: '资料.pdf',
  name: '资料',
  fileType: 'pdf',
  updatedAt: 'v2',
};
async function shelf() {
  const data = Vue.reactive(emptyStudio());
  const state = await mount('studio/Reading', {
    data,
    entries: [
      note,
      pdf,
      { ...pdf, id: 'file-doc', fileType: 'docx' },
      { type: 'file', id: 'asset' },
    ],
  });
  return { data, state };
}
it('opens office originals at their exact saved page and keeps unfinished quotes when switching or filtering', async () => {
  const { state, data } = await shelf();
  expect(state.documents.value.map((x: any) => x.id)).toEqual(['n', 'file-name', 'file-doc']);
  for (const id of ['n', 'file-doc', 'file-name']) {
    state.source.value = id;
    state.add();
  }
  const [file, doc, md] = data.reading;
  expect(file.sourceVersion).toBe('v2');
  file.page = 193;
  file.pages = 700;
  state.visit(file);
  expect(emit).toHaveBeenCalledWith('file', 'file-name', 193);
  state.visit(doc);
  expect(emit).toHaveBeenCalledWith('file', 'file-doc', undefined);
  state.visit(md, 14);
  expect(emit).toHaveBeenCalledWith('open', 'n', 14);
  state.editQuote(file);
  state.text.value = '保留未提交的文字';
  state.comment.value = '我的说明';
  state.line.value = 193;
  state.editQuote(md);
  state.query.value = '不匹配结果';
  expect(state.visible.value[0].id).toBe(file.id);
  expect(state.text.value).toBe('保留未提交的文字');
  expect(state.requestLeave()).toBe(false);
  state.excerpt(file);
  expect(data.reading[0].quotes[0]).toMatchObject({
    line: 193,
    sourceVersion: 'v2',
    comment: '我的说明',
  });
  expect(state.hasUnsavedChanges()).toBe(false);
  expect(state.changed(file, 'v1')).toBe(true);
  expect(state.changed(file, 'v2')).toBe(false);
});
it('only opens safe web URLs, escapes text-fragment delimiters and sends no request when preparing a clipping', async () => {
  const { state, data } = await shelf();
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html,x',
    'https://owner:pass@site.invalid',
    'http://host.invalid/\nabc',
    'file:///secret',
  ]) {
    expect(state.webLink(bad)).toBeUndefined();
    expect(state.fragment(bad, '摘录')).toBeUndefined();
  }
  state.source.value = 'https://example.invalid/path?lang=zh#title:~:text=old';
  state.add();
  const item = data.reading[0];
  const excerpt = '中 文-,&text=另一段#test';
  const url = new URL(state.fragment(item.source, excerpt));
  expect(url.origin).toBe('https://example.invalid');
  expect(url.search).toBe('?lang=zh');
  expect(url.hash).toBe('#title:~:text=' + encodeURIComponent(excerpt).replaceAll('-', '%2D'));
  expect(state.fragment(item.source, '中文'.repeat(1000))).toContain(',');
  state.clip(item, { text: '![图](https://example.invalid/img)', comment: '个人说明' });
  expect(emit).toHaveBeenCalledWith(
    'clip',
    expect.objectContaining({
      sourceUrl: item.source,
      markdown: expect.stringContaining('个人说明'),
    }),
  );
  expect(emit.mock.calls.at(-1)?.[1].markdown).not.toContain('![');
  expect(api).not.toHaveBeenCalled();
});
it('retains the original source version and offset when only an annotation is edited', async () => {
  const { state, data } = await shelf();
  state.source.value = note.id;
  state.add();
  const item = data.reading[0];
  item.quotes.push({
    text: '原文',
    comment: '先前的批注',
    sourceVersion: 'old',
    start: 31,
    line: 4,
  });
  state.editQuote(item, 0);
  state.comment.value = '新批注';
  state.excerpt(item);
  expect(data.reading[0].quotes[0]).toEqual({
    text: '原文',
    comment: '新批注',
    sourceVersion: 'old',
    start: 31,
    line: 4,
  });
  expect(state.changed(item, data.reading[0].quotes[0].sourceVersion)).toBe(true);
});
async function selection(options: Record<string, unknown> = {}) {
  return mount('components/SelectionNotes', {
    title: '文档',
    source: 'file-name',
    page: 249,
    pages: 1000,
    sourceVersion: 'v1',
    ...options,
  });
}
it('loads the most recent exact PDF page on resume and refuses to overwrite a conflicting progress update', async () => {
  const state = await selection();
  const changed = { base: { ...base, token: 'new' }, entry: { ...context.entry, page: 252 } };
  api.mockResolvedValueOnce(changed);
  await state.resume();
  expect(emit).toHaveBeenCalledWith('resume', 252);
  api.mockRejectedValueOnce(new ApiError(409, { error: '最新位置' }));
  api.mockResolvedValueOnce({ ...changed, entry: { ...changed.entry, page: 254 } });
  await state.store(false);
  expect(state.entry.value.page).toBe(254);
  expect(state.message.value).toContain('已读取最新进度');
  const writes = api.mock.calls.filter((c) => c[1] === 'POST');
  expect(writes).toHaveLength(1);
  expect(writes[0][2]).toMatchObject({ page: 249, pages: 1000, progress: 25, base: changed.base });
});
it('keeps original selected text, offset, comment and page available for retry after a rejected write', async () => {
  const state = await selection();
  state.selection.value = '原文';
  state.offset.value = 71;
  state.line.value = 249;
  api.mockRejectedValueOnce(Error('无法联网'));
  await state.store(true);
  expect(state.hasUnsavedChanges()).toBe(true);
  expect(state.requestLeave()).toBe(false);
  const expected = { text: '原文', comment: '个人批注', line: 249, start: 71, sourceVersion: 'v1' };
  expect(state.pending.value.quote).toEqual(expected);
  api.mockResolvedValueOnce({
    ...context,
    preserved: true,
    entry: { ...context.entry, quotes: [expected] },
  });
  await state.submit(state.pending.value);
  expect(state.message.value).toContain('保留了另一端');
  expect(state.hasUnsavedChanges()).toBe(false);
  expect(api.mock.calls[1][2]).toEqual(api.mock.calls[2][2]);
});
it('warns about outdated content and only highlights unique matches or repeated text with a matching source offset', async () => {
  const highlights = new Map<string, Set<unknown>>();
  vi.stubGlobal('CSS', { highlights });
  vi.stubGlobal('NodeFilter', { SHOW_TEXT: 4 });
  vi.stubGlobal('Highlight', class extends Set {});
  vi.stubGlobal(
    'Range',
    class {
      setStart() {}
      setEnd() {}
    },
  );
  const content = '示例示例';
  Object.assign(document, {
    createTreeWalker() {
      let done = false;
      return {
        nextNode() {
          if (done) return null;
          done = true;
          return { data: content, length: content.length };
        },
      };
    },
  });
  const quote = { text: '示例', comment: '', line: 249, start: 2, sourceVersion: 'v1' };
  api.mockResolvedValue({
    ...context,
    entry: {
      ...context.entry,
      quotes: [quote, { ...quote, sourceVersion: 'old' }, { ...quote, text: '已不存在' }],
    },
  });
  const state = await selection({ target: {} });
  expect(state.sourceChanged.value).toBe(true);
  expect(state.markerMessage.value).toContain('2 条摘录未找到唯一匹配');
  expect(highlights.get('dooknow-annotation')?.size).toBe(1);
  expect(state.locate(content, quote)).toBe(2);
  expect(state.locate(content, { ...quote, sourceVersion: 'old' })).toBe(-1);
});
