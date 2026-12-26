import { readFileSync } from 'node:fs';
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc';
import { computed, defineComponent, ref } from 'vue';
import ts from 'typescript';
import { afterEach, it, expect, vi } from 'vitest';
import { ApiError } from '../apps/web/api';

const filename = 'AiMoveBatch.vue';
const source = readFileSync(
  new URL('../apps/web/components/ai/' + filename, import.meta.url),
  'utf8',
);
const { descriptor } = parse(source, { filename });
const script = compileScript(descriptor, { id: 'test-move' });
const scriptJs = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

afterEach(() => vi.unstubAllGlobals());

async function review() {
  const changes = [
    { id: 'A', from: 'A.md', to: 'Archive/A.md', delta: '' },
    { id: 'B', from: 'B.md', to: 'B.md', delta: '− [A](A.md)\n+ [A](Archive/A.md)' },
  ];
  const requestId = crypto.randomUUID();
  const drafts = new Set<string>();
  const calls = vi
    .fn()
    .mockResolvedValueOnce({
      selection: 'selection',
      moves: [{ action: { noteId: 'A' }, from: 'A.md', to: 'Archive/A.md' }],
      skipped: [],
    })
    .mockResolvedValueOnce({ requestId, changes, expires: Date.now() + 60000 });
  const prepare = vi.fn();
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  const modules: Record<string, unknown> = {
    vue: { computed, defineComponent, ref, onBeforeUnmount: vi.fn() },
    '../../drafts': {
      createDraftStore: () => ({
        load: async (id: string) => (drafts.has(id) ? { id } : undefined),
      }),
    },
    '../../api': { api: calls, ApiError },
    '../../diagrams/operation-previews': {
      withOperationPreviews: (fn: () => Promise<unknown>) => fn(),
      prepareOperationPreviews: prepare,
    },
  };
  const mock: { exports: any } = { exports: {} };
  new Function('require', 'module', 'exports', scriptJs)(
    (id: string) => modules[id],
    mock,
    mock.exports,
  );
  const emit = vi.fn();
  const props = {
    active: '',
    scope: { ownerId: 'owner', knowledgeId: 'knowledge' },
    ticket: '',
    locked: false,
    turn: {
      proposals: [{ source: 1, folder: 'Archive' }],
      sources: [{ index: 1, kind: 'note', noteId: 'A', hash: 'hash', path: 'A.md' }],
    },
  };
  const state = mock.exports.default.setup(props, { emit, expose: vi.fn() });
  await state.preview();
  state.available.value[0].checked = true;
  await state.inspect();
  expect(state.review.value.changes).toHaveLength(2);
  calls.mockClear();
  return { state, calls, drafts, props, confirm, requestId, prepare, emit };
}
const success = {
  operation: { operationId: 'first', status: 'succeeded', result: { undoAvailable: true } },
};

it('compiles the approval controls and rechecks active notes and local drafts on all affected files before saving and undoing', async () => {
  const template = compileTemplate({
    id: 'test-move',
    filename,
    source: descriptor.template!.content,
    compilerOptions: { bindingMetadata: script.bindings },
  });
  expect(template.errors).toEqual([]);
  const { state, calls, drafts, props } = await review();
  drafts.add('B');
  await state.submit();
  expect(calls).not.toHaveBeenCalled();
  expect(state.errors.value.join()).toContain('B.md');
  drafts.clear();
  props.active = 'A';
  await state.submit();
  expect(calls).not.toHaveBeenCalled();
  props.active = '';
  calls.mockResolvedValueOnce(success);
  await state.submit();
  expect(calls).toHaveBeenCalledTimes(1);
  drafts.add('A');
  await state.submit(true);
  expect(state.errors.value.join()).toContain('Archive/A.md');
  drafts.clear();
  props.active = 'B';
  await state.submit(true);
  expect(calls).toHaveBeenCalledTimes(1);
  props.active = '';
  calls.mockResolvedValueOnce({ operation: { status: 'succeeded', operationId: 'restored' } });
  await state.submit(true);
  expect(calls).toHaveBeenLastCalledWith('/api/ai/move-apply', 'POST', {
    requestId: expect.any(String),
    undoOf: 'first',
  });
  expect(state.operation.value).toBe('');
});

it('looks up a lost receipt without replaying the move, and requires fresh draft checks if the request never arrived', async () => {
  const { state, calls, drafts, requestId, confirm } = await review();
  calls.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ operation: null });
  await state.submit();
  expect(state.pending.value).toEqual({ requestId });
  await state.verifyReceipt();
  expect(calls).toHaveBeenLastCalledWith('/api/ai/move-status', 'POST', { requestId });
  expect(state.pending.value).toBeUndefined();
  drafts.add('B');
  await state.submit();
  expect(calls).toHaveBeenCalledTimes(2);
  drafts.clear();
  calls
    .mockRejectedValueOnce(new ApiError(0, { error: 'interrupted' }))
    .mockResolvedValueOnce(success);
  await state.submit();
  expect(calls).toHaveBeenLastCalledWith('/api/ai/move-apply', 'POST', { requestId });
  await state.verifyReceipt();
  expect(state.operation.value).toBe('first');
  expect(calls).toHaveBeenCalledTimes(4);
  expect(confirm).toHaveBeenCalledTimes(3);
});

it('keeps the undo request ID and never resumes a queued write while checking a receipt', async () => {
  const { state, calls, drafts, prepare } = await review();
  calls
    .mockResolvedValueOnce(success)
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce({ operation: null });
  await state.submit();
  await state.submit(true);
  const original = calls.mock.calls[1][2];
  await state.verifyReceipt();
  drafts.add('B');
  await state.submit(true);
  expect(calls).toHaveBeenCalledTimes(3);
  drafts.clear();
  calls.mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({
    operation: { status: 'awaiting_preview', operationId: 'inverse' },
  });
  await state.submit(true);
  expect(calls).toHaveBeenLastCalledWith('/api/ai/move-apply', 'POST', original);
  await state.verifyReceipt();
  expect(calls).toHaveBeenLastCalledWith('/api/ai/move-status', 'POST', original);
  expect(prepare).not.toHaveBeenCalled();
  prepare.mockImplementationOnce(async () => {
    drafts.add('B');
    return true;
  });
  await state.resume();
  expect(calls).toHaveBeenCalledTimes(5);
  expect(state.errors.value.join()).toContain('B.md');
});
