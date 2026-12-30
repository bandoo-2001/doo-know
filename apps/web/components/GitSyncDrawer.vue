<script setup lang="ts">
import { computed, ref } from 'vue';
import { asyncPanel } from '../async-panel';
import { GitCommitForm } from '../git/commit-form';
import SettingsOverlay from './settings/SettingsOverlay.vue';
import SettingsTabs from './settings/SettingsTabs.vue';
import Icon from './Icon.vue';

const GitRemotePanel = asyncPanel(() => import('./GitRemotePanel.vue'));
const show = defineModel<boolean>('show', { required: true });
const emit = defineEmits<{ 'return-save': [] }>();
const tabs = [
  { key: 'sync', label: '云端同步', icon: 'cloud' },
  { key: 'commit', label: '提交全部变更', icon: 'commit' },
] as const;
const tab = ref<'sync' | 'commit'>('sync');
const overlay = ref<InstanceType<typeof SettingsOverlay>>();
const remoteBusy = ref(false),
  remoteDirty = ref(false);
const commitBusy = ref(false),
  commitDirty = ref(false);
const busy = computed(() => remoteBusy.value || commitBusy.value);

function reset() {
  tab.value = 'sync';
  remoteBusy.value = remoteDirty.value = commitBusy.value = commitDirty.value = false;
}
defineExpose({ close: () => overlay.value?.close() });
</script>

<template>
  <SettingsOverlay
    ref="overlay"
    class="git-sync-drawer"
    v-model:show="show"
    title="同步与提交"
    icon="git-branch"
    kind="drawer"
    :width="820"
    :busy="busy"
    :dirty="remoteDirty || commitDirty"
    @after-leave="reset"
  >
    <SettingsTabs
      v-if="show"
      v-model="tab"
      :tabs="tabs"
      :locked="busy || remoteDirty"
      class="git-sync-tabs"
      label="同步与提交"
    >
      <template #label="{ tab: item }">
        <Icon v-if="item.icon" :name="item.icon" :size="16" />{{ item.label }}
      </template>
      <template #sync>
        <!-- Reload the repository status on return from a local commit. -->
        <GitRemotePanel
          v-if="tab === 'sync'"
          inline
          @return-save="emit('return-save')"
          @busy-change="remoteBusy = $event"
          @dirty-change="remoteDirty = $event"
        />
      </template>
      <template #commit>
        <GitCommitForm @busy-change="commitBusy = $event" @dirty-change="commitDirty = $event" />
      </template>
    </SettingsTabs>
  </SettingsOverlay>
</template>

<style>
.git-sync-drawer .settings-overlay-header {
  align-items: center;
  padding: 14px 22px;
}
.git-sync-drawer .settings-overlay-close {
  margin-block: 0;
}
.git-sync-drawer .git-sync-tabs .settings-tab-bar {
  display: flex;
  gap: 4px;
  padding: 4px;
  margin: 0 0 16px;
  border: 0;
  border-radius: 10px;
  background: var(--surface-soft);
}
.git-sync-drawer .git-sync-tabs .settings-tab-bar button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 5px;
  border: 0;
  border-radius: 7px;
  white-space: nowrap;
  font-size: 13px;
}
.git-sync-drawer .git-sync-tabs .settings-tab-bar button[aria-selected='true'] {
  color: var(--blue);
  background: var(--panel);
  box-shadow: 0 1px 4px #13265314;
}
.git-sync-drawer .git-sync-tabs .settings-tab-bar button:disabled {
  cursor: default;
  opacity: 0.55;
}
@media (max-width: 600px) {
  .git-sync-drawer .settings-overlay-header {
    padding: 8px 14px;
    gap: 8px;
  }
  .git-sync-drawer .settings-overlay-icon {
    flex-basis: 32px;
    width: 32px;
    height: 32px;
  }
  .git-sync-drawer .settings-overlay-body {
    padding: 12px 14px max(12px, env(safe-area-inset-bottom));
  }
  .git-sync-drawer .git-sync-tabs .settings-tab-bar {
    margin-bottom: 10px;
  }
  .git-sync-tabs .git-remote-panel {
    gap: 10px;
  }
  .git-sync-tabs .git-remote-panel > .remote-heading {
    flex-flow: row wrap;
    align-items: center;
    gap: 6px;
  }
  .git-sync-tabs .remote-heading .settings-section-title {
    font-size: 15px;
    margin: 0;
  }
  .git-sync-tabs .remote-status > p {
    margin: 0;
  }
  .git-sync-tabs .remote-status > p + p {
    margin-top: 4px;
  }
  .git-sync-tabs .git-remote-panel .settings-action-card-with-icon {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 12px;
  }
  .git-sync-tabs .settings-action-icon {
    display: none;
  }
}
@media (max-width: 360px) {
  .git-sync-drawer .git-sync-tabs .settings-tab-bar button {
    font-size: 12px;
    gap: 4px;
  }
}
</style>
