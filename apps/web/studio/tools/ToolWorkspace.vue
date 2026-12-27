<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { api } from '../../api';
import { copyText } from '../../copy-text';
import type { ToolData } from '../../../../shared/personal-tools';
import type { WorkspaceRoute } from '../../navigation';
import Icon from '../../components/Icon.vue';
import ToolBoard from './ToolBoard.vue';
const props = defineProps<{ id: string; viewId?: string }>();
const emit = defineEmits<{
  go: [route: WorkspaceRoute];
  'select-view': [viewId?: string, replace?: boolean];
}>();
const data = ref<ToolData>();
const busy = ref(false),
  message = ref(''),
  error = ref('');
const board = ref<InstanceType<typeof ToolBoard>>();
const controller = new AbortController();
async function load() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    data.value = await api<ToolData>(
      '/api/studio/tools/' + encodeURIComponent(props.id),
      'GET',
      undefined,
      { signal: controller.signal },
    );
  } catch (e) {
    error.value = (e as Error).message;
    data.value = undefined;
  } finally {
    busy.value = false;
  }
}
async function copy() {
  const url = new URL(location.pathname, location.origin);
  url.search = new URLSearchParams({ view: 'apps', app: 'light-apps', run: props.id }).toString();
  if (props.viewId) url.searchParams.set('toolView', props.viewId);
  try {
    await copyText(url.href);
    message.value = '已复制工具地址，仅登录当前知识库后可用。';
  } catch {
    message.value = '请复制地址栏中的工具地址。';
  }
}
onMounted(load);
onBeforeUnmount(() => controller.abort());
defineExpose({
  hasUnsavedChanges: () => !!board.value?.hasUnsavedChanges(),
  requestLeave: () => board.value?.requestLeave() ?? true,
});
</script>
<template>
  <section class="personal-tool" aria-label="个人工具">
    <nav aria-label="工具操作">
      <button type="button" class="back-tools" @click="emit('go', { app: 'light-apps' })">
        <Icon name="back" :size="16" />我的工具
      </button>
      <button
        type="button"
        v-if="data"
        @click="emit('go', { app: 'database', database: data.database, table: data.table })"
      >
        <Icon name="table" :size="16" />数据表
      </button>
      <button type="button" @click="emit('go', { app: 'light-apps', form: id })">
        <Icon name="settings" :size="16" />设计与授权
      </button>
      <button type="button" aria-label="复制工具地址" title="复制工具地址" @click="copy">
        <Icon name="link" :size="17" />
      </button>
      <button
        type="button"
        aria-label="刷新工具"
        title="刷新工具"
        :disabled="busy"
        @click="(!board || board.requestLeave()) && load()"
      >
        <Icon name="refresh" :size="16" />
      </button>
    </nav>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy || message" role="status">{{ busy ? '载入工具中…' : message }}</p>
    <ToolBoard
      v-if="data && !busy"
      ref="board"
      :data="data"
      :view-id="viewId"
      @select-view="(view, replace) => emit('select-view', view, replace)"
      @refresh="load"
      @flow="(event) => emit('go', { app: 'light-apps', event })"
    />
  </section>
</template>
<style scoped>
.personal-tool {
  width: 100%;
  max-width: 1210px;
  min-width: 0;
  flex: none;
  margin-inline: auto;
  padding: 12px var(--ui-gutter) max(26px, env(safe-area-inset-bottom));
  color: var(--text);
}
.personal-tool nav {
  display: flex;
  gap: 5px;
  align-items: center;
  flex-wrap: wrap;
  margin: 0 0 12px;
}
.personal-tool nav button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: var(--muted);
  border: 0;
  background: none;
  padding: 7px 10px;
  min-height: 40px;
  cursor: pointer;
  border-radius: 8px;
  font: inherit;
  font-size: 14px;
}
.personal-tool nav button:hover {
  color: var(--blue);
  background: var(--blue-soft);
}
.personal-tool nav .back-tools {
  color: var(--blue);
  margin-right: auto;
  padding-left: 0;
}
.personal-tool p {
  font-size: 14px;
  color: var(--muted);
}
.personal-tool [role='alert'] {
  color: var(--ui-danger-text);
}
@media (max-width: 540px) {
  .personal-tool nav {
    gap: 1px;
  }
  .personal-tool nav button {
    font-size: 13px;
    padding: 6px;
    min-width: 32px;
    min-height: 42px;
    gap: 3px;
  }
}
@media (max-width: 380px) {
  .personal-tool nav button:nth-child(2) svg,
  .personal-tool nav button:nth-child(3) svg {
    display: none;
  }
}
</style>
