import { readFileSync } from 'node:fs';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as portfolio from '../apps/web/studio/project-portfolio';
import { ApiError } from '../apps/web/api';
import * as browser from '../apps/web/studio/browser';
import * as agenda from '../apps/web/studio/project-agenda';
import * as ai from '../shared/ai-contracts';
import * as sites from '../shared/personal-sites';
import * as sha from '../shared/sha256';
import * as studio from '../shared/studio';
import * as memory from '../apps/web/studio/page-memory';
import * as knowledge from '../apps/web/studio/knowledge-map';
import * as diff from 'diff';
import * as integrity from '../shared/studio-integrity';

const api = vi.fn();
const confirm = vi.fn();
let close: (() => void) | undefined;
const components = new Map<string, string>();
function load(name: string) {
  if (!components.has(name)) {
    const { descriptor } = parse(
      readFileSync(new URL('../apps/web/studio/' + name + '.vue', import.meta.url), 'utf8'),
    );
    const script = compileScript(descriptor, { id: name });
    const template = compileTemplate({
      source: descriptor.template!.content,
      filename: name + '.vue',
      id: name,
      compilerOptions: { bindingMetadata: script.bindings, isTS: true },
    });
    expect(template.errors).toEqual([]);
    components.set(
      name,
      ts.transpileModule(script.content, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    );
  }
  const modules: Record<string, unknown> = {
    vue: Vue,
    '../components/Icon.vue': { default: { render: () => null } },
    '../api': { api, ApiError },
    '../components/PageState.vue': { default: { render: () => null } },
    './ProjectPrompt.vue': { default: { render: () => null } },
    './ProjectOverview.vue': { default: { render: () => null } },
    './QuoteLibrary.vue': { default: { render: () => null } },
    './project-portfolio': portfolio,
    './browser': browser,
    './project-agenda': agenda,
    '../../../shared/ai-contracts': ai,
    '../../../shared/personal-sites': sites,
    '../../../shared/studio': studio,
    './page-memory': memory,
    './knowledge-map': knowledge,
    diff,
    '../../../shared/studio-integrity': integrity,
    '../../../shared/sha256': sha,
  };
  const mod: { exports: any } = { exports: {} };
  new Function('require', 'module', 'exports', components.get(name)!)(
    (id: string) => {
      if (!(id in modules)) throw Error(id);
      return modules[id];
    },
    mod,
    mod.exports,
  );
  return mod.exports.default;
}
async function mount(name: string, props: Record<string, unknown>) {
  const component = load(name),
    setup = component.setup;
  let state: any;
  component.setup = (input: unknown, context: unknown) => {
    state = setup(input, context);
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
  const app = renderer.createApp({ render: () => Vue.h(component, { ...props }) });
  app.mount({});
  close = () => app.unmount();
  await Vue.nextTick();
  await Vue.nextTick();
  return state;
}
beforeEach(() => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('confirm', confirm.mockReset().mockReturnValue(false));
  api.mockReset();
});
afterEach(() => {
  close?.();
  close = undefined;
  vi.unstubAllGlobals();
});
it('restores projects and saved sites by ID without writing a new history entry', async () => {
  const projects = ['A', 'B'].map((name) => ({
    id: browser.uuid(),
    name,
    notes: [],
    tasks: name === 'B' ? ['1', '2', '3', '4'] : [],
    files: [],
    journal: [],
  }));
  const onSelect = vi.fn();
  const input = Vue.reactive({
    entries: [],
    data: { ...studio.emptyStudio(), projects },
    todo: {
      settings: { timeZone: 'UTC' },
      tasks: [
        { id: '1', listId: 'work' },
        { id: '2', listId: 'work' },
        { id: '3', listId: 'old' },
        { id: '4', listId: 'removed' },
        { id: '5', listId: 'home' },
      ],
      lists: [
        { id: 'work', name: '工作' },
        { id: 'home', name: '个人' },
        { id: 'old', archivedAt: '2026-01-01' },
        { id: 'removed', deletedAt: '2026-01-01' },
      ],
    },
    selected: projects[1].id,
    onSelect,
  });
  const state = await mount('Projects', input);
  expect(state.project.value.id).toBe(projects[1].id);
  expect(state.taskLists.value).toEqual([{ id: 'work', name: '工作' }]);
  input.selected = projects[0].id;
  await Vue.nextTick();
  expect(state.project.value.id).toBe(projects[0].id);
  expect(state.taskLists.value).toEqual([]);
  input.selected = browser.uuid();
  await Vue.nextTick();
  expect(state.unavailable.value).toBe(true);
  expect(onSelect).not.toHaveBeenCalled();
  close?.();
  const site = { id: browser.uuid(), title: '站点', pages: [] };
  const response = {
    items: [{ site }],
    directory: [site],
    domains: [],
    scope: 'test',
    mail: false,
  };
  api.mockResolvedValue(response);
  const saved = await mount('Sites', { entries: [], selected: site.id, onSelect });
  expect(api.mock.calls[0][0]).toBe('/api/studio/sites?selected=' + site.id);
  expect(saved.current.value.id).toBe(site.id);
  expect(onSelect).not.toHaveBeenCalled();
});
it('only loads standalone project markers outside code examples', async () => {
  const id = browser.uuid();
  const marker = '{{项目:' + id + '}}';
  const content = [
    '~~~md',
    marker,
    '~~~',
    '    ' + marker,
    '句中' + marker,
    '{{数据库:' + id + '}}',
  ].join('\n');
  const state = await mount('LiveBlocks', { content });
  expect(state.blocks.value).toEqual([]);
  expect(api).not.toHaveBeenCalled();
});

it('shows linked plans and separate events in private project blocks and rereads progress on task changes', async () => {
  const project = {
    id: browser.uuid(),
    name: '项目 A',
    notes: [],
    tasks: ['t'],
    files: [],
    journal: [],
    calendar: ['event:one'],
  };
  const data = { ...studio.emptyStudio(), projects: [project] };
  const start = { date: '2026-05-07', time: '21:30', timeZone: 'UTC' };
  let done = false;
  api.mockImplementation(async (url: string) =>
    url === '/api/studio'
      ? { data }
      : {
          settings: { timeZone: 'Asia/Shanghai' },
          tasks: [{ id: 't', title: '汇报' }],
          occurrences: [{ id: 'o', taskId: 't', status: done ? 'done' : 'todo' }],
          timeBlocks: [{ id: 'b', start, occurrenceId: 'o' }],
          calendarEvents: [
            { id: 'one', start, title: '周会' },
            { id: 'other', start, title: '无关会议' },
          ],
        },
  );
  const state = await mount('LiveBlocks', { content: '{{项目:' + project.id + '}}' });
  await vi.waitFor(() =>
    expect(state.blocks.value[0].agenda?.rows).toEqual([
      expect.objectContaining({ title: '汇报', date: '2026-05-08 05:30' }),
    ]),
  );
  expect(state.blocks.value[0].agenda.appointments.map((a: { title: string }) => a.title)).toEqual([
    '汇报',
    '周会',
  ]);
  expect(state.blocks.value[0].agenda.done).toBe(0);
  done = true;
  window.dispatchEvent(new Event('dooknow-to-doo-changed'));
  await vi.waitFor(() => expect(state.blocks.value[0].agenda?.done).toBe(1));
});

function tabStorage() {
  const saved = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => saved.set(k, v),
    removeItem: (k: string) => saved.delete(k),
  });
  return saved;
}
it('keeps separate project questions across templates and rejects a silent overwrite', async () => {
  tabStorage();
  const project = {
    id: browser.uuid(),
    name: '月度项目',
    tasks: [],
    files: [],
    notes: [],
    journal: [],
  };
  const data = { ...studio.emptyStudio(), projects: [project] };
  const state = await mount('Projects', { scope: 'owner-a', data, entries: [] });
  state.question.value = '定制问题';
  expect(state.requestLeave()).toBe(false);
  const picker = { value: '1' };
  state.switchTemplate({ target: picker });
  expect(picker.value).toBe('0');
  expect(state.question.value).toBe('定制问题');
  confirm.mockReturnValue(true);
  state.switchTemplate({ target: { value: '1' } });
  expect(state.question.value).toContain('日报');
  state.question.value = '自定义日报问题';
  state.switchTemplate({ target: { value: '0' } });
  expect(state.question.value).toBe('定制问题');
  state.text.value = '暂存日志';
  close?.();
  const restored = await mount('Projects', { scope: 'owner-a', data, entries: [] });
  expect(restored.question.value).toBe('定制问题');
  expect(restored.text.value).toBe('暂存日志');
  const noteId = browser.uuid();
  api.mockResolvedValueOnce({ id: noteId });
  restored.log();
  await vi.waitFor(() => expect(restored.project.value.notes).toContain(noteId));
  expect(api).toHaveBeenCalledWith(
    '/api/web-capture/save',
    'POST',
    expect.objectContaining({ markdown: '暂存日志' }),
  );
  expect(restored.project.value.journal[0].noteId).toBe(noteId);
  const prior = { at: '2026-12-10T08:00:00.000Z', text: '原有日志' };
  restored.project.value.journal.push(prior);
  restored.editLog(prior);
  restored.text.value = '已更正';
  restored.log();
  expect(restored.project.value.journal).toHaveLength(2);
  expect(restored.project.value.journal[1].text).toBe('已更正');
  restored.complete();
  restored.archive();
  expect(restored.project.value.completedAt).toBeTruthy();
  expect(restored.project.value.archivedAt).toBeTruthy();
  restored.archive();
  expect(restored.project.value.archivedAt).toBeUndefined();
  close?.();
  const other = await mount('Projects', { scope: 'owner-b', data, entries: [] });
  expect(other.question.value).not.toBe('定制问题');
});
it('distributes only eligible inbox items, removes only newly added links and retains the source', async () => {
  tabStorage();
  const p = { id: browser.uuid(), name: '任务', notes: ['a'], tasks: [], files: [], journal: [] };
  const props = Vue.reactive({
    scope: 'work',
    saving: false,
    version: 5,
    items: [
      { key: 'a', section: 'notes', reference: 'a', title: '甲', id: 'a', canRead: true, path: '' },
      { key: 'b', section: 'notes', reference: 'b', title: '乙', id: 'b', canRead: true, path: '' },
      {
        key: 't',
        section: 'tasks',
        reference: 't',
        title: '任务',
        id: 't',
        canRead: false,
        path: '',
      },
    ],
    data: { ...studio.emptyStudio(), projects: [p] },
  });
  const state = await mount('Inbox', props);
  state.selectVisible();
  state.projectId.value = p.id;
  state.batch('project');
  expect(p.notes).toEqual(['a', 'b']);
  expect(p.tasks).toEqual(['t']);
  props.version++;
  await Vue.nextTick();
  await Vue.nextTick();
  confirm.mockReturnValue(true);
  state.undo();
  expect(p.notes).toEqual(['a']);
  expect(p.tasks).toEqual([]);
  state.selectVisible();
  state.batch('reading');
  expect(props.data.reading).toHaveLength(2);
  props.version++;
  await Vue.nextTick();
  await Vue.nextTick();
  props.data.reading[0].progress = 10;
  state.undo();
  expect(props.data.reading).toHaveLength(1);
  expect(props.items).toHaveLength(3);
});
it('restores scoped reading filters and initially exposes just the latest quote', async () => {
  tabStorage();
  const book = {
    id: browser.uuid(),
    name: '随笔',
    source: 'https://example.invalid/',
    progress: 14,
    quotes: [
      { text: '第一章', comment: '讨论' },
      { text: '第二章', comment: '最近' },
    ],
  };
  const data = { ...studio.emptyStudio(), reading: [book] };
  const state = await mount('Reading', { scope: 'a', entries: [], data });
  expect(state.quotes(book)).toMatchObject([{ i: 1 }]);
  state.toggleQuotes(book);
  expect(state.quotes(book)).toHaveLength(2);
  state.query.value = '第一章';
  state.unread.value = true;
  await Vue.nextTick();
  close?.();
  const again = await mount('Reading', { scope: 'a', entries: [], data });
  expect(again.query.value).toBe('第一章');
  expect(again.unread.value).toBe(true);
  close?.();
  const other = await mount('Reading', { scope: 'b', entries: [], data });
  expect(other.query.value).toBe('');
});

it('guards edited merge text and restores only the current library draft', async () => {
  tabStorage();
  const input = {
    scope: 'library-1',
    entries: ['a', 'b'].map((id) => ({ type: 'note', name: id, path: id + '.md', id })),
    data: studio.emptyStudio(),
  };
  api.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/notes/')) {
      const id = url.split('/').at(-1)!;
      return { id, relativePath: id + '.md', content: '正文' + id };
    }
    return undefined;
  });
  const first = await mount('Relations', input);
  await first.compare({ from: 'note:a', to: 'note:b' });
  expect(first.requestLeave()).toBe(true);
  first.merge.value.content = '需要保留的合并文字';
  expect(first.requestLeave()).toBe(false);
  await first.compare({ from: 'note:b', to: 'note:a' });
  expect(first.merge.value.content).toBe('需要保留的合并文字');
  close?.();
  const other = await mount('Relations', { ...input, scope: 'library-2' });
  expect(other.restored.value).toBeUndefined();
  close?.();
  const recovered = await mount('Relations', input);
  recovered.restoreDraft();
  expect(recovered.merge.value.content).toBe('需要保留的合并文字');
  confirm.mockReturnValue(true);
  recovered.discardDraft();
  close?.();
  const empty = await mount('Relations', input);
  expect(empty.restored.value).toBeUndefined();
});
