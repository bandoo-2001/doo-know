<script setup lang="ts">
import { ref, onBeforeUnmount } from 'vue';
import { api } from '../../api';
import type { Bookmark } from '../../../../shared/assistant-records';
const props = defineProps<{
  identity: string;
  position: number;
  stamps?: number[];
  voice?: boolean;
}>();
const emit = defineEmits<{ restore: [mark: Bookmark] }>();
const saved = ref<Bookmark>(),
  busy = ref(false),
  message = ref('');
let live = true;
onBeforeUnmount(() => {
  live = false;
});
const show = (n: number) =>
  props.voice ? '第 ' + (n + 1) + ' 段' : Math.floor(n / 60) + ' 分 ' + (n % 60) + ' 秒';
async function sync(write: boolean) {
  if (busy.value) return;
  busy.value = true;
  message.value = '';
  const url = '/api/ai/positions/' + props.identity;
  try {
    const old = await api<Bookmark>(url);
    if (!live) return;
    saved.value = old;
    if (!write) {
      if (!old.revision) {
        message.value = '其他设备还没有同步过位置。';
        return;
      }
      if (
        confirm(
          '恢复到 ' + show(old.offset) + '？保存时间 ' + new Date(old.updated).toLocaleString(),
        )
      ) {
        emit('restore', old);
        message.value = '已读取设备进度。';
      }
      return;
    }
    const offset = Math.floor(props.position);
    if (
      !confirm(
        '仅同步当前' +
          (props.voice ? '回答的段落序号' : '文件指纹、秒数和时间点') +
          '到本实例。' +
          (old.revision ? '将上次的 ' + show(old.offset) + ' 更新为 ' : '保存到 ') +
          show(offset) +
          '？',
      )
    )
      return;
    saved.value = await api<Bookmark>(url, 'PUT', {
      offset,
      revision: old.revision,
      stamps: props.stamps?.slice(-128) ?? [],
    });
    message.value = '已同步到 ' + show(offset);
  } catch (e) {
    message.value = e instanceof Error ? e.message : '同步失败';
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <span class="positions">
    <button type="button" :disabled="busy" @click="sync(true)">同步位置</button>
    <button type="button" :disabled="busy" @click="sync(false)">读取进度</button>
    <small v-if="message" role="status">{{ message }}</small>
  </span>
</template>
<style scoped>
.positions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.positions button {
  background: transparent;
  border: none;
  color: var(--blue);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  padding: 4px;
}
</style>
