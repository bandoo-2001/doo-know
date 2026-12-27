export type OfflineNote = {
  id: string;
  title: string;
  modifiedAt: string;
  content: string;
  changed: boolean;
  syncState?: 'conflict' | 'failed';
  requestId: string;
  scope: string;
};
export const offlineKey = 'dooknow.offline.v1';
export const offlineGenerationKey = offlineKey + '.logout';
const key = offlineKey;
const pendingPrefix = key + '.editing.';
const recoveryKey = key + '.interrupted';
let memoryRecovery: string | undefined;
let approvedSnapshot: string | null | undefined;
let sessionGeneration = 0;
const editors = new Set<string>();
function generation() {
  try {
    const value = localStorage.getItem(offlineGenerationKey);
    return value?.startsWith('logout:') ? value : '';
  } catch {
    return '';
  }
}
function temporary() {
  try {
    return sessionStorage.getItem(recoveryKey);
  } catch {
    return null;
  }
}
export function offlineRecovery() {
  return memoryRecovery || temporary();
}
export function recoveryPersistent() {
  return !memoryRecovery;
}
export function preserveOffline(envelope: string) {
  memoryRecovery = envelope;
  try {
    sessionStorage.setItem(recoveryKey, envelope);
    memoryRecovery = undefined;
  } catch {
    /* Remains locked in memory. */
  }
}
export function forgetRecovery() {
  memoryRecovery = undefined;
  try {
    sessionStorage.removeItem(recoveryKey);
  } catch {
    /* Storage is unavailable. */
  }
}
// A short lease warns the sign-out page about unsaved input in a different tab.
// No titles, note ids or plaintext are included. Crashed tabs stop renewing their leases.
export function markOfflineEditing() {
  const mark = pendingPrefix + crypto.randomUUID();
  editors.add(mark);
  const refresh = () => {
    try {
      localStorage.setItem(mark, String(Date.now() + 120000));
    } catch {}
  };
  refresh();
  const timer = setInterval(refresh, 30000);
  return () => {
    clearInterval(timer);
    editors.delete(mark);
    try {
      localStorage.removeItem(mark);
    } catch {}
  };
}
function otherEditor() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (
        name?.startsWith(pendingPrefix) &&
        !editors.has(name) &&
        Number(localStorage.getItem(name)) > Date.now()
      )
        return true;
    }
  } catch {
    /* An unavailable store cannot tell us whether there is another editor. */
  }
  return false;
}
async function exclusive(work: () => void) {
  if (typeof globalThis.navigator?.locks?.request === 'function')
    return navigator.locks.request(key, { mode: 'exclusive' }, work);
  if (typeof window === 'undefined') return work();
  if (!globalThis.indexedDB)
    throw Error('浏览器无法协调多个页面，请下载修改副本并更换支持本地存储的浏览器');
  // A read/write transaction serializes this synchronous compare-and-replace across tabs.
  await new Promise<void>((resolve, reject) => {
    const dbRequest = indexedDB.open(key + '.locks', 1);
    dbRequest.onerror = () => reject(dbRequest.error);
    dbRequest.onblocked = () => reject(Error('离线笔记暂时被占用，请稍后重试'));
    dbRequest.onupgradeneeded = () => dbRequest.result.createObjectStore('writers');
    dbRequest.onsuccess = () => {
      const db = dbRequest.result;
      try {
        const tx = db.transaction('writers', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || Error('离线写入锁失效'));
        tx.objectStore('writers').get(key).onsuccess = () => {
          try {
            work();
          } catch (e) {
            reject(e);
            tx.abort();
          }
        };
      } catch (e) {
        reject(e);
      } finally {
        db.close();
      }
    };
  });
}

function encode(bytes: Uint8Array) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
export function offlineStored() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function confirmOfflineLogout() {
  approvedSnapshot = undefined;
  const saved = offlineStored();
  const active = otherEditor();
  let pending = !!saved;
  try {
    if (saved && JSON.parse(saved).pending === false) pending = false;
  } catch {}
  if (active) {
    if (
      !confirm(
        '其他页面有尚未保存的离线输入。请先回到该页面保存。继续退出将清除共享副本，未保存的修改只能在原页面用原口令找回。仍要退出吗？',
      )
    )
      return false;
  } else if (
    (pending || offlineRecovery()) &&
    !confirm('离线笔记可能包含未同步的修改。退出将清除本机离线副本，仍要退出吗？')
  )
    return false;
  approvedSnapshot = saved;
  return true;
}
export function clearOffline() {
  sessionGeneration++;
  const current = offlineStored();
  // An update made after confirmation was not part of the user's discard decision.
  if (current && approvedSnapshot !== undefined && current !== approvedSnapshot)
    preserveOffline(current);
  else forgetRecovery();
  approvedSnapshot = undefined;
  try {
    localStorage.removeItem(key);
  } catch {}
  try {
    localStorage.setItem(offlineGenerationKey, 'logout:' + crypto.randomUUID());
  } catch {}
}
export async function unlockOffline(password: string, stored: string | null, recover = false) {
  const epoch = sessionGeneration;
  const initialGeneration = generation();
  if (!crypto.subtle) throw Error('请使用 HTTPS 或 localhost 访问离线笔记');
  if (password.length < 12) throw Error('请使用至少 12 个字符的独立离线口令');
  const envelope = stored ? JSON.parse(stored) : undefined;
  const salt = envelope ? decode(envelope.salt) : crypto.getRandomValues(new Uint8Array(16));
  const secret = await derive(password, salt);
  let notes: OfflineNote[] = [];
  if (envelope) {
    const bytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decode(envelope.iv) },
      secret,
      decode(envelope.payload),
    );
    notes = JSON.parse(new TextDecoder().decode(bytes));
  }
  // Recovery copies are allowed to create a new empty vault, never to overwrite another vault.
  if (recover) stored = null;
  const valid = () => sessionGeneration === epoch && generation() === initialGeneration;
  if (!valid() || (!recover && offlineStored() !== stored))
    throw Error('其他页面已更改离线笔记，请重新解锁');
  async function encrypt(items: OfflineNote[]) {
    const pending = items.some((n) => n.changed);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      secret,
      new TextEncoder().encode(JSON.stringify(items)),
    );
    return JSON.stringify({
      pending,
      salt: encode(salt),
      iv: encode(iv),
      payload: encode(new Uint8Array(payload)),
    });
  }
  return {
    notes,
    encrypt,
    isCurrent: () => valid() && offlineStored() === stored,
    async seal(items: OfflineNote[]) {
      const expected = stored;
      const result = await encrypt(items);
      await exclusive(() => {
        if (!valid() || offlineStored() !== expected)
          throw Error('其他页面已更改离线笔记，请下载修改副本并重新解锁');
        localStorage.setItem(key, result);
        if (!valid()) {
          if (offlineStored() === result) localStorage.removeItem(key);
          throw Error('账号已退出，请保留修改副本');
        }
        stored = result;
      });
    },
  };
}
