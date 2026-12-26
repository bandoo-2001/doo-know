import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  clearOffline,
  confirmOfflineLogout,
  forgetRecovery,
  markOfflineEditing,
  offlineGenerationKey,
  offlineKey,
  offlineRecovery,
  offlineStored,
  preserveOffline,
  recoveryPersistent,
  unlockOffline,
  type OfflineNote,
} from '../apps/web/offline-notes';

function storage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
    key: (index: number) => Array.from(entries.keys())[index] ?? null,
    get length() {
      return entries.size;
    },
  };
}
const password = 'offline-concurrency-fixture';
const note = (content: string, changed = true): OfflineNote => ({
  id: 'n1',
  title: '私密标题',
  changed,
  scope: 'library-a',
  content,
  modifiedAt: '1',
  requestId: crypto.randomUUID(),
});
const confirm = vi.fn(() => true);
const claim = vi.fn(async (_name: string, _options: unknown, task: () => void) => {
  task();
});
beforeEach(() => {
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('navigator', { locks: { request: claim } });
  vi.stubGlobal('confirm', confirm);
  confirm.mockReset().mockReturnValue(true);
  claim.mockClear();
  forgetRecovery();
});
afterEach(() => {
  forgetRecovery();
  vi.unstubAllGlobals();
});
it('serializes same-base writers and never lets the losing tab erase the winner', async () => {
  const a = await unlockOffline(password, null),
    b = await unlockOffline(password, null);
  const status = await Promise.allSettled([a.seal([note('甲方修改')]), b.seal([note('乙方修改')])]);
  expect(status.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
  expect(status.filter((s) => s.status === 'rejected')).toHaveLength(1);
  expect(claim).toHaveBeenCalledTimes(2);
  expect(claim).toHaveBeenCalledWith(offlineKey, { mode: 'exclusive' }, expect.any(Function));
  const saved = offlineStored();
  expect(saved).not.toContain('修改');
  const reopened = await unlockOffline(password, saved);
  expect(reopened.notes[0].content).toBe(
    status[0].status === 'fulfilled' ? '甲方修改' : '乙方修改',
  );
  expect([a, b].filter((v) => v.isCurrent())).toHaveLength(1);
});
it('rejects pending writers across logout even if no vault existed when they started', async () => {
  const initial = await unlockOffline(password, null);
  const inFlight = initial.seal([note('退出前开始加密')]);
  clearOffline();
  await expect(inFlight).rejects.toThrow('其他页面');
  expect(offlineStored()).toBeNull();
  expect(initial.isCurrent()).toBe(false);
  const fresh = await unlockOffline(password, null);
  await fresh.seal([note('下一次会话')]);
  expect(fresh.isCurrent()).toBe(true);
});
it('warns about another active editor even when the saved copy was clean, ignoring expired leases', async () => {
  const initial = await unlockOffline(password, null);
  await initial.seal([note('已保存', false)]);
  const release = markOfflineEditing();
  try {
    expect(confirmOfflineLogout()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    localStorage.setItem(offlineKey + '.editing.other', String(Date.now() + 60000));
    confirm.mockReturnValueOnce(false);
    expect(confirmOfflineLogout()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('其他页面'));
    expect(offlineStored()).toBeTruthy();
    localStorage.setItem(offlineKey + '.editing.other', String(Date.now() - 1));
    expect(confirmOfflineLogout()).toBe(true);
  } finally {
    release();
  }
});
it('rescues an intervening write between logout confirmation and clearance without exposing plaintext', async () => {
  const vault = await unlockOffline(password, null);
  await vault.seal([note('同步过', false)]);
  expect(confirmOfflineLogout()).toBe(true);
  await vault.seal([note('退出期间的更改')]);
  clearOffline();
  expect(offlineStored()).toBeNull();
  const encrypted = offlineRecovery();
  expect(encrypted).toBeTruthy();
  expect(encrypted).not.toContain('退出期间的更改');
  expect(localStorage.getItem(offlineGenerationKey)).toContain('logout:');
  const copy = await unlockOffline(password, encrypted, true);
  expect(copy.notes[0].content).toBe('退出期间的更改');
  const newer = await unlockOffline(password, null);
  await newer.seal([note('新会话')]);
  await expect(copy.seal(copy.notes)).rejects.toThrow('其他页面');
  expect((await unlockOffline(password, offlineStored())).notes[0].content).toBe('新会话');
});
it('retains pending work in memory when session storage is unavailable and rejects an incorrect password', async () => {
  const initial = await unlockOffline(password, null);
  const result = await initial.encrypt([note('恢复稿')]);
  vi.stubGlobal('sessionStorage', {
    setItem: () => {
      throw Error('QuotaExceeded');
    },
    getItem: () => null,
  });
  preserveOffline(result);
  expect(recoveryPersistent()).toBe(false);
  expect(offlineRecovery()).not.toContain('恢复稿');
  await expect(unlockOffline('a-different-passphrase', offlineRecovery(), true)).rejects.toThrow();
  const reopened = await unlockOffline(password, offlineRecovery(), true);
  expect(reopened.notes[0].content).toBe('恢复稿');
});
it('does not advance its compare-and-set base after a quota failure', async () => {
  const vault = await unlockOffline(password, null);
  const put = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('Quota', 'QuotaExceededError');
  });
  await expect(vault.seal([note('first')])).rejects.toThrow('Quota');
  expect(offlineStored()).toBeNull();
  put.mockRestore();
  await vault.seal([note('second')]);
  expect((await unlockOffline(password, offlineStored())).notes[0].content).toBe('second');
});
