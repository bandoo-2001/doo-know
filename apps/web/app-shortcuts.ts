import { computed, readonly, ref, shallowRef } from 'vue';
import { knownApp, type WorkspaceAppId } from './app-catalog';
export * from './app-catalog';
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;
type Layout = { order: string[]; groups: Record<string, string> };
const defaultLayout = (): Layout => ({ order: [], groups: { divider: '' } });
const pins = ref<WorkspaceAppId[]>([]);
const layout = shallowRef(defaultLayout());
const previous = shallowRef<Layout>();
const favorite = ref<WorkspaceAppId>();
export const mobileFavorite = readonly(favorite);
export const railEditorOpen = ref(false);
export const railGroups = computed(() => layout.value.groups);
export const canUndoRail = computed(() => !!previous.value);
export const railRevision = ref(0);
export const pinnedApps = computed(() => {
  const order = layout.value.order;
  const index = (id: string) => {
    const pos = order.indexOf('app:' + id);
    return pos < 0 ? Infinity : pos;
  };
  return [...pins.value].sort((a, b) => index(a) - index(b));
});
let storage: PreferenceStorage | undefined;
let accountKey = '';
let lastPins: string | null | undefined, lastLayout: string | null | undefined;
let removeListener: (() => void) | undefined;

function parse(raw: string | null) {
  try {
    return JSON.parse(raw || 'null');
  } catch {
    return null;
  }
}
function readLayout(raw: string | null): Layout {
  const data = parse(raw);
  // Plain arrays are the original single-divider layout.
  const order = Array.isArray(data) ? data : data?.order;
  if (!Array.isArray(order)) return defaultLayout();
  const groups: Record<string, string> = {};
  for (const [key, label] of Object.entries(data.groups ?? { divider: '' })) {
    if (/^divider(?:-[a-z0-9-]+)?$/i.test(key) && typeof label === 'string')
      groups[key] = Array.from(label.trim()).slice(0, 12).join('');
  }
  return {
    order: [...new Set(order.filter((id): id is string => typeof id === 'string'))],
    groups,
  };
}
// Re-read before mutations too. Storage events may be delayed in background tabs.
export function syncDesktopRail() {
  if (!storage) return;
  try {
    const rawPins = storage.getItem(accountKey);
    const rawLayout = storage.getItem(accountKey + ':rail');
    if (rawPins === lastPins && rawLayout === lastLayout) return;
    const saved = parse(rawPins);
    if (rawPins !== lastPins)
      pins.value = Array.isArray(saved) ? [...new Set(saved.filter(knownApp))] : [];
    if (rawLayout !== lastLayout) layout.value = readLayout(rawLayout);
    lastPins = rawPins;
    lastLayout = rawLayout;
    previous.value = undefined;
    railRevision.value++;
  } catch {
    /* A private window can still use the in-memory settings. */
  }
}
function syncFavorite() {
  try {
    const id = storage?.getItem(accountKey + ':mobile');
    favorite.value = knownApp(id) ? id : undefined;
  } catch {
    /* Keep the current selection. */
  }
}
export function initializeAppShortcuts(accountId: string, selectedStorage?: PreferenceStorage) {
  removeListener?.();
  accountKey = 'dooknow.app-shortcuts.v1:' + encodeURIComponent(accountId || 'guest');
  storage = undefined;
  lastPins = lastLayout = undefined;
  pins.value = [];
  layout.value = defaultLayout();
  previous.value = undefined;
  favorite.value = undefined;
  railEditorOpen.value = false;
  try {
    storage = selectedStorage || globalThis.localStorage;
  } catch {}
  syncDesktopRail();
  syncFavorite();
  if (typeof window !== 'undefined' && window.addEventListener) {
    const update = (e: StorageEvent) => {
      if (e.key === null || e.key === accountKey || e.key === accountKey + ':rail')
        syncDesktopRail();
      if (e.key === null || e.key === accountKey + ':mobile') syncFavorite();
    };
    window.addEventListener('storage', update);
    removeListener = () => window.removeEventListener('storage', update);
  }
}

/** Fill new entries without changing the saved positions of known items and dividers. */
export function orderDesktopRail<T extends { id: string }>(items: T[]): T[] {
  if (!layout.value.order.length) return items;
  const available = new Map(items.map((item) => [item.id, item]));
  const order = layout.value.order.filter((key) => available.has(key));
  items.forEach(({ id }, index) => {
    if (order.includes(id)) return;
    const after = index ? order.indexOf(items[index - 1].id) + 1 : 0;
    order.splice(after, 0, id);
  });
  return order.map((key) => available.get(key)!);
}

// Reordering never writes pin membership. A stale tab cannot unpin another tab's apps.
function writeLayout(next: Layout, undo = false) {
  previous.value = undo ? undefined : layout.value;
  layout.value = next;
  railRevision.value++;
  try {
    if (!storage) return false;
    const raw = JSON.stringify(next);
    storage.setItem(accountKey + ':rail', raw);
    lastLayout = raw;
    return true;
  } catch {
    return false;
  }
}
export function saveDesktopRail(ids: string[], groups = layout.value.groups) {
  syncDesktopRail();
  return writeLayout({ order: [...new Set(ids)], groups: { ...groups } });
}
export function resetDesktopRail() {
  syncDesktopRail();
  return writeLayout(defaultLayout());
}
export function undoDesktopRail() {
  syncDesktopRail();
  return !previous.value || writeLayout(previous.value, true);
}
export function setAppPinned(id: WorkspaceAppId, pinned: boolean): boolean {
  if (!knownApp(id)) return false;
  syncDesktopRail();
  const list = new Set(pins.value);
  if (pinned) list.add(id);
  else list.delete(id);
  pins.value = [...list];
  previous.value = undefined;
  railRevision.value++;
  try {
    if (!storage) return false;
    const raw = JSON.stringify(pins.value);
    storage.setItem(accountKey, raw);
    lastPins = raw;
    return true;
  } catch {
    return false;
  }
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
export { provideShortcuts } from './object-shortcuts';
