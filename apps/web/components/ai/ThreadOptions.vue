<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import type { AiThread } from '../../../../shared/ai-contracts';
import type { TreeEntry } from '../../../../shared/contracts';
import { api } from '../../api';
const props = defineProps<{ thread: AiThread; entries: TreeEntry[]; project?: boolean }>();
const emit = defineEmits<{ close: []; saved: [value: AiThread] }>();
const title = ref(props.thread.title),
  pinned = ref(!!props.thread.pinned),
  topic = ref(props.thread.topicNote || ''),
  query = ref('');
const dialog = ref<HTMLDialogElement>();
const error = ref(''),
  busy = ref(false);
const choices = computed(() => {
  const match = query.value.toLowerCase().trim();
  const notes = props.entries.filter(
    (e) => e.type === 'note' && e.id && (!e.documentType || e.documentType === 'markdown'),
  );
  const keep = notes.find((n) => n.id === topic.value);
  return [
    ...(keep ? [keep] : []),
    ...notes.filter((n) => n !== keep && n.path.toLowerCase().includes(match)).slice(0, 60),
  ];
});
async function save() {
  if (busy.value || !title.value.trim()) return;
  busy.value = true;
  try {
    const value = await api<AiThread>('/api/ai/conversations/' + props.thread.id, 'PUT', {
      revision: props.thread.revision ?? 0,
      title: title.value.trim(),
      pinned: pinned.value,
      ...(topic.value !== (props.thread.topicNote || '') ? { topicNote: topic.value || null } : {}),
    });
    emit('saved', value);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '无法保存';
  } finally {
    busy.value = false;
  }
}
onMounted(() => dialog.value?.showModal());
</script>
<template>
  <dialog
    ref="dialog"
    aria-label="会话设置"
    @cancel.prevent="!busy && emit('close')"
    @keydown.esc.stop
  >
    <form @submit.prevent="save">
      <h3>会话设置</h3>
      <label>会话名称<input v-model="title" type="text" maxlength="160" required /></label>
      <label class="ai-check"><input type="checkbox" v-model="pinned" />置顶会话</label>
      <template v-if="!project">
        <label
          >学习专题<input
            type="text"
            aria-label="查找专题笔记"
            placeholder="按笔记名称或路径查找"
            v-model="query"
        /></label>
        <select aria-label="专题笔记" v-model="topic">
          <option value="">不关联专题</option>
          <option v-for="n in choices" :key="n.id" :value="n.id">{{ n.path }}</option>
        </select>
        <small>用现有 Markdown 笔记组织这个专题。关联只保存笔记标识，提问前可按需带入原文。</small>
      </template>
      <p role="alert" class="ai-error" v-if="error">{{ error }}</p>
      <div class="ai-line">
        <button type="button" class="ai-link" :disabled="busy" @click="emit('close')">取消</button>
        <button type="submit" :disabled="busy || !title.trim()">保存会话设置</button>
      </div>
    </form>
  </dialog>
</template>
<style scoped>
dialog {
  padding: 20px;
  background: var(--panel);
  color: var(--text);
  width: min(420px, 94vw);
  border-radius: 14px;
  border: 1px solid var(--border);
}
dialog::backdrop {
  background: #10172670;
}
form {
  display: grid;
  gap: 12px;
}
label input[type='text'] {
  margin-top: 5px;
}
button[type='submit'] {
  padding: 8px 14px;
  border: none;
  border-radius: 8px;
  background: var(--blue);
  color: var(--on-accent, #fff);
}
</style>
