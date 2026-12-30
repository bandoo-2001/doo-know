<script setup lang="ts">
import { ref } from 'vue';
import { asyncPanel } from '../async-panel';
import type { WorkspaceRoute } from '../navigation';
import AppSectionNav from './AppSectionNav.vue';
import './settings/settings.css';
const ShareManagement = asyncPanel(() => import('./settings/ShareManagement.vue'));
const ResourcePublication = asyncPanel(() => import('./ResourcePublication.vue'));
defineProps<{ destination: WorkspaceRoute }>();
const emit = defineEmits<{
  go: [route: WorkspaceRoute];
}>();
const panel = ref<{ hasUnsavedChanges?(): boolean; requestLeave?(): boolean }>();
defineExpose({
  hasUnsavedChanges: () => !!panel.value?.hasUnsavedChanges?.(),
  requestLeave: () => panel.value?.requestLeave?.() ?? true,
});
</script>
<template>
  <section class="app-section-page app-management settings-workspace">
    <AppSectionNav :destination="destination" @go="emit('go', $event)" />
    <div class="settings-stack">
      <ShareManagement v-if="destination.tool === 'shares'" ref="panel" />
      <ResourcePublication
        v-else-if="destination.tool === 'folders'"
        ref="panel"
        folder=""
        inline
      />
    </div>
  </section>
</template>
