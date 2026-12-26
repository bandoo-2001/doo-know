<script setup lang="ts">
import { watch, ref } from 'vue';
import type { AiCitation } from '../../../../shared/ai-contracts';
import { api } from '../../api';
const props = defineProps<{ source: AiCitation }>();
const emit = defineEmits<{ open: [source: AiCitation]; close: [] }>();
type Context = {
  title: string;
  heading: string;
  rows: {
    number: number;
    text: string;
    partial: boolean;
    cells: { name: string; text: string }[];
  }[];
};
const current = ref<Context>(),
  error = ref('');
watch(
  () => props.source,
  async (source, _, cleanup) => {
    const controller = new AbortController();
    cleanup(() => controller.abort());
    current.value = undefined;
    error.value = '';
    if (source.segment === undefined || !source.hash || !source.line) {
      error.value = '这条旧引用缺少精确位置，可打开文档核对。';
      return;
    }
    try {
      const data = await api<Context>(
        '/api/ai/office-citation',
        'POST',
        {
          officeId: source.officeId,
          hash: source.hash,
          segment: source.segment,
          line: source.line,
          cell: source.cell,
        },
        { timeoutMs: 25000, signal: controller.signal },
      );
      if (!controller.signal.aborted) current.value = data;
    } catch (e) {
      if (!controller.signal.aborted) error.value = e instanceof Error ? e.message : '无法读取引用';
    }
  },
  { immediate: true },
);
</script>
<template>
  <section class="office-citation" aria-label="引用上下文">
    <div class="ai-line">
      <strong>{{ source.title }}</strong
      ><button class="ai-link" @click="emit('close')">收起原文</button>
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-else-if="current">
      <p>{{ current.heading || '正文' }} · {{ source.cell || '第 ' + source.line + ' 行' }}</p>
      <div
        v-for="row in current.rows"
        :key="row.number"
        class="office-row"
        :class="{ selected: row.number === source.line }"
      >
        <template v-if="row.cells.length">
          <span
            v-for="(cell, i) in row.cells"
            :key="i"
            :class="{ cell: source.cell === cell.name && row.number === source.line }"
            ><small>{{ cell.name }}</small> {{ cell.text }}</span
          >
        </template>
        <span v-else
          ><small>{{ row.number }}</small> {{ row.text }}</span
        >
        <small v-if="row.partial">该行内容已节选</small>
      </div>
    </template>
    <p v-else role="status">正在核对原件…</p>
    <button class="ai-link" @click="emit('open', source)">打开完整文档</button>
  </section>
</template>
<style scoped>
.office-citation {
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  margin-block: 8px;
  max-height: 42vh;
  overflow: auto;
  overflow-wrap: anywhere;
}
.office-row {
  padding: 4px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}
.office-row span {
  padding: 2px 4px;
}
.office-row small {
  color: var(--muted);
}
.selected {
  background: #447fd126;
}
.cell {
  font-weight: 600;
  outline: 2px solid #5b89cc;
  border-radius: 4px;
}
</style>
