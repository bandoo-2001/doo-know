import { computed, onBeforeUnmount, onMounted, shallowRef, watch, type Ref } from 'vue';
import type { TreeEntry } from '../../shared/contracts';
import type { DraftScope } from './drafts';

const modes = ['name-asc', 'name-desc', 'modified-desc', 'modified-asc', 'manual'] as const;
export type FolderSort = (typeof modes)[number];
type Preference = { mode: FolderSort; order?: string[] };
type Preferences = Map<string, Preference>;
export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const entryParent = (entry: TreeEntry) =>
  entry.type === 'office' && !entry.relativePath ? '' : parentPath(entry.path);
const nameOrder = new Intl.Collator('zh-CN', { numeric: true });
// Only the last segment is needed. Descendant lists then survive folder moves.
const keyOf = (entry: TreeEntry) =>
  entry.type === 'office' && !entry.relativePath ? entry.path : entry.name;

export function sortSiblings(entries: TreeEntry[], pref?: Preference) {
  const mode = pref?.mode ?? 'name-asc';
  const ranks =
    mode === 'manual' && pref?.order
      ? new Map(pref.order.map((name, index) => [name, index]))
      : undefined;
  return [...entries].sort((a, b) => {
    if (ranks) {
      const rank = (ranks.get(keyOf(a)) ?? ranks.size) - (ranks.get(keyOf(b)) ?? ranks.size);
      if (rank) return rank;
    }
    if ((a.type === 'folder') !== (b.type === 'folder')) return a.type === 'folder' ? -1 : 1;
    const names = nameOrder.compare(a.name, b.name);
    if (mode === 'name-desc') return -names;
    if (mode !== 'modified-desc' && mode !== 'modified-asc') return names;
    const x = Date.parse(a.updatedAt || ''),
      y = Date.parse(b.updatedAt || '');
    if (!Number.isFinite(x) || !Number.isFinite(y))
      return Number.isFinite(x) ? -1 : Number.isFinite(y) ? 1 : names;
    return (mode === 'modified-desc' ? y - x : x - y) || names;
  });
}

export function reorderedNames(entries: TreeEntry[], path: string, anchor: string, after: boolean) {
  const index = entries.findIndex((e) => e.path === path);
  const target = entries.findIndex((e) => e.path === anchor);
  if (index < 0 || target < 0 || target === index) return;
  const insert = target + Number(after) - Number(index < target);
  if (insert === index) return;
  const names = entries.map(keyOf);
  names.splice(insert, 0, ...names.splice(index, 1));
  return names;
}

export function relocatePreferences(prefs: Preferences, from: string, to: string) {
  const sourceParent = parentPath(from),
    targetParent = parentPath(to);
  const oldName = from.slice(from.lastIndexOf('/') + 1),
    newName = to.slice(to.lastIndexOf('/') + 1);
  const next: Preferences = new Map();
  for (const [path, pref] of prefs) {
    if (path === to || path.startsWith(to + '/')) continue;
    if (path === from || path.startsWith(from + '/')) {
      next.set(to + path.slice(from.length), pref);
    } else if (pref.order && (path === sourceParent || path === targetParent)) {
      const order = pref.order
        .filter((name) => path !== targetParent || name !== newName)
        .flatMap((name) =>
          path !== sourceParent || name !== oldName
            ? [name]
            : sourceParent === targetParent
              ? [newName]
              : [],
        );
      next.set(path, { ...pref, order });
    } else next.set(path, pref);
  }
  return next;
}

function readPreferences(key: string): Preferences {
  const result: Preferences = new Map();
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(rows))
      for (const row of rows) {
        if (!Array.isArray(row) || typeof row[0] !== 'string' || !modes.includes(row[1]?.mode))
          continue;
        const { mode, order } = row[1];
        if (
          order !== undefined &&
          (!Array.isArray(order) || order.some((n) => typeof n !== 'string'))
        )
          continue;
        result.set(row[0], { mode, order });
      }
  } catch {}
  return result;
}

export function useLibraryOrder(
  scope: Readonly<Ref<DraftScope | undefined>>,
  folder: Ref<string>,
  tell: (s: string) => void,
) {
  const storageKey = computed(
    () =>
      scope.value &&
      'dooknow.library-order:' + JSON.stringify([scope.value.ownerId, scope.value.knowledgeId]),
  );
  const prefs = shallowRef<Preferences>(new Map());
  function load() {
    prefs.value = storageKey.value ? readPreferences(storageKey.value) : new Map();
  }
  watch(storageKey, load, { immediate: true, flush: 'sync' });
  const storage = (e: StorageEvent) => {
    if (e.key === storageKey.value || e.key === null) load();
  };
  onMounted(() => window.addEventListener('storage', storage));
  onBeforeUnmount(() => window.removeEventListener('storage', storage));
  function save(next: Preferences) {
    prefs.value = next;
    if (!storageKey.value) return;
    try {
      localStorage.setItem(storageKey.value, JSON.stringify([...next]));
    } catch {
      tell('浏览器无法保存排序，本次调整仅在当前页面有效。');
    }
  }
  function setMode(path: string, mode: FolderSort) {
    const next = new Map(prefs.value);
    next.set(path, { ...next.get(path), mode });
    save(next);
  }
  const folderSort = computed({
    get: () => prefs.value.get(folder.value)?.mode ?? 'name-asc',
    set: (mode: FolderSort) => setMode(folder.value, mode),
  });
  const sortEntries = (entries: TreeEntry[], parent: string) =>
    sortSiblings(entries, prefs.value.get(parent));
  function reorder(
    parent: string,
    entries: TreeEntry[],
    path: string,
    anchor: string,
    after: boolean,
  ) {
    const order = reorderedNames(entries, path, anchor, after);
    if (!order) return;
    tell('已调整顺序，可在排序菜单切换排序方式');
    save(new Map(prefs.value).set(parent, { mode: 'manual', order }));
  }
  function relocated(from: string, to: string) {
    if (from !== to && prefs.value.size) save(relocatePreferences(prefs.value, from, to));
  }
  return {
    sortEntries,
    folderSort,
    reorder,
    relocated,
    setMode,
    rootManual: computed(() => prefs.value.get('')?.mode === 'manual'),
  };
}
