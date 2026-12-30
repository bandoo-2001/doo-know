import { readFileSync } from 'node:fs';
import { parse, compileScript } from '@vue/compiler-sfc';
import * as Vue from 'vue';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as offline from '../apps/web/offline-notes';
import { ApiError } from '../apps/web/api';

const source = ts.transpileModule(
  compileScript(
    parse(readFileSync(new URL('../apps/web/components/OfflineNotes.vue', import.meta.url), 'utf8'))
      .descriptor,
    { id: 'offline-data-protection' },
  ).content,
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;
const api = vi.fn();
const password = 'recovery-flow-fixture';
const keys = new Map<string, string>();
const storage = {
  getItem: (name: string) => keys.get(name) ?? null,
  setItem: (name: string, value: string) => {
    keys.set(name, value);
  },
  removeItem: (name: string) => {
    keys.delete(name);
  },
};
let close: (() => void) | undefined;
async function mount() {
  const mock: { exports: any } = { exports: {} };
  new Function('require', 'module', 'exports', source)(
    (id: string) => {
      if (id === 'vue') return Vue;
      if (id === './CompareText.vue') return { default: Vue.defineComponent(() => () => null) };
      if (id === '../api') return { api, ApiError };
      if (id === '../offline-notes') return offline;
      throw Error(id);
    },
    mock,
    mock.exports,
  );
  const component = mock.exports.default,
    setup = component.setup;
  let state: any;
  component.setup = (props: any, ctx: any) => {
    state = setup(props, ctx);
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
  const app = renderer.createApp(component, { scope: 'test-scope' });
  app.mount({});
  close = () => app.unmount();
  state.password.value = password;
  await state.run(() => state.unlock());
  expect(state.notes.value.length).toBe(1);
  return state;
}
beforeEach(async () => {
  keys.clear();
  api.mockReset();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('navigator', {
    locks: { request: async (_: string, __: unknown, cb: () => void) => cb() },
  });
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('confirm', () => true);
  offline.forgetRecovery();
  const vault = await offline.unlockOffline(password, null);
  await vault.seal([
    {
      id: 'note-1',
      scope: 'test-scope',
      title: '笔记',
      content: '原始内容',
      requestId: crypto.randomUUID(),
      modifiedAt: 'a',
      changed: false,
    },
  ]);
});
afterEach(() => {
  close?.();
  close = undefined;
  offline.forgetRecovery();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function edit(state: any, text = '本地新增') {
  const note = state.notes.value[0];
  note.content = text;
  state.changed(note);
  return note;
}
function broadcast(key: string, newValue: string | null) {
  window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
}
it('locks other signed-out tabs instantly and permits password recovery of the changed copy', async () => {
  const state = await mount();
  edit(state);
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  localStorage.removeItem(offline.offlineKey);
  localStorage.setItem(offline.offlineGenerationKey, 'logout:other');
  broadcast(offline.offlineKey, null);
  broadcast(offline.offlineGenerationKey, 'logout:other');
  expect(state.vault.value).toBeUndefined();
  expect(state.notes.value).toEqual([]);
  await vi.waitFor(() => expect(state.protecting.value).toBe(false));
  expect(offline.offlineRecovery()).toBeTruthy();
  expect(offline.offlineRecovery()).not.toContain('本地新增');
  state.password.value = password;
  await state.run(() => state.unlock(true));
  expect(state.notes.value[0].content).toBe('本地新增');
  expect(state.unsaved.value).toBe(true);
  await state.run(state.save);
  expect(offline.offlineRecovery()).toBeNull();
  expect(state.unsaved.value).toBe(false);
  expect((await offline.unlockOffline(password, offline.offlineStored())).notes[0].changed).toBe(
    true,
  );
});
it('keeps text in the active editor after a competing local write and refuses to upload it', async () => {
  const state = await mount();
  const note = edit(state);
  const other = await offline.unlockOffline(password, offline.offlineStored());
  await other.seal([{ ...other.notes[0], content: '另一页' }]);
  broadcast(offline.offlineKey, offline.offlineStored());
  expect(state.notes.value[0].content).toBe('本地新增');
  expect(state.unsaved.value).toBe(true);
  await state.run(() => state.sync(note));
  expect(api).not.toHaveBeenCalled();
  expect(state.message.value).toContain('其他页面');
  expect((await offline.unlockOffline(password, offline.offlineStored())).notes[0].content).toBe(
    '另一页',
  );
});
it('retains the last request identity if remote save succeeded but persisting its receipt fails', async () => {
  const state = await mount(),
    note = edit(state),
    identity = note.requestId;
  let rejectReceipt = true;
  api.mockImplementation(async (url: string, method: string) => {
    if (url === '/api/studio/revision') return { scope: 'test-scope' };
    if (method === 'PUT') return { content: note.content, modifiedAt: 'b' };
    if (rejectReceipt) {
      rejectReceipt = false;
      vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
        throw Error('full');
      });
    }
    return { modifiedAt: 'b' };
  });
  await state.run(() => state.sync(note));
  expect(state.message.value).toContain('本机回执保存失败');
  expect(state.notes.value[0]).toMatchObject({
    requestId: identity,
    changed: true,
    modifiedAt: 'a',
  });
  expect((await offline.unlockOffline(password, offline.offlineStored())).notes[0]).toMatchObject({
    changed: true,
    requestId: identity,
  });
  await state.run(() => state.sync(note));
  expect(api.mock.calls.filter((c) => c[1] === 'PUT').map((c) => c[2].requestId)).toEqual([
    identity,
    identity,
  ]);
  expect(state.notes.value[0]).toMatchObject({ changed: false, modifiedAt: 'b' });
  expect((await offline.unlockOffline(password, offline.offlineStored())).notes[0]).toMatchObject({
    changed: false,
    modifiedAt: 'b',
  });
});
it('does not mistake a replayed receipt for the current server version', async () => {
  const state = await mount(),
    note = edit(state);
  api
    .mockResolvedValueOnce({ scope: 'test-scope' })
    .mockResolvedValueOnce({ content: note.content, modifiedAt: 'b' })
    .mockResolvedValueOnce({ modifiedAt: 'c' });
  await state.run(() => state.sync(note));
  expect(state.message.value).toContain('服务器已有更新版本');
  expect(state.notes.value[0]).toMatchObject({
    changed: true,
    modifiedAt: 'a',
    content: '本地新增',
  });
});
it('keeps the pending copy on a version conflict, and skips upload if the account changes', async () => {
  const state = await mount(),
    note = edit(state);
  api.mockResolvedValueOnce({ scope: 'another-scope' });
  await state.run(() => state.sync(note));
  expect(api).toHaveBeenCalledTimes(1);
  api
    .mockResolvedValueOnce({ scope: 'test-scope' })
    .mockRejectedValueOnce(new ApiError(409, { code: 'VERSION_CONFLICT' }));
  await state.run(() => state.sync(note));
  expect(state.message.value).toContain('服务器版本已变化');
  const saved = await offline.unlockOffline(password, offline.offlineStored());
  expect(saved.notes[0]).toMatchObject({ content: '本地新增', changed: true });
});

it('syncs only selected eligible notes and keeps conflicting and failed copies encrypted', async () => {
  const state = await mount();
  edit(state, '第一篇本机内容');
  const first = state.notes.value[0];
  for (const id of ['note-2', 'note-3', 'note-4']) {
    state.notes.value.push({ ...first, id, content: '本机 ' + id, requestId: crypto.randomUUID() });
  }
  api.mockImplementation(async (url: string, method: string) => {
    if (url === '/api/studio/revision') return { scope: 'test-scope' };
    if (method === 'PUT' && url.endsWith('note-2'))
      throw new ApiError(409, { code: 'VERSION_CONFLICT' });
    if (method === 'PUT' && url.endsWith('note-3')) throw new TypeError('disconnect');
    if (method === 'PUT') return { content: first.content, modifiedAt: 'b' };
    if (url.endsWith('note-2')) return { id: 'note-2', modifiedAt: 'b', content: '服务器文本' };
    return { modifiedAt: 'b' };
  });
  state.selectedIds.value = ['note-1', 'note-2', 'note-3'];
  await state.run(state.syncBatch);
  expect(api.mock.calls.filter(([, m]) => m === 'PUT')).toHaveLength(3);
  const saved = await offline.unlockOffline(password, offline.offlineStored());
  expect(saved.notes.map(state.statusOf)).toEqual(['离线可用', '版本不一致', '同步失败', '待同步']);
  expect(saved.notes[1].content).toBe('本机 note-2');
  expect(offline.offlineStored()).not.toContain('本机');
  await state.run(() => state.compare(state.notes.value[1]));
  expect(state.remote.value.content).toBe('服务器文本');
  await state.run(() => state.reconcile(state.notes.value[1], false));
  expect(state.notes.value[1]).toMatchObject({
    content: '本机 note-2',
    modifiedAt: 'b',
    changed: true,
  });
  expect(state.statusOf(state.notes.value[1])).toBe('待同步');
  expect(api.mock.calls.filter(([, m]) => m === 'PUT')).toHaveLength(3);
});
