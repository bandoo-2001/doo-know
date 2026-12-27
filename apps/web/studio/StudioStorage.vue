<script setup lang="ts">
import { computed } from 'vue';
import { Popover as APopover } from 'ant-design-vue';
import Icon from '../components/Icon.vue';
import type { DeferredTables, Studio } from '../../../shared/studio';
import { studioLimit, studioUsage } from '../../../shared/studio-integrity';
const props = defineProps<{ data: Studio; deferred?: DeferredTables }>();
const usage = computed(() => studioUsage(props.data, props.deferred));
const names = {
  projects: '项目',
  databases: '数据库与工具',
  reading: '阅读与摘录',
  layout: '工作台布局',
  edges: '关系地图',
};
const size = (v: number) =>
  v >= 1000000 ? (v / 1000000).toFixed(2) + ' MB' : Math.ceil(v / 1000) + ' KB';
</script>
<template>
  <APopover trigger="click" placement="bottomRight" title="工作台容量">
    <template #content>
      <div class="studio-quota">
        <strong
          >{{ size(usage.total) }} / {{ size(studioLimit) }} · 剩余
          {{ size(usage.remaining) }}</strong
        >
        <progress :value="usage.total" :max="studioLimit" />
        <div v-for="item in usage.sections" :key="item.key">
          <span>{{ names[item.key] }}</span
          ><b>{{ size(item.bytes) }}</b>
        </div>
        <p>仅计算当前知识库的工作台数据，包含待提交的修改。笔记原文和附件另行统计。</p>
        <p v-if="deferred">已计入 {{ Object.keys(deferred).length }} 张按需载入的数据表。</p>
      </div>
    </template>
    <button
      type="button"
      title="工作台容量"
      aria-label="工作台容量"
      class="quota-trigger"
      :class="{ warn: usage.percentage >= 80 }"
    >
      <Icon name="hard-drive" :size="16" /><span v-if="usage.percentage >= 80"
        >{{ Math.floor(usage.percentage) }}%</span
      >
    </button>
  </APopover>
</template>
<style scoped>
.studio-quota {
  width: min(268px, 75vw);
  font-size: 14px;
  line-height: 1.7;
}
.studio-quota div {
  display: flex;
  justify-content: space-between;
}
.studio-quota progress {
  width: 100%;
  accent-color: var(--blue);
}
.studio-quota p {
  font-size: 13px;
  color: var(--muted);
  margin-bottom: 0;
}
.studio .app-heading .quota-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--muted);
}
.studio .app-heading .quota-trigger.warn {
  color: var(--ui-danger-text);
}
</style>
