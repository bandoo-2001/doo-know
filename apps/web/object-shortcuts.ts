import {
  computed,
  inject,
  onScopeDispose,
  provide,
  ref,
  watch,
  type InjectionKey,
  type Ref,
} from 'vue';
import type { StudioCatalog, StudioTarget } from '../../shared/studio-targets';
import type { AppDestination } from './app-catalog';
import type { DraftScope } from './drafts';
import { api } from './api';

function createShortcuts(
  identity: Readonly<Ref<DraftScope | undefined>>,
  open: (route: AppDestination) => void,
) {
  const catalog = ref<StudioTarget[]>([]),
    ids = ref<string[]>([]),
    loading = ref(false),
    error = ref('');
  let storageKey = '',
    epoch = 0;
  const pinned = computed(() =>
    ids.value
      .map((id) => catalog.value.find((item) => item.id === id))
      .filter((i): i is StudioTarget => !!i),
  );
  const missing = computed(() =>
    catalog.value.length || storageKey
      ? ids.value.filter((id) => !catalog.value.some((target) => target.id === id)).length
      : 0,
  );
  let lastSaved: string | null | undefined;
  function syncPins() {
    if (!storageKey) return;
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === lastSaved) return;
      const data: unknown = JSON.parse(saved || '[]');
      if (Array.isArray(data)) {
        ids.value = [
          ...new Set(
            data.filter((id): id is string => typeof id === 'string' && id.startsWith('project:')),
          ),
        ];
        lastSaved = saved;
      }
    } catch {
      /* Retain session pins when browser storage is unavailable. */
    }
  }
  const changed = (event: StorageEvent) => {
    if (event.key !== null && event.key !== storageKey) return;
    syncPins();
    if (missing.value) void refresh();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener?.('storage', changed);
    onScopeDispose(() => window.removeEventListener?.('storage', changed));
  }
  function persist() {
    try {
      if (!storageKey) return;
      const next = JSON.stringify(ids.value);
      localStorage.setItem(storageKey, next);
      lastSaved = next;
    } catch {
      error.value = '当前浏览器只能在本次使用中记住固定项。';
    }
  }
  function toggle(item: StudioTarget) {
    syncPins();
    const list = ids.value.filter((id) => id !== item.id);
    if (list.length === ids.value.length) list.push(item.id);
    ids.value = list;
    persist();
  }
  function clean() {
    ids.value = pinned.value.map((i) => i.id);
    persist();
  }
  async function refresh() {
    const ticket = ++epoch;
    if (!identity.value) return;
    error.value = '';
    loading.value = true;
    try {
      const response = await api<StudioCatalog>('/api/studio/catalog');
      if (ticket !== epoch) return;
      const key = 'dooknow.object-pins.v1:' + response.scope;
      if (storageKey !== key) {
        storageKey = key;
        lastSaved = undefined;
        ids.value = [];
        syncPins();
      }
      catalog.value = response.items;
    } catch {
      if (ticket === epoch) error.value = '暂时无法读取项目';
    } finally {
      if (ticket === epoch) loading.value = false;
    }
  }
  watch(
    () => identity.value && JSON.stringify(identity.value),
    () => {
      epoch++;
      storageKey = '';
      catalog.value = [];
      ids.value = [];
      loading.value = false;
      error.value = '';
      if (identity.value) void refresh();
    },
    { immediate: true },
  );
  return { catalog, pinned, ids, loading, error, missing, toggle, clean, refresh, open };
}
const key: InjectionKey<ReturnType<typeof createShortcuts>> = Symbol('studio-shortcuts');
export function provideShortcuts(...args: Parameters<typeof createShortcuts>) {
  const controller = createShortcuts(...args);
  provide(key, controller);
  return controller;
}
export const useShortcuts = () => inject(key, undefined);
