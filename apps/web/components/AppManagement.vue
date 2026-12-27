<script setup lang="ts">
import { ref } from 'vue';
import { asyncPanel } from '../async-panel';
import type { WorkspaceRoute } from '../navigation';
import AppSectionNav from './AppSectionNav.vue';
import './settings/settings.css';
const StorageSettings = asyncPanel(() => import('./StorageSettings.vue'));
const OrganizationOperations = asyncPanel(() => import('./settings/OrganizationOperations.vue'));
const TransferPanel = asyncPanel(() => import('./settings/TransferPanel.vue'));
const ShareManagement = asyncPanel(() => import('./settings/ShareManagement.vue'));
const ResourcePublication = asyncPanel(() => import('./ResourcePublication.vue'));
defineProps<{ destination: WorkspaceRoute }>();
const emit = defineEmits<{
  go: [route: WorkspaceRoute];
  settings: [id: string];
  open: [id: string];
  changed: [];
}>();
const panel = ref<{ hasUnsavedChanges?(): boolean; requestLeave?(): boolean }>();
defineExpose({
  hasUnsavedChanges: () => !!panel.value?.hasUnsavedChanges?.(),
  requestLeave: () => panel.value?.requestLeave?.() ?? true,
});
</script>
<template>
  <section class="app-management settings-workspace">
    <AppSectionNav
      :destination="destination"
      @go="emit('go', $event)"
      @settings="emit('settings', $event)"
    />
    <div class="settings-stack">
      <template v-if="destination.tool === 'storage'">
        <section class="settings-card"><StorageSettings /></section>
        <OrganizationOperations ref="panel" @changed="emit('changed')" />
      </template>
      <TransferPanel
        v-else-if="destination.tool === 'transfer'"
        ref="panel"
        @open-note="emit('open', $event)"
        @changed="emit('changed')"
      />
      <ShareManagement v-else-if="destination.tool === 'shares'" ref="panel" />
      <ResourcePublication
        v-else-if="destination.tool === 'folders'"
        ref="panel"
        folder=""
        inline
      />
    </div>
  </section>
</template>
<style scoped>
.app-management {
  width: 100%;
  max-width: 1160px;
  min-width: 0;
  flex: none;
  margin-inline: auto;
  padding: var(--ui-gutter);
  overflow-wrap: anywhere;
  color: var(--text);
}
</style>
