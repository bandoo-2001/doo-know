<script setup lang="ts">
import { computed, ref } from 'vue';
const props = defineProps<{
  draft: string;
  baseline: string;
  flush: () => Promise<unknown>;
  disabled: boolean;
}>();
const visible = ref(false),
  error = ref('');
const diff = computed(() => {
  const a = props.baseline.split('\n'),
    b = props.draft.split('\n');
  let start = 0,
    end = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - end - 1] === b[b.length - end - 1]
  )
    end++;
  return {
    line: start + 1,
    old: a.slice(start, a.length - end).join('\n'),
    now: b.slice(start, b.length - end).join('\n'),
  };
});
async function review(download = false) {
  try {
    error.value = '';
    await props.flush();
    if (!download) {
      visible.value = !visible.value;
      return;
    }
    const a = document.createElement('a');
    const url = URL.createObjectURL(
      new Blob([props.draft], { type: 'text/markdown;charset=utf-8' }),
    );
    a.href = url;
    a.download = '分享笔记草稿.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  } catch {
    error.value = '未能读取当前编辑内容，请手动复制。';
  }
}
</script>
<template>
  <section class="draft-review" aria-label="访客修改核对">
    <div class="row">
      <span>{{ draft.length }} 字符</span>
      <button type="button" :disabled="disabled" :aria-expanded="visible" @click="review()">
        {{ visible ? '收起对照' : '核对修改' }}
      </button>
      <button type="button" :disabled="disabled" @click="review(true)">下载草稿</button>
      <span v-if="error" role="alert">{{ error }}</span>
    </div>
    <template v-if="visible">
      <div v-if="baseline !== draft" class="compare">
        <div>
          上次载入或保存 · 第 {{ diff.line }} 行起
          <pre>{{ diff.old || '（空）' }}</pre>
        </div>
        <div>
          当前草稿 · 第 {{ diff.line }} 行起
          <pre>{{ diff.now || '（空）' }}</pre>
        </div>
      </div>
      <span v-else>与上次载入或保存的内容一致</span>
    </template>
  </section>
</template>
<style scoped>
.draft-review {
  padding: 8px 14px;
  color: var(--muted);
  font-size: 13px;
  border-bottom: 1px solid var(--border);
  flex: none;
}
.row {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
}
button {
  font: inherit;
  color: var(--blue);
  cursor: pointer;
  background: transparent;
  border: 0;
  padding: 6px;
}
.compare {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
  gap: 8px;
  margin-top: 8px;
  max-height: 30dvh;
  overflow: auto;
}
.compare div {
  padding: 8px;
  background: var(--surface);
  border-left: 3px solid var(--muted);
  min-width: 0;
}
.compare div + div {
  border-color: var(--blue);
}
pre {
  font: 13px/1.6 monospace;
  color: var(--text);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  margin: 5px 0;
}
</style>
