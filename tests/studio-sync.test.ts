import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { enableSync, stopSync, intervalMinutes, syncMessage } from '../apps/web/studio/sync';
import { gitUnsaved } from '../apps/web/git-sync';
const api = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/api', () => ({ api, ApiError: class extends Error {} }));
const initial = () => ({
  enabled: true,
  repository: 'ready',
  branch: 'main',
  head: 'before',
  changes: 1,
  connection: {
    credentialAvailable: true,
    branch: 'main',
    url: 'https://example.invalid/repo',
    credentialId: 'local',
    ahead: 0,
    behind: 0,
  },
  jobs: [],
});
let state = initial();
let staged = [{ path: '资料/项目.md', code: 'M' }];
const observed: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  );
  observed.length = 0;
  state = initial();
  staged = [{ path: '资料/项目.md', code: 'M' }];
  api.mockReset().mockImplementation(async (url: string, _verb: string, input: any) => {
    if (url.endsWith('/status')) return structuredClone(state);
    if (url.endsWith('/jobs')) {
      observed.push(input.kind);
      if (input.kind === 'push') expect(input.expectedHead).toBe('after');
      return { id: input.requestId, status: 'succeeded' };
    }
    observed.push(input.id);
    if (input.id === 'git.preview')
      return { token: 'preview', head: state.head, partialStaging: [], changes: staged };
    if (input.id === 'git.commit') {
      state.head = 'after';
      state.changes = 0;
      return { commit: state.head };
    }
    return {};
  });
});
afterEach(() => {
  stopSync();
  gitUnsaved.value = false;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe('opt-in session Git sync', () => {
  it('commits only the selected branch and pushes its exact receipt', async () => {
    await enableSync(5);
    expect(observed).toEqual([]);
    await vi.advanceTimersByTimeAsync(300000);
    expect(observed).toEqual(['check', 'git.preview', 'git.commit', 'push']);
    stopSync();
    await vi.advanceTimersByTimeAsync(300000);
    expect(observed).toHaveLength(4);
  });
  it('skips active drafts and only pulls onto a clean workspace', async () => {
    state.changes = 0;
    state.connection.behind = 1;
    const handler = vi.fn();
    window.addEventListener('dooknow-workspace-changed', handler);
    await enableSync(5);
    gitUnsaved.value = true;
    await vi.advanceTimersByTimeAsync(300000);
    expect(observed).toEqual([]);
    gitUnsaved.value = false;
    await vi.advanceTimersByTimeAsync(300000);
    expect(observed).toEqual(['check', 'pull']);
    expect(handler).toHaveBeenCalledOnce();
  });
  it.each(['deleted', 'secret', 'ahead', 'binding', 'conflict'])(
    'refuses %s and pauses the cycle',
    async (scenario) => {
      await enableSync(5);
      if (scenario === 'deleted') staged[0].code = 'D';
      if (scenario === 'secret') staged[0].path = '.private/example.md';
      if (scenario === 'ahead') state.connection.ahead = 1;
      if (scenario === 'binding') state.connection.url = 'https://example.invalid/another';
      if (scenario === 'conflict') state.connection.behind = 1;
      await vi.advanceTimersByTimeAsync(300000);
      expect(intervalMinutes.value).toBe(0);
      expect(syncMessage.value).toContain('暂停');
      expect(observed).not.toContain('git.commit');
      expect(observed).not.toContain('push');
      expect(observed).not.toContain('pull');
    },
  );
});
