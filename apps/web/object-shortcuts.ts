import { computed, inject, provide, ref, watch, type InjectionKey, type Ref } from 'vue';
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
  function persist() {
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(ids.value));
    } catch {
      error.value = '当前浏览器只能在本次使用中记住固定项。';
    }
  }
  function toggle(item: StudioTarget) {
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
        ids.value = [];
        try {
          const data = JSON.parse(localStorage.getItem(key) || '[]');
          if (Array.isArray(data))
            ids.value = [...new Set<string>(data.filter((id) => typeof id === 'string'))];
        } catch {}
      }
      catalog.value = response.items;
    } catch {
      if (ticket === epoch) error.value = '暂时无法读取项目、数据表和个人工具';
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
export const targetIcon = (item: StudioTarget) =>
  item.kind === '项目' ? 'folder' : item.kind === '个人工具' ? 'apps' : item.kind === '工具视图' ? 'filter' : 'table';
