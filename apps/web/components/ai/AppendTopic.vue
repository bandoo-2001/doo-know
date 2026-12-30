<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import type { NoteDocument, TreeEntry } from '../../../../shared/contracts';
import type { AiThread, AiTurn } from '../../../../shared/ai-contracts';
import { api } from '../../api';

const props = defineProps<{
  turn?: AiTurn;
  thread?: AiThread;
  excerpt?: { key: string; content: string };
  entries: TreeEntry[];
  active?: string;
  dirty?: boolean;
}>();
const emit = defineEmits<{ close: []; saved: [id: string, label: string, request: string] }>();
const dialog = ref<HTMLDialogElement>(),
  error = ref(''),
  busy = ref(false),
  note = ref<NoteDocument>(),
  query = ref('');
const selected = ref(props.thread?.topicNote || '');
const choices = computed(() =>
  props.entries
    .filter(
      (n) =>
        n.id &&
        n.type === 'note' &&
        (!n.documentType || n.documentType === 'markdown') &&
        (selected.value === n.id ||
          n.path.toLowerCase().includes(query.value.trim().toLowerCase())),
    )
    .sort((a, b) => Number(b.id === selected.value) - Number(a.id === selected.value))
    .slice(0, 80),
);
const turn = props.turn;
const sources =
  turn?.sources.filter(
    (s) => !['memory', 'history'].includes(s.kind) && turn.citations.includes(s.index),
  ) ?? [];
const marker =
  '<!-- dooknow-' + (turn ? 'answer:' + turn.id : 'excerpt:' + props.excerpt!.key) + ' -->';
const content = ref(
  !turn
    ? props.excerpt!.content
    : '## 学习记录 · ' +
        turn.created.slice(0, 10) +
        '\n\n' +
        turn.question +
        '\n\n' +
        turn.answer +
        (sources.length
          ? '\n\n### 引用出处\n\n' +
            sources
              .map(
                (s) =>
                  '- [' +
                  s.index +
                  '] ' +
                  [s.path || s.title, s.location, s.line ? '第 ' + s.line + ' 行' : '']
                    .filter(Boolean)
                    .join(' · ')
                    .replace(/[\r\n]/g, ' '),
              )
              .join('\n')
          : ''),
);
let request = crypto.randomUUID();
watch(selected, () => {
  note.value = undefined;
  error.value = '';
  request = crypto.randomUUID();
});
watch(content, () => {
  request = crypto.randomUUID();
});
async function perform(save = false) {
  if (busy.value || !selected.value) return;
  error.value = '';
  busy.value = true;
  try {
    const id = selected.value;
    if (props.active === id && props.dirty)
      throw Error('目标笔记正在编辑，请使用插入草稿，或保存后重试。');
    const current = await api<NoteDocument>('/api/notes/' + encodeURIComponent(id));
    if (id !== selected.value) return;
    if (current.documentType && current.documentType !== 'markdown')
      throw Error('请选普通 Markdown 笔记');
    if (current.content.includes(marker)) throw Error('该内容已追加到这篇专题笔记，无需重复写入。');
    if (!save) {
      note.value = current;
      return;
    }
    if (
      !note.value ||
      note.value.content !== current.content ||
      note.value.modifiedAt !== current.modifiedAt ||
      note.value.relativePath !== current.relativePath ||
      (props.active === id && props.dirty)
    ) {
      note.value = undefined;
      throw Error('笔记已有修改，请重新核对，未写入。');
    }
    const full =
      current.content +
      (current.content ? '\n\n' : '') +
      content.value.trim() +
      '\n\n' +
      marker +
      '\n';
    const outcome = await api('/api/notes/' + encodeURIComponent(id), 'PUT', {
      requestId: request,
      expectedModifiedAt: current.modifiedAt,
      content: full,
    });
    if (outcome?.kind === 'accepted') {
      let op = outcome.operation;
      for (let i = 0; i < 40 && ['queued', 'running', 'committing'].includes(op.status); i++) {
        await new Promise((r) => setTimeout(r, 800));
        op = await api('/api/operations/' + encodeURIComponent(op.operationId));
      }
      if (op.status !== 'succeeded') throw Error('写入结果尚未确认，请在笔记中核对后再操作。');
    }
    emit('saved', id, current.relativePath, request);
  } catch (e) {
    error.value = e instanceof Error ? e.message : '未完成，请核对原文。';
  } finally {
    busy.value = false;
  }
}
onMounted(() => {
  dialog.value?.showModal();
  if (selected.value) void perform();
});
</script>
<template>
  <dialog
    ref="dialog"
    aria-label="追加到专题"
    @cancel.prevent="!busy && emit('close')"
    @keydown.esc.stop
  >
    <h3>追加到专题笔记</h3>
    <input
      type="search"
      aria-label="查找专题笔记"
      v-model="query"
      placeholder="按笔记名称查找"
      :disabled="busy"
    />
    <select aria-label="选择追加目标" v-model="selected" :disabled="busy">
      <option value="">选择已有 Markdown 笔记</option>
      <option v-for="n of choices" :key="n.id" :value="n.id">{{ n.path }}</option>
    </select>
    <button v-if="!note" :disabled="busy || !selected" @click="perform()">核对目标原文</button>
    <template v-if="note">
      <small>{{ note.relativePath }} · 原文末尾</small>
      <pre>{{ note.content.slice(-280) || '空笔记' }}</pre>
      <label
        >将追加的内容<textarea
          rows="8"
          aria-label="专题新增内容"
          :disabled="busy"
          v-model="content"
        />
      </label>
      <small>确认后直接追加到笔记，保留原文和用于防重复的标记。不会改动任务或发布博客。</small>
    </template>
    <p v-if="error" role="alert">{{ error }}</p>
    <footer>
      <button :disabled="busy" @click="emit('close')">取消</button
      ><button
        v-if="note"
        class="commit"
        :disabled="busy || !content.trim()"
        @click="perform(true)"
      >
        确认追加到专题
      </button>
    </footer>
  </dialog>
</template>
<style scoped>
dialog {
  width: min(560px, 93vw);
  padding: 18px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  border-radius: 14px;
  font-size: 14px;
  max-height: 88dvh;
  overflow: auto;
}
dialog[open] {
  display: grid;
  gap: 10px;
}
dialog::backdrop {
  background: #09183166;
}
button,
select,
input {
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--border);
  padding: 7px 10px;
  border-radius: 8px;
  font: inherit;
  min-width: 0;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 100px;
  overflow: auto;
  background: var(--surface);
  margin: 0;
  padding: 10px;
}
h3 {
  margin: 0;
}
small {
  color: var(--muted);
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.commit {
  background: var(--blue);
  color: white;
}
textarea {
  width: 100%;
}
</style>
