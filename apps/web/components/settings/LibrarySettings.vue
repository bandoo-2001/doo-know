<script setup lang="ts">
import Icon from '../Icon.vue';
import { computed, onMounted, ref, watch } from 'vue';
import { Alert as AAlert, Button as AButton } from 'ant-design-vue';
import { api } from '../../api';
import type { ManagementOverview } from '../../../../shared/management-contracts';
import StorageSettings from '../StorageSettings.vue';
import SettingsTabs from './SettingsTabs.vue';
import type { LibraryTab } from '../../../../shared/settings-contracts';
import type { MediaSource } from '../../studio/media-source';
import { asyncPanel } from '../../async-panel';
import TransferPanel from './TransferPanel.vue';
import OrganizationOperations from './OrganizationOperations.vue';
const LibraryReview = asyncPanel(() => import('../../studio/LibraryReview.vue'));
const tabs = [
  { key: 'files', label: '资料管理' },
  { key: 'storage', label: '存储与整理' },
  { key: 'audit', label: '文件检查' },
] as const;
const activeTab = defineModel<LibraryTab>({ default: 'files' });
const emit = defineEmits<{
  'open-note': [id: string];
  'open-file': [id: string, page?: number];
  recognize: [source: MediaSource];
  changed: [];
  'open-git': [];
}>();
type Editor = { requestLeave?: () => boolean; hasUnsavedChanges?: () => boolean };
const transfer = ref<Editor>(),
  storage = ref<Editor>(),
  audit = ref<Editor>();
const editors = computed(() => [transfer.value, storage.value, audit.value]);
defineExpose({
  hasUnsavedChanges: () => editors.value.some((item) => item?.hasUnsavedChanges?.()),
  requestLeave: () => editors.value.every((item) => item?.requestLeave?.() !== false),
});
const scope = ref(''),
  scopeError = ref('');
async function loadScope() {
  scopeError.value = '';
  try {
    scope.value = (await api<{ scope: string }>('/api/studio/revision')).scope;
  } catch {
    scopeError.value = '无法确认当前知识库，暂时不能检查文件。';
  }
}
watch(
  activeTab,
  (tab) => {
    if (tab === 'audit' && !scope.value) void loadScope();
  },
  { immediate: true },
);
const state = ref<ManagementOverview>(),
  error = ref(''),
  busy = ref(false);
async function load() {
  busy.value = true;
  error.value = '';
  try {
    state.value = await api<ManagementOverview>('/api/manage/overview');
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
onMounted(() => void load());
</script>
<template>
  <SettingsTabs
    v-model="activeTab"
    :tabs="tabs"
    label="知识库管理选项"
    panel-class="settings-stack"
  >
    <template #default="{ tab }">
      <template v-if="tab.key === 'files'">
        <section class="settings-card library-current">
          <div class="settings-item-header">
            <div>
              <h2 class="settings-section-title"><Icon name="book" :size="18" />当前知识库</h2>
            </div>
            <AButton size="small" :loading="busy" @click="load"
              ><template #icon
                ><Icon class="settings-button-icon" name="refresh" :size="15" /></template
              >刷新信息</AButton
            >
          </div>
          <AAlert v-if="error" type="error" :message="error" />
          <p v-if="busy && !state" role="status">正在读取知识库信息…</p>
          <template v-if="state">
            <div class="library-identity">
              <strong>{{ state.library.name || '尚未绑定知识库' }}</strong>
              <span class="settings-indicator" :class="{ ready: state.library.ready }">{{
                state.library.ready ? '知识库可用' : '知识库暂时不可用'
              }}</span>
            </div>
            <div class="library-links">
              <details>
                <summary>服务器上的原文目录</summary>
                <p>
                  <code>{{ state.library.path || '尚未绑定目录' }}</code>
                </p>
                <p class="settings-muted">
                  目录绑定由部署配置管理。迁移可以先导出或恢复到独立副本，核验后再更新服务配置。
                </p>
              </details>
              <AButton type="link" size="small" @click="emit('open-git')">打开 Git 设置</AButton>
            </div>
          </template>
        </section>
        <TransferPanel
          ref="transfer"
          @open-note="emit('open-note', $event)"
          @changed="emit('changed')"
        />
      </template>
      <template v-else-if="tab.key === 'storage'">
        <section class="settings-card"><StorageSettings /></section>
        <OrganizationOperations ref="storage" @changed="emit('changed')" />
      </template>
      <section v-else>
        <div v-if="scopeError" role="alert">
          {{ scopeError }} <AButton @click="loadScope">重试</AButton>
        </div>
        <p v-else-if="!scope" role="status">正在读取知识库信息…</p>
        <div v-else class="studio">
          <LibraryReview
            ref="audit"
            section="文件检查"
            :scope="scope"
            @recognize="emit('recognize', $event)"
            @open="emit('open-note', $event)"
            @file="(id, page) => emit('open-file', id, page)"
          />
        </div>
      </section>
    </template>
  </SettingsTabs>
</template>

<style scoped>
.library-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin: 8px 0;
}
.library-identity strong {
  font-size: 18px;
  overflow-wrap: anywhere;
}
.library-links {
  display: flex;
  align-items: start;
  flex-wrap: wrap;
  gap: 6px 16px;
  justify-content: space-between;
}
.library-current .library-links details {
  min-width: 0;
  margin: 0;
  flex: 1 1 176px;
}
.library-current .library-links {
  border-top: 1px solid var(--border);
  padding-top: 10px;
}
</style>
