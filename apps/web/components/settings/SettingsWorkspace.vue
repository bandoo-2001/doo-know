<script setup lang="ts">
import { asyncPanel } from '../../async-panel';
import { computed, ref } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import Icon from '../Icon.vue';
import type { MediaSource } from '../../studio/media-source';
import type { LibraryTab, SettingsSection } from '../../../../shared/settings-contracts';
import { settingsSections } from '../../settings';
const EditorSettings = asyncPanel(() => import('./EditorSettings.vue'));
const LibrarySettings = asyncPanel(() => import('./LibrarySettings.vue'));
const GitSettings = asyncPanel(() => import('./GitSettings.vue'));
const SearchSettings = asyncPanel(() => import('./SearchSettings.vue'));
const AiSettings = asyncPanel(() => import('./AiSettings.vue'));
const BackupSettings = asyncPanel(() => import('./BackupSettings.vue'));
const MCPSettings = asyncPanel(() => import('./MCPSettings.vue'));
const AccountSettings = asyncPanel(() => import('./AccountSettings.vue'));
const AboutSettings = asyncPanel(() => import('./AboutSettings.vue'));
const StatusSettings = asyncPanel(() => import('./StatusSettings.vue'));
const libraryTab = defineModel<LibraryTab>('libraryTab', { default: 'files' });
const library = ref<InstanceType<typeof LibrarySettings>>();
defineExpose({
  hasUnsavedChanges: () => !!library.value?.hasUnsavedChanges(),
  requestLeave: () => library.value?.requestLeave() !== false,
});
const props = defineProps<{
  section: SettingsSection;
  username: string;
  conflictId?: string;
  backLabel?: string;
}>();
const emit = defineEmits<{
  settings: [section: SettingsSection];
  back: [];
  'sync-settings': [];
  'open-thread': [id: string];
  logout: [];
  'open-note': [id: string];
  'open-file': [id: string, page?: number];
  recognize: [source: MediaSource];
  'preferences-changed': [];
  changed: [];
}>();
const heading = computed(
  () => settingsSections.find((entry) => entry.key === props.section) || settingsSections[0],
);
</script>
<template>
  <section class="settings-workspace settings-page" :aria-label="heading.label">
    <header class="settings-page-heading">
      <div class="settings-page-title-row">
        <h1 class="settings-title"><Icon :name="heading.icon" :size="24" />{{ heading.label }}</h1>
        <div class="settings-page-nav">
          <label class="settings-category-picker">
            <Icon name="menu" :size="16" aria-hidden="true" /><span aria-hidden="true">分类</span>
            <select
              aria-label="切换设置分类"
              :value="section"
              @change="
                emit('settings', ($event.target as HTMLSelectElement).value as SettingsSection)
              "
            >
              <option v-for="item in settingsSections" :key="item.key" :value="item.key">
                {{ item.label }}
              </option>
            </select>
          </label>
          <AButton
            class="settings-return-button"
            :aria-label="backLabel || '返回笔记'"
            @click="emit('back')"
            ><template #icon><Icon class="settings-button-icon" name="back" :size="16" /></template
            ><span class="settings-return-full">{{ backLabel || '返回笔记' }}</span
            ><span class="settings-return-short">返回</span></AButton
          >
        </div>
      </div>
      <p class="settings-page-description">{{ heading.description }}</p>
    </header>
    <EditorSettings
      v-if="section === 'editor'"
      @preferences-changed="emit('preferences-changed')"
    />
    <LibrarySettings
      v-else-if="section === 'library'"
      ref="library"
      v-model="libraryTab"
      @open-file="(id, page) => emit('open-file', id, page)"
      @recognize="emit('recognize', $event)"
      @open-git="emit('settings', 'git')"
      @open-note="emit('open-note', $event)"
      @changed="emit('changed')"
    />
    <template v-else-if="section === 'git'">
      <div>
        <AButton @click="emit('sync-settings')"
          ><Icon name="cloud" :size="16" />自动同步与隐私范围</AButton
        >
      </div>
      <GitSettings @changed="emit('changed')" />
    </template>
    <StatusSettings
      :conflict-id="conflictId"
      v-else-if="section === 'status'"
      @settings="emit('settings', $event)"
      @open-note="emit('open-note', $event)"
      @changed="emit('changed')"
    />
    <SearchSettings v-else-if="section === 'search'" @open-status="emit('settings', 'status')" />
    <AiSettings v-else-if="section === 'ai'" @open-thread="(id) => emit('open-thread', id)" />
    <BackupSettings v-else-if="section === 'backup'" @open-note="emit('open-note', $event)" />
    <MCPSettings v-else-if="section === 'mcp'" />
    <AccountSettings
      v-else-if="section === 'account'"
      :username="username"
      @logout="emit('logout')"
    />
    <AboutSettings v-else-if="section === 'about'" />
  </section>
</template>
<style src="./settings.css"></style>
