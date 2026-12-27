<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { Modal as AModal } from 'ant-design-vue';
import type { NoteBacklink, NoteBacklinksPage } from '../../../shared/note-links';

const props = defineProps<{ noteId: string }>();
const emit = defineEmits<{ open: [noteId: string]; close: [] }>();
const matches = ref<NoteBacklink[]>([]);
const checked = ref(0);
const skipped = ref(0);
const nextCursor = ref<string>();
const busy = ref(false);
const message = ref('');
let generation = 0;
let controller: AbortController | undefined;

async function lookup(reset = false) {
  if (busy.value && !reset) return;
  controller?.abort();
  const request = ++generation,
    noteId = props.noteId;
  controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  if (reset) {
    matches.value = [];
    checked.value = skipped.value = 0;
    nextCursor.value = undefined;
  }
  message.value = '';
  if (!noteId) {
    busy.value = false;
    return;
  }
  busy.value = true;
  try {
    const query = nextCursor.value ? '?cursor=' + encodeURIComponent(nextCursor.value) : '';
    const response = await fetch(`/api/notes/${encodeURIComponent(noteId)}/backlinks${query}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      signal,
    });
    const page = await response.json();
    if (request !== generation || noteId !== props.noteId) return;
    if (!response.ok) {
      if (response.status === 401) window.dispatchEvent(new Event('dooknow-session-expired'));
      throw Error(typeof page.error === 'string' ? page.error : '查找未完成，请重试');
    }
    const result = page as NoteBacklinksPage;
    matches.value = [
      ...new Map([...matches.value, ...result.matches].map((match) => [match.id, match])).values(),
    ];
    checked.value += result.checked;
    skipped.value += result.skipped;
    nextCursor.value = result.nextCursor;
  } catch (cause) {
    if (request !== generation || noteId !== props.noteId) return;
    message.value = cause instanceof Error ? cause.message : '查找未完成，请重试';
  } finally {
    if (request === generation && noteId === props.noteId) busy.value = false;
  }
}

watch(
  () => props.noteId,
  () => void lookup(true),
  { immediate: true },
);
onBeforeUnmount(() => {
  generation++;
  controller?.abort();
});
</script>

<template>
  <AModal centered class="note-backlinks-dialog" :open="true" title="提及此笔记" :width="matches.length ? 640 : 460" :footer="null" @cancel="emit('close')">
    <div class="note-backlinks" :aria-busy="busy">
      <p v-if="!matches.length && !busy && !message" class="backlinks-empty">
        {{ nextCursor ? '本批暂未找到引用，可继续查找。' : '已检查的笔记中没有指向本篇的链接。' }}
      </p>
      <p v-if="checked || skipped || busy" class="backlinks-progress" role="status">
        <span v-if="busy">正在查找…</span>
        <span v-else-if="matches.length">{{ matches.length }} 篇引用 · </span>
        已检查 {{ checked }} 篇<span v-if="skipped">，有 {{ skipped }} 篇过大或无法读取，已跳过</span>
        <span v-if="nextCursor && !busy && matches.length"> · 还有未检查的笔记</span>
      </p>
      <ul v-if="matches.length" class="backlinks-list">
        <li v-for="match in matches" :key="match.id">
          <button type="button" class="backlinks-note" @click="emit('open', match.id)">
            <strong>{{ match.title }}</strong
            ><span>{{ match.relativePath }}</span>
          </button>
        </li>
      </ul>
      <p v-if="message" role="alert" class="backlinks-error">{{ message }}</p>
      <div class="backlinks-actions platform-dialog-actions">
        <button type="button" class="btn" @click="emit('close')">关闭</button>
        <button type="button" class="btn" :class="{ primary: !message && !nextCursor }" :disabled="busy" @click="lookup(true)">重新查找</button>
        <button
          v-if="message"
          type="button"
          class="btn primary"
          :disabled="busy"
          @click="lookup(!nextCursor)"
        >
          重试本批
        </button>
        <button
          v-else-if="nextCursor"
          type="button"
          class="btn primary"
          :disabled="busy"
          @click="lookup()"
        >
          继续查找
        </button>
      </div>
    </div>
  </AModal>
</template>

<style scoped>
:global(.note-backlinks-dialog .ant-modal-content) {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 32px);
  border-radius: var(--ui-radius, 8px);
}
:global(.note-backlinks-dialog .ant-modal-header) { flex-shrink: 0; }
:global(.note-backlinks-dialog .ant-modal-body) {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}

.note-backlinks {
  color: var(--text);
}
.backlinks-progress {
  margin: 0 0 14px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.8;
}
.backlinks-empty {
  margin: 0 0 4px;
  font-size: var(--ui-body, 14px);
  line-height: 1.65;
}
.backlinks-list {
  max-height: min(50vh, 420px);
  padding: 0;
  margin: 0 0 16px;
  overflow-y: auto;
  list-style: none;
}
.backlinks-note {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 4px;
  width: 100%;
  padding: 12px;
  border: 0;
  border-bottom: 1px solid var(--border);
  text-align: left;
  color: var(--text);
  background: transparent;
  cursor: pointer;
  overflow-wrap: anywhere;
  border-radius: var(--ui-radius, 8px);
}
.backlinks-note:hover,
.backlinks-note:focus-visible {
  background: var(--blue-soft);
}
.backlinks-note span {
  font-size: var(--ui-caption, 12px);
  color: var(--muted);
  overflow-wrap: anywhere;
}
.backlinks-actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
.backlinks-error {
  color: var(--ui-danger-text);
  font-size: 12px;
}
</style>
