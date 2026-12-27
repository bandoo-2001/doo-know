<script setup lang="ts">
import { computed, ref } from 'vue';
import type { OfficeAudit } from '../../../shared/office-audit';
const props = defineProps<{ index: OfficeAudit; busy: boolean }>();
const emit = defineEmits<{ page: [page: number]; check: [retry: boolean] }>();
const page = ref(1);
const options = computed(() => {
  const current = props.index.pdf;
  if (!current) return [];
  const pending = new Set(current.pending),
    blank = new Set(current.blank);
  return Array.from({ length: current.pages }, (_, i) => ({
    number: i + 1,
    label: pending.has(i + 1) ? '未完成' : blank.has(i + 1) ? '未检测到文字' : '已收录',
  }));
});
</script>
<template>
  <div class="office-audit">
    <small :class="{ warning: index.status !== 'ready' }">{{ index.reason }}</small>
    <details v-if="index.pdf">
      <summary>
        已处理 {{ index.pdf.pages - index.pdf.pending.length }} / {{ index.pdf.pages }} 页
      </summary>
      <p v-if="index.pdf.blank.length">
        已处理的页面中有 {{ index.pdf.blank.length }} 页未检测到文字。
      </p>
      <template v-if="index.pdf.pending.length">
        <p>未完成 {{ index.pdf.pending.length }} 页</p>
        <button
          type="button"
          v-for="n in index.pdf.pending.slice(0, 8)"
          :key="n"
          @click="emit('page', n)"
        >
          第 {{ n }} 页
        </button>
      </template>
      <select aria-label="核对文档页码" v-model="page">
        <option v-for="o in options" :key="o.number" :value="o.number">
          第 {{ o.number }} 页 · {{ o.label }}
        </option>
      </select>
      <button type="button" @click="emit('page', page)">定位原文</button>
    </details>
    <button
      v-if="index.retryable"
      type="button"
      class="quiet"
      :disabled="busy"
      @click="emit('check', true)"
    >
      {{
        index.pdf?.pending.length
          ? '仅重试未完成页'
          : index.status === 'unverified'
            ? '更新此文件索引'
            : '重试此文件'
      }}
    </button>
    <button
      v-else-if="index.status === 'pending'"
      type="button"
      class="quiet"
      :disabled="busy"
      @click="emit('check', false)"
    >
      查询进度
    </button>
  </div>
</template>
<style scoped>
.office-audit {
  font-size: 13px;
  margin: 6px 0;
  min-width: 0;
}
.office-audit details {
  padding: 6px;
  margin: 4px 0;
}
.office-audit select {
  width: 100%;
  display: block;
  margin-block: 6px;
}
.office-audit summary {
  font-size: 13px;
  color: var(--blue);
  padding: 5px;
}
.office-audit button {
  padding: 5px;
  margin: 2px;
  font-size: 13px;
}
.office-audit .warning {
  color: var(--ui-warning-text);
}
</style>
