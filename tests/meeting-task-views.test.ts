import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import * as Vue from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as ai from '../shared/ai-contracts';
import * as meetings from '../apps/web/components/ai/meeting-tasks';

const api = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/api', () => ({ api }));
const emit = vi.fn(),
  confirm = vi.fn();
const descriptor = parse(
  readFileSync(new URL('../apps/web/components/ai/AiAnswer.vue', import.meta.url), 'utf8'),
).descriptor;
const script = compileScript(descriptor, { id: 'meeting-answer' });
const source = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const route = '/api/to-doo/meeting-tasks';
const review = {
  scope: 'scope',
  noteRequest: 'note-request',
  minutes: null,
  items: [{ slot: 0, matches: [], total: 0 }],
};
const task: meetings.TrackedTask = {
  id: 'task',
  revision: 'r1',
  title: '项目事项',
  date: '2028-11-01',
  status: 'todo',
  linked: false,
};
function turn(meeting = true): ai.AiTurn {
  return {
    meeting,
    job: 'tasks',
    id: randomUUID(),
    created: new Date().toISOString(),
    model: 'fixture',
    question: '记录会议',
    answer: '## 会议要点',
    citations: [1],
    tasks: [{ title: task.title, date: task.date!, source: 1 }],
    sources: [
      { kind: 'note', noteId: 'source', title: '原记录', path: '记录.md', index: 1, line: 3 },
    ],
    warning: '',
    input: 1,
    output: 2,
    cost: 0,
    estimated: false,
  };
}
async function settled(state: any) {
  await vi.waitFor(() => expect(state.busy.value).toBe(false), { interval: 5 });
}
async function mount(input = turn()) {
  const mod: { exports: any } = { exports: {} };
  let mounted = () => {};
  const modules: Record<string, unknown> = {
    vue: {
      ...Vue,
      onMounted: (fn: () => void) => {
        mounted = fn;
      },
    },
    '../../api': { api },
    './meeting-tasks': meetings,
    '../../../../shared/ai-contracts': ai,
  };
  new Function('require', 'module', 'exports', source)(
    (id: string) => modules[id] || {},
    mod,
    mod.exports,
  );
  const state = mod.exports.default.setup(
    { turn: input, compare: false, targetFolder: '00-Inbox', folders: [] },
    { emit, expose: () => {} },
  );
  mounted();
  await settled(state);
  return state;
}
beforeEach(() => {
  api.mockReset().mockResolvedValue(review);
  emit.mockReset();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('confirm', confirm.mockReset().mockReturnValue(false));
});
afterEach(() => vi.unstubAllGlobals());
it('keeps ordinary AI task confirmation on the established command endpoint without meeting reads', async () => {
  const template = compileTemplate({
    filename: 'AiAnswer.vue',
    source: descriptor.template!.content,
    id: 'meeting-answer',
    compilerOptions: { isTS: true, bindingMetadata: script.bindings },
  });
  expect(template.errors).toEqual([]);
  const input = turn(false);
  const state = await mount(input);
  expect(api).not.toHaveBeenCalled();
  api.mockResolvedValueOnce({ ids: ['created'] });
  state.createTasks();
  await settled(state);
  expect(api).toHaveBeenCalledExactlyOnceWith(
    '/api/to-doo/commands',
    'POST',
    expect.objectContaining({
      action: 'create_task',
      requestId: 'ai-' + input.id + '-0',
      payload: expect.objectContaining({
        title: task.title,
        noteRefs: [{ noteId: 'source', role: 'source' }],
      }),
    }),
  );
  expect(state.proposed.value[0].created).toBe(true);
});
it('uses the committed note receipt as the minutes authority for later task creation', async () => {
  const state = await mount();
  expect(api.mock.calls).toHaveLength(1);
  expect(api.mock.calls[0][2].action).toBe('review');
  state.write();
  api.mockResolvedValueOnce(review).mockResolvedValueOnce({ id: 'saved-note' });
  state.save();
  await settled(state);
  expect(api).toHaveBeenCalledWith(
    '/api/notes',
    'POST',
    expect.objectContaining({ requestId: 'note-request' }),
  );
  api.mockResolvedValueOnce({ task: { ...task, linked: true } });
  state.createTasks();
  await settled(state);
  expect(api).toHaveBeenLastCalledWith(
    route,
    'POST',
    expect.objectContaining({
      action: 'create',
      scope: 'scope',
      minutesId: 'saved-note',
    }),
  );
  expect(state.unlinked.value).toEqual([]);
  expect(state.selected.value).toEqual([]);
});
it('retains saved minutes and retries only the missing association after a partial failure', async () => {
  const state = await mount();
  api.mockResolvedValueOnce({ task });
  state.createTasks();
  await settled(state);
  expect(state.unlinked.value).toHaveLength(1);
  state.write();
  api
    .mockResolvedValueOnce({ ...review, items: [{ slot: 0, task }] })
    .mockResolvedValueOnce({ id: 'minutes' })
    .mockRejectedValueOnce(Error('网络中断'));
  state.save();
  await settled(state);
  expect(state.saved.value).toBe('minutes');
  expect(state.error.value).toContain('纪要已保存');
  expect(state.unlinked.value).toHaveLength(1);
  const item = state.proposed.value[0];
  const count = api.mock.calls.length;
  state.linkTask(item, task);
  expect(api).toHaveBeenCalledTimes(count);
  confirm.mockReturnValue(true);
  api.mockResolvedValueOnce({ task: { ...task, linked: true } });
  state.linkTask(item, task);
  await settled(state);
  expect(api).toHaveBeenLastCalledWith(
    route,
    'POST',
    expect.objectContaining({
      action: 'link',
      taskId: task.id,
      revision: 'r1',
      minutesId: 'minutes',
    }),
  );
  expect(state.unlinked.value).toHaveLength(0);
  expect(api.mock.calls.filter((c) => c[0] === '/api/notes')).toHaveLength(1);
});
it('excludes same-source matches from bulk creation and refuses to transfer an open answer to another dataset', async () => {
  api.mockResolvedValueOnce({ ...review, items: [{ slot: 0, matches: [task], total: 1 }] });
  const state = await mount();
  expect(state.selected.value).toHaveLength(0);
  state.linkTask(state.proposed.value[0], task);
  expect(api.mock.calls).toHaveLength(1);
  api.mockResolvedValueOnce({ ...review, scope: 'another' });
  state.write();
  state.save();
  await settled(state);
  expect(state.error.value).toContain('工作区');
  expect(api.mock.calls.some((c) => c[0] === '/api/notes')).toBe(false);
  expect(state.mode.value).toBe('save');
});
