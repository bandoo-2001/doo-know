<script setup lang="ts">
import { computed } from 'vue';
import type { WorkspaceRoute } from '../navigation';
import { sectionGroup } from '../studio/pages';
import Icon from './Icon.vue';
const props = defineProps<{ destination: WorkspaceRoute; backLabel?: string }>();
const emit = defineEmits<{ go: [next: WorkspaceRoute]; settings: [id: string] }>();
const compactLabels: Record<string, string> = {
  公开范围: '概览',
  分享链接: '链接',
  已发布目录: '目录',
  文件检查: '检查',
  图片识别: '识别',
  存储与整理: '整理',
};
const group = computed(() => sectionGroup(props.destination));
</script>
<template>
  <header class="app-section-head">
    <div class="app-heading studio-head">
      <button type="button" class="back-apps" @click="emit('go', {})">
        <Icon name="back" :size="15" />{{ backLabel || '应用' }}
      </button>
      <h1>{{ group.title }}</h1>
      <div class="app-actions"><slot /></div>
    </div>
    <nav
      v-if="group.tabs.length"
      :aria-label="group.title + '功能'"
      class="app-section-tabs"
      :class="{ 'compact-tabs': destination.app === 'blog' || destination.app === 'library' }"
    >
      <button
        v-for="tab in group.tabs"
        :key="tab.label"
        type="button"
        :aria-label="tab.label"
        :title="tab.label"
        :aria-pressed="destination.tool === tab.tool"
        @click="
          tab.tool !== destination.tool && emit('go', { app: destination.app, tool: tab.tool })
        "
      >
        <template v-if="compactLabels[tab.label]">
          <span class="full">{{ tab.label }}</span>
          <span class="short">{{ compactLabels[tab.label] }}</span>
        </template>
        <span v-else>{{ tab.label }}</span>
      </button>
      <button
        v-if="destination.tool === 'planner'"
        type="button"
        @click="emit('go', { app: 'to-doo', appSection: 'stats' })"
      >
        统计与复盘
      </button>
      <button
        v-if="destination.app === 'library'"
        type="button"
        title="库设置"
        aria-label="库设置"
        @click="emit('settings', 'library')"
      >
        <Icon name="settings" :size="16" /><span class="full">库设置</span>
      </button>
    </nav>
  </header>
</template>
<style scoped>
.app-section-head {
  margin-bottom: var(--ui-gap);
  color: var(--text);
}
.app-heading,
.app-actions,
.app-section-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.app-heading h1 {
  font-size: clamp(19px, 2vw, 26px);
  line-height: 1.4;
  margin: 0;
  font-weight: 670;
}
.app-actions {
  margin-left: auto;
  min-width: 0;
  gap: 6px;
  color: var(--muted);
  font-size: 13px;
}
.app-section-head .app-heading button,
.app-section-head .app-section-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: max(38px, var(--ui-control));
  padding: 5px 12px;
  line-height: 1.4;
  font-size: 14px;
  font-weight: 500;
  background: transparent;
  color: var(--muted);
  border: none;
  border-radius: 8px;
  cursor: pointer;
}
.app-section-head .app-heading .back-apps {
  padding-inline: 0 8px;
  color: var(--blue);
}
.app-section-head .app-heading .back-apps:hover,
.app-actions :deep(button:enabled:hover) {
  background: var(--blue-soft);
  color: var(--blue);
}
.app-section-head .app-actions :deep(button) {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  padding: 4px;
  min-width: max(38px, var(--ui-control));
  min-height: max(38px, var(--ui-control));
  background: transparent;
  color: var(--muted);
  border: none;
}
.app-section-head button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}
.app-section-tabs {
  gap: 4px;
  border-bottom: 1px solid var(--border);
  padding-block: 8px;
}
.app-section-head .app-section-tabs button:is([aria-pressed='true'], :hover) {
  color: var(--blue);
  background: var(--blue-soft);
}
.app-section-head .app-section-tabs button[aria-pressed='true'] {
  font-weight: 630;
}
@media (max-width: 720px) {
  .app-section-head .app-section-tabs button {
    padding: 6px 9px;
    min-height: 44px;
  }
  .app-heading {
    gap: 4px;
  }
  .app-heading .app-actions {
    gap: 2px;
  }
  .app-section-tabs {
    padding-block: 4px;
  }
}
.app-section-tabs .short {
  display: none;
}
@media (max-width: 510px) {
  .compact-tabs .full {
    display: none;
  }
  .compact-tabs .short {
    display: inline;
  }
  .app-section-tabs.compact-tabs {
    gap: 2px;
    padding-block: 0 5px;
  }
  .app-section-head .app-section-tabs.compact-tabs button {
    flex: auto;
    min-width: 36px;
    padding: 6px 4px;
  }
}
@media (max-width: 370px) {
  .app-heading h1 {
    font-size: 17px;
  }
  .app-section-head .app-heading .back-apps {
    padding-right: 4px;
  }
  .app-heading .app-actions {
    gap: 0;
  }
}
</style>
