<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '../api';
import type { MiniField } from '../../../shared/studio';
import type { BatchReceipt } from '../../../shared/mini-batch';

const props = defineProps<{
  scope: string;
  table: string;
  fields: MiniField[];
  revision?: number;
  tool?: { id: string; version: number };
  disabled?: boolean;
}>();
const emit = defineEmits<{ refresh: []; pending: [busy: boolean] }>();
const base = computed(
  () =>
    '/api/studio/' +
    (props.tool
      ? 'tools/' + encodeURIComponent(props.tool.id)
      : 'tables/' + encodeURIComponent(props.table)) +
    '/batch',
);
const receipt = ref<BatchReceipt>(),
  confirm = ref(false),
  waiting = ref(false),
  failure = ref(''),
  retry = ref(0),
  limit = ref(20);
const label = computed(
  () => props.fields.find((f) => f.id === receipt.value?.field)?.name || '原字段',
);
watch(
  [base, () => props.scope, () => props.revision, retry],
  async ([url], _, cleanup) => {
    const controller = new AbortController();
    cleanup(() => controller.abort());
    confirm.value = false;
    failure.value = '';
    receipt.value = undefined;
    limit.value = 20;
    try {
      const res = await api<{ receipt: BatchReceipt | null }>(url, 'GET', undefined, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted && res.receipt?.table === props.table)
        receipt.value = res.receipt;
    } catch (e) {
      if (!controller.signal.aborted) failure.value = '上次批量填写暂时无法核对。';
    }
  },
  { immediate: true },
);
async function revert() {
  const item = receipt.value;
  if (!item || item.result || !confirm.value || props.disabled || waiting.value) return;
  failure.value = '';
  waiting.value = true;
  emit('pending', true);
  try {
    const result = await api<BatchReceipt>(base.value + '/undo', 'POST', {
      scope: props.scope,
      version: props.tool?.version,
      receipt: item.id,
    });
    if (item !== receipt.value) return;
    receipt.value = result;
    confirm.value = false;
    emit('refresh');
  } catch (e) {
    failure.value = (e as Error).message;
  } finally {
    waiting.value = false;
    emit('pending', false);
  }
}
</script>
<template>
  <aside v-if="receipt || failure" class="batch-undo" aria-label="最近一批填写">
    <p v-if="failure" role="alert">
      {{ failure }} <button type="button" @click="retry++" :disabled="waiting">核对回执</button>
    </p>
    <template v-if="receipt">
      <div class="batch-line">
        <span>上次填写「{{ label }}」· {{ receipt.count }} 条 · 版本 {{ receipt.version }}</span>
        <button
          v-if="!receipt.result && !confirm"
          :disabled="disabled"
          type="button"
          @click="confirm = true"
        >
          撤销上次填写
        </button>
      </div>
      <template v-if="receipt.result">
        <p role="status">
          已恢复 {{ receipt.result.restored }} 条，跳过 {{ receipt.result.skipped.length }} 条。
        </p>
        <details v-if="receipt.result.skipped.length">
          <summary>查看跳过的记录</summary>
          <p v-for="item in receipt.result.skipped.slice(0, limit)" :key="item.id">
            原第 {{ item.index }} 条 · {{ item.id.slice(-8) }} · {{ item.reason }}
          </p>
          <button v-if="limit < receipt.result.skipped.length" type="button" @click="limit += 50">
            显示更多记录
          </button>
        </details>
      </template>
      <template v-else-if="confirm">
        <p>
          {{ new Date(receipt.at).toLocaleString('zh-CN') }}
          的批量填写仅能撤销一次。已修改或已删除的行会跳过。
        </p>
        <div class="batch-line">
          <button type="button" :disabled="waiting" @click="confirm = false">取消</button>
          <button type="button" :disabled="disabled || waiting" @click="revert">
            {{ waiting ? '正在核对…' : '确认撤销' }}
          </button>
        </div>
      </template>
    </template>
  </aside>
</template>
<style scoped>
.batch-undo {
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  margin-block: 8px;
  padding: 10px 12px;
  font-size: 14px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.batch-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px;
}
.batch-undo p {
  margin: 4px 0;
}
.batch-undo summary {
  cursor: pointer;
  color: var(--blue);
}
.batch-undo button {
  color: var(--blue);
  min-height: var(--ui-control);
}
</style>
