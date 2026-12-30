<script setup lang="ts">
import { Modal as AModal } from 'ant-design-vue';
import {
  mobileFavorite,
  railEditorOpen,
  workspaceApps,
  secondaryApps,
  type WorkspaceAppId,
} from '../app-shortcuts';
import ObjectShortcuts from './ObjectShortcuts.vue';
import Icon from './Icon.vue';
defineProps<{ compact: boolean; settings: boolean; pinnedApps: readonly WorkspaceAppId[] }>();
const emit = defineEmits<{
  open: [id: WorkspaceAppId];
  collection: [kind: 'recent' | 'favorites'];
  pin: [id: WorkspaceAppId];
  favorite: [id?: WorkspaceAppId];
  close: [];
}>();
</script>
<template>
  <AModal
    :open="true"
    :title="settings ? '导航设置' : '更多功能'"
    :width="440"
    :footer="null"
    centered
    @cancel="emit('close')"
  >
    <div class="navigation-tools">
      <template v-if="!settings">
        <div class="tool-option" v-for="item in secondaryApps" :key="item.id">
          <button
            class="destination"
            @click="
              emit('close');
              emit('open', item.id);
            "
          >
            <Icon :name="item.icon" />{{ item.name }}
          </button>
          <button
            v-if="!compact"
            class="toggle"
            :aria-pressed="pinnedApps.includes(item.id)"
            :aria-label="(pinnedApps.includes(item.id) ? '取消固定' : '固定') + item.name"
            @click="emit('pin', item.id)"
          >
            {{ pinnedApps.includes(item.id) ? '取消固定' : '固定到侧栏' }}
          </button>
        </div>
        <div class="tool-option">
          <button
            class="destination"
            @click="
              emit('close');
              emit('collection', 'recent');
            "
          >
            <Icon name="clock" />最近修改
          </button>
          <button
            class="destination"
            @click="
              emit('close');
              emit('collection', 'favorites');
            "
          >
            <Icon name="star" />我的收藏
          </button>
        </div>
        <button
          v-if="!compact"
          class="destination"
          @click="
            emit('close');
            railEditorOpen = true;
          "
        >
          <Icon name="sidebar" />自定义侧栏
        </button>
      </template>
      <template v-else>
        <p>选择底栏第三个入口，其他功能仍可从「更多」打开。</p>
        <div class="tool-option" v-for="item in workspaceApps" :key="item.id">
          <button
            class="destination"
            :aria-pressed="(mobileFavorite || 'projects') === item.id"
            @click="emit('favorite', item.id === 'projects' ? undefined : item.id)"
          >
            <Icon :name="item.icon" />{{ item.name }}
            <Icon v-if="(mobileFavorite || 'projects') === item.id" name="check" />
          </button>
        </div>
      </template>
      <ObjectShortcuts @navigate="emit('close')" />
    </div>
  </AModal>
</template>
<style scoped>
.navigation-tools {
  max-height: min(70dvh, 590px);
  overflow: auto;
  color: var(--text);
  padding: 2px;
}
.tool-option,
.navigation-tools .destination {
  display: flex;
  align-items: center;
  gap: 10px;
}
.navigation-tools button {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  min-height: 44px;
  border-radius: var(--ui-radius);
  padding: 8px 10px;
  text-align: left;
  font: inherit;
}
.navigation-tools .destination {
  flex: 1;
  font-size: 15px;
}
.navigation-tools .toggle {
  font-size: 13px;
  color: var(--muted);
}
.navigation-tools button:hover,
.navigation-tools button[aria-pressed='true'] {
  background: var(--blue-soft);
  color: var(--blue);
}
.navigation-tools .object-pins {
  margin: 12px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
</style>
