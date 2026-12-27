import { readFileSync } from 'node:fs';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as miniBatch from '../shared/mini-batch';
import * as miniQuery from '../shared/mini-query';
import * as portfolio from '../apps/web/studio/project-portfolio';
import { ApiError } from '../apps/web/api';
import * as mini from '../apps/web/studio/mini';
import * as agenda from '../apps/web/studio/project-agenda';
import * as ai from '../shared/ai-contracts';
import * as sites from '../shared/personal-sites';
import * as fields from '../shared/mini-fields';
import * as light from '../shared/light-apps';
import * as tools from '../shared/personal-tools';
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
    '../../../shared/personal-tools': tools,
    './tools/ToolBuilder.vue': { default: { render: () => null } },
    './tools/ToolDesignHistory.vue': { default: { render: () => null } },
    './tools/ToolOptions.vue': { default: { render: () => null } },
    './tools/presets': {},
    './RecordActions.vue': { default: { render: () => null } },
    '../api': { api, ApiError },
    '../components/PageState.vue': { default: { render: () => null } },
    './ProjectPrompt.vue': { default: { render: () => null } },
    './ProjectOverview.vue': { default: { render: () => null } },
    './QuoteLibrary.vue': { default: { render: () => null } },
    './MiniNameDialog.vue': { default: { render: () => null } },
    './MiniCellText.vue': { default: { render: () => null } },
    './BatchRecords.vue': { default: { render: () => null } },
    './BatchUndo.vue': { default: { render: () => null } },
    './project-portfolio': portfolio,
    '../../../shared/mini-batch': miniBatch,
    '../../../shared/mini-query': miniQuery,
    './mini': mini,
    './project-agenda': agenda,
    '../../../shared/ai-contracts': ai,
    '../../../shared/personal-sites': sites,
    '../../../shared/studio': studio,
    './page-memory': memory,
    './knowledge-map': knowledge,
    diff,
    '../../../shared/studio-integrity': integrity,
    '../../../shared/mini-fields': fields,
    '../../../shared/light-apps': light,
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
async function apps() {
  const data = studio.emptyStudio(),
    field = mini.newField('姓名'),
    table = mini.newTable('表格', [field]);
  data.databases = [{ id: mini.uuid(), name: '报名', tables: [table] }];
  const saved = {
    id: mini.uuid(),
    version: 1,
    changed: false,
    spec: {
      table: table.id,
      title: '活动',
      fields: [field.id],
      published: false,
      hook: false,
      sandboxAppend: true,
      html: '<button>本地预览</button>',
      rule: { field: '', contains: '', steps: [] },
    },
  };
  const ask = vi.fn(),
    refresh = vi.fn();
  api.mockResolvedValue({ items: [saved], events: [], outgoing: false, receiver: '' });
  const state = await mount('LightApps', {
    data,
    saving: false,
    dirty: false,
    onAsk: ask,
    onRefresh: refresh,
  });
  state.select(saved);
  expect(state.hasUnsavedChanges()).toBe(false);
  return { state, field, saved, ask, refresh };
}
it('keeps sandbox proposals across closing the frame, switching permissions and failed writes', async () => {
  const { state, field, saved, refresh } = await apps();
  state.preview.value = 'preview';
  state.frame.value = { contentWindow: {} };
  state.incoming({
    source: state.frame.value.contentWindow,
    origin: 'null',
    data: { type: 'dooknow-form', values: { 姓名: '示例' } },
  });
  const draft = state.pending.value;
  expect(draft.values[field.id]).toBe('示例');
  state.clearPreview();
  state.active.value.spec.title = '新名称';
  state.active.value.spec.sandboxAppend = false;
  state.active.value.spec.fields = [];
  expect(state.pending.value).toBe(draft);
  expect(state.maySubmit.value).toBe(false);
  expect(state.requestSwitch()).toBe(false);
  state.discardDraft();
  expect(state.pending.value).toBe(draft);
  state.active.value.spec = structuredClone(saved.spec);
  expect(state.maySubmit.value).toBe(true);
  confirm.mockReturnValue(true);
  api.mockRejectedValueOnce(Error('断网'));
  await state.run(state.approveDraft);
  expect(state.pending.value).toBe(draft);
  expect(refresh).not.toHaveBeenCalled();
  state.promptText.value = '另一个设计草稿';
  await state.run(state.approveDraft);
  expect(state.pending.value).toBeUndefined();
  expect(state.promptText.value).toBe('另一个设计草稿');
  expect(refresh).toHaveBeenCalledOnce();
  expect(api.mock.calls.filter((c) => c[0].endsWith('/append')).map((c) => c[2])).toEqual(
    [1, 2].map(() => ({ requestId: draft.requestId, version: 1, values: { [field.id]: '示例' } })),
  );
});
it('guards design, trial and workflow drafts and avoids a redundant prompt when creating a reviewed app', async () => {
  const { state, field, saved } = await apps();
  state.promptText.value = '生成报名表';
  expect(state.requestLeave()).toBe(false);
  state.promptText.value = '';
  state.draftFields.value[field.id] = '未完成';
  const target = { value: mini.uuid() };
  state.changeTable({ target });
  expect(target.value).toBe(saved.spec.table);
  expect(state.requestLeave()).toBe(false);
  state.draftFields.value = {};
  state.generated.value = JSON.stringify({
    title: '新表',
    fields: ['姓名'],
    html: '<main>示例</main>',
  });
  expect(state.requestLeave()).toBe(false);
  state.reviewGenerated();
  expect(state.candidate.value.spec.published).toBe(false);
  const calls = confirm.mock.calls.length;
  state.confirmGenerated();
  expect(confirm).toHaveBeenCalledTimes(calls);
  expect(state.active.value.spec.title).toBe('新表');
  expect(state.generated.value).toBe('');
  expect(state.candidate.value).toBeUndefined();
});
it('keeps AI requests pending until an explicit result is submitted and the server acknowledges the same text', async () => {
  const { state, ask } = await apps();
  const event = { id: 'a'.repeat(64), title: '活动', steps: ['AI 分析'], done: [] };
  confirm.mockReturnValue(true);
  api.mockResolvedValueOnce({ ok: false, awaitingInput: true, question: '请给出建议' });
  await state.processEvent(event);
  expect(ask).toHaveBeenCalledWith({ job: 'chat', question: '请给出建议', noteIds: [] });
  expect(state.message.value).toContain('尚未完成');
  state.analyses.value[event.id] = '核对名单';
  confirm.mockReturnValue(false);
  expect(state.requestLeave()).toBe(false);
  await state.processEvent(event, true);
  expect(api.mock.calls.filter((c) => c[0].endsWith('/step'))).toHaveLength(1);
  confirm.mockReturnValue(true);
  api.mockRejectedValueOnce(Error('断网'));
  await state.processEvent(event, true);
  expect(state.analyses.value[event.id]).toBe('核对名单');
  api.mockResolvedValueOnce({ ok: true, analysis: '核对名单' });
  await state.processEvent(event, true);
  expect(state.hasUnsavedChanges()).toBe(false);
  expect(api.mock.calls.filter((c) => c[0].endsWith('/step')).at(-1)?.[2]).toMatchObject({
    analysis: { text: '核对名单', confirmed: true },
  });
});
it('restores projects and saved sites by ID without writing a new history entry', async () => {
  const projects = ['A', 'B'].map((name) => ({
    id: mini.uuid(),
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
  input.selected = mini.uuid();
  await Vue.nextTick();
  expect(state.unavailable.value).toBe(true);
  expect(onSelect).not.toHaveBeenCalled();
  close?.();
  const site = { id: mini.uuid(), title: '站点', pages: [] };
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
it('restores only saved forms and preserves edits when the host echoes a local selection', async () => {
  const { state, saved } = await apps();
  state.active.value.spec.title = '未保存';
  state.restoreSelection(saved.id);
  expect(state.active.value.spec.title).toBe('未保存');
  state.restoreSelection(mini.uuid());
  expect(state.message.value).toContain('不存在');
  expect(state.active.value).toBeUndefined();
  state.restoreSelection(saved.id);
  expect(state.active.value.spec.title).toBe(saved.spec.title);
});
it('restores scoped Mini filters on back and refresh, and sends only opaque view IDs to navigation', async () => {
  const session = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => session.get(key),
    setItem: (key: string, value: string) => session.set(key, value),
  });
  const first = mini.newTable('a', [mini.newField('名称'), mini.newField('日期', '日期')]),
    second = mini.newTable('b');
  first.rows = mini.importRows(first, [
    ['名称', '日期'],
    ['私密筛选', '2035-01-01'],
  ]);
  const named = {
    ...mini.defaultView(),
    name: '私人视图',
    mode: '日历' as const,
    filter: '私密筛选',
  };
  first.views.push(named);
  const db = { id: mini.uuid(), name: '库', tables: [first, second] };
  const location = Vue.reactive({ database: db.id, table: first.id, savedView: '' });
  const onLocate = vi.fn((next) => Object.assign(location, next));
  const props = {
    scope: 'test',
    data: { ...studio.emptyStudio(), databases: [db] },
    links: [],
    files: [],
    location,
    onLocate,
  };
  const state = await mount('MiniData', props);
  Object.assign(state.view.value, { filter: '手动筛选', sort: first.fields[0].id, desc: true });
  await Vue.nextTick();
  state.chooseView(named);
  await Vue.nextTick();
  expect(location.savedView).toBe(mini.viewKey(first, named));
  expect(JSON.stringify(onLocate.mock.calls)).not.toMatch(/私人|私密|手动/);
  Object.assign(location, { table: second.id, savedView: '' });
  await Vue.nextTick();
  expect(state.view.value).toEqual(mini.defaultView());
  Object.assign(location, { table: first.id, savedView: mini.viewKey(first, named) });
  await Vue.nextTick();
  expect(state.view.value).toEqual(named);
  expect(state.month.value).toBe('2035-01');
  location.savedView = '';
  await Vue.nextTick();
  expect(state.view.value.filter).toBe('手动筛选');
  close?.();
  const restored = await mount('MiniData', props);
  expect(restored.view.value).toMatchObject({
    filter: '手动筛选',
    sort: first.fields[0].id,
    desc: true,
  });
  restored.field.value.name = '未保存';
  const target = { value: second.id };
  restored.switchContext({ target }, '表');
  expect(target.value).toBe(first.id);
  expect(restored.hasUnsavedChanges()).toBe(true);
  close?.();
  const other = await mount('MiniData', { ...props, scope: 'another' });
  expect(other.view.value).toEqual(mini.defaultView());
  location.savedView = 'a'.repeat(64);
  await Vue.nextTick();
  expect(other.unavailable.value).toBe('已保存视图');
  location.table = mini.uuid();
  await Vue.nextTick();
  expect(other.unavailable.value).toBe('数据表');
});
it('previews and commits a linked package in an empty workspace exactly once', async () => {
  const data = Vue.reactive(studio.emptyStudio()),
    onSave = vi.fn();
  const state = await mount('MiniData', { data, scope: 'demo', links: [], files: [], onSave });
  const table = mini.newTable('原表');
  const original = mini.miniTransferJson([{ name: '示例', id: mini.uuid(), tables: [table] }]);
  await state.ingest({ target: { files: [new File([original], 'linked.json')] } });
  expect(state.transfer.value?.tables).toBe(1);
  expect(data.databases).toHaveLength(0);
  expect(state.requestLeave()).toBe(false);
  expect(onSave).not.toHaveBeenCalled();
  state.commitTransfer();
  state.commitTransfer();
  expect(data.databases).toHaveLength(1);
  expect(data.databases[0].tables[0].id).not.toBe(table.id);
  expect(onSave).toHaveBeenCalledOnce();
  expect(state.hasUnsavedChanges()).toBe(false);
});
it('does not fall back to an unfiltered table if an embedded saved view disappears', async () => {
  const table = mini.newTable('示例'),
    data = studio.emptyStudio();
  table.views = [{ ...mini.defaultView(), name: '筛选', filter: '可见' }];
  table.rows = mini.importRows(table, [['名称'], ['可见'], ['隐藏']]);
  data.databases = [{ id: mini.uuid(), name: '示例', tables: [table] }];
  const content = mini.miniMarker(table, table.views[0]);
  api.mockResolvedValue({ data });
  const state = await mount('LiveBlocks', { content });
  expect(state.blocks.value[0].saved.total).toBe(1);
  table.views = [];
  await state.load();
  expect(state.blocks.value[0].saved).toBeUndefined();
  expect(state.blocks.value[0].groups).toEqual([]);
});
it('shows linked plans and separate events in private project blocks and rereads progress on task changes', async () => {
  const project = {
    id: mini.uuid(),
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
    id: mini.uuid(),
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
  restored.log();
  expect(restored.project.value.journal[0].text).toBe('暂存日志');
  restored.editLog(restored.project.value.journal[0]);
  restored.text.value = '已更正';
  restored.log();
  expect(restored.project.value.journal).toHaveLength(1);
  expect(restored.project.value.journal[0].text).toBe('已更正');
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
it('blocks removal before confirmation when the row has references or in-flight approvals', async () => {
  const t = mini.newTable('来源表', [mini.newField('名称')]);
  const row = { id: mini.uuid(), cells: { [t.fields[0].id]: '早餐' } };
  t.rows.push(row);
  const refTable = mini.newTable('账本', [mini.newField('来源', '关联')]);
  refTable.rows.push({ id: mini.uuid(), cells: { [refTable.fields[0].id]: 'row:' + row.id } });
  const db = { id: mini.uuid(), name: '库', tables: [t, refTable] };
  const save = vi.fn();
  const state = await mount('MiniData', {
    scope: 'owner',
    data: { ...studio.emptyStudio(), databases: [db] },
    links: [],
    files: [],
    onSave: save,
  });
  api.mockResolvedValue({ scope: 'owner', tools: [], pendingRows: [] });
  await state.removeRow(row);
  expect(state.dependencyView.value.references[0].table).toBe(refTable.id);
  refTable.rows = [];
  api.mockResolvedValue({ scope: 'owner', tools: [], pendingRows: [row.id] });
  await state.removeRow(row);
  expect(state.dependencyView.value.flows).toBe(1);
  expect(confirm).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(t.rows).toHaveLength(1);
});
it('distributes only eligible inbox items, removes only newly added links and retains the source', async () => {
  tabStorage();
  const p = { id: mini.uuid(), name: '任务', notes: ['a'], tasks: [], files: [], journal: [] };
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
    id: mini.uuid(),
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
