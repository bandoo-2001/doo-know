import { readonly, ref } from 'vue';

import { knownApp, type WorkspaceAppId } from './app-catalog';
export * from './app-catalog';
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;
const mutable = ref<WorkspaceAppId[]>([]);
export const pinnedApps = readonly(mutable);
let storage: PreferenceStorage | undefined;
let accountKey = '';
const favorite = ref<WorkspaceAppId>();
export const mobileFavorite = readonly(favorite);
export function initializeAppShortcuts(accountId: string, selectedStorage?: PreferenceStorage) {
  accountKey = 'dooknow.app-shortcuts.v1:' + encodeURIComponent(accountId || 'guest');
  storage = undefined;
  mutable.value = [];
  favorite.value = undefined;
  try {
    storage = selectedStorage || globalThis.localStorage;
    const saved: unknown = JSON.parse(storage?.getItem(accountKey) || 'null');
    if (Array.isArray(saved)) mutable.value = [...new Set(saved.filter(knownApp))];
    const shortcut = storage?.getItem(accountKey + ':mobile');
    if (knownApp(shortcut)) favorite.value = shortcut;
  } catch {}
}
/** Returns false when only the current session can retain the change. */
export function setAppPinned(id: WorkspaceAppId, pinned: boolean): boolean {
  if (!knownApp(id)) return false;
  if (pinned) {
    if (!mutable.value.includes(id)) mutable.value = [...mutable.value, id];
  } else mutable.value = mutable.value.filter((app) => app !== id);
  return persistPins();
}
export function moveAppPin(id: WorkspaceAppId, step: -1 | 1) {
  const index = mutable.value.indexOf(id);
  if (index < 0 || !mutable.value[index + step]) return false;
  mutable.value.splice(index, 1);
  mutable.value.splice(index + step, 0, id);
  return persistPins();
}
export function setMobileFavorite(id?: WorkspaceAppId) {
  if (id !== undefined && !knownApp(id)) return false;
  favorite.value = id;
  try {
    if (!storage) return false;
    storage.setItem(accountKey + ':mobile', id || '');
    return true;
  } catch {
    return false;
  }
}
function persistPins() {
  try {
    if (!storage) return false;
    storage.setItem(accountKey, JSON.stringify(mutable.value));
    return true;
  } catch {
    return false;
  }
}
export { provideShortcuts } from './object-shortcuts';
