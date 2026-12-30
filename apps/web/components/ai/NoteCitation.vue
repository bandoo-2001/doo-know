<script setup lang="ts">
import { ref, watch } from 'vue';
import type { AiCitation } from '../../../../shared/ai-contracts';
import type { NoteDocument } from '../../../../shared/contracts';
import { sha256Hex } from '../../../../shared/sha256';
import { api } from '../../api';

const props = defineProps<{ source: AiCitation }>();
const emit = defineEmits<{ close: []; open: [] }>();
const rows = ref<{ index: number; text: string }[]>([]);
const message = ref('');
watch(
  () => props.source,
  async (source, _, cleanup) => {
    const controller = new AbortController();
    cleanup(() => controller.abort());
    rows.value = [];
    message.value = '正在核对原文…';
    try {
      if (!source.noteId || source.kind !== 'note' || !source.hash || !source.line)
        throw Error('引用缺少定位信息，请打开原文核对。');
      const data = await api<NoteDocument>(
        '/api/notes/' + encodeURIComponent(source.noteId),
        'GET',
        undefined,
        { signal: controller.signal },
      );
      if (source.path !== data.relativePath || source.hash !== (await sha256Hex(data.content)))
        throw Error('原文已更改，旧行号仅供参考，请根据新版本重新提问。');
      if (controller.signal.aborted) return;
      const first = Math.max(1, source.line - 2);
      rows.value = data.content
        .split('\n')
        .slice(first - 1, source.line + 2)
        .map((text, i) => ({
          index: first + i,
          text: text.length > 1200 ? text.slice(0, 1200) + '…' : text,
        }));
      message.value = source.exactLine ? '引文定位 · 原件版本一致' : '相关段落 · 请自行核对结论';
    } catch (e) {
      if (!controller.signal.aborted)
        message.value = e instanceof Error ? e.message : '无法读取原文';
    }
  },
  { immediate: true },
);
</script>
<template>
  <section class="ai-box" aria-label="笔记引用上下文">
    <div class="ai-line">
      <strong>{{ source.title }}</strong
      ><button type="button" class="ai-link" @click="emit('close')">收起原文</button>
    </div>
    <small role="status">{{ message }}</small>
    <div
      v-for="row in rows"
      :key="row.index"
      class="quote"
      :class="{ active: row.index === source.line }"
    >
      <small>{{ row.index }}</small
      ><span>{{ row.text }}</span>
    </div>
    <button type="button" class="ai-link" @click="emit('open')">打开完整笔记</button>
  </section>
</template>
<style scoped>
.quote {
  display: flex;
  align-items: baseline;
  gap: 9px;
  padding: 4px 6px;
  border-radius: 5px;
  white-space: pre-wrap;
}
.quote small {
  min-width: 2.5em;
  text-align: right;
}
.active {
  background: var(--blue-soft);
}
</style>
