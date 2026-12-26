import { readFileSync } from 'node:fs';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as mini from '../apps/web/studio/mini';
import * as agenda from '../apps/web/studio/project-agenda';
import * as fields from '../shared/mini-fields';
import * as light from '../shared/light-apps';
import * as sha from '../shared/sha256';
import * as studio from '../shared/studio';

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
    '../api': { api },
    './mini': mini,
    './project-agenda': agenda,
    '../../../shared/studio': studio,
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
  const app = renderer.createApp(component, props);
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
