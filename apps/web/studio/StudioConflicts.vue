<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type {
  StudioConflict,
  StudioChoice,
  StudioResolution,
} from '../../../shared/studio-changes';
import CompareText from '../components/CompareText.vue';
import { pageMemory } from './page-memory';

const props = defineProps<{ entries: StudioConflict[]; scope: string }>();
const emit = defineEmits<{ resolve: [decision: StudioResolution] }>();
const choices = ref<(StudioChoice | null)[]>([]);
const manual = ref<(string | undefined)[]>([]);
const memory = pageMemory(props.scope, 'manual-merge');
const storageFailed = ref(false);
type Draft = { index: number; path: string; local: string; remote: string; text: string };
function recall(): Draft[] {
  try {
    const stored = JSON.parse(memory.read() || '[]');
    return Array.isArray(stored) ? stored.filter((v) => v && typeof v.text === 'string') : [];
  } catch {
    return [];
  }
}
function persist() {
  const rows = props.entries.flatMap(({ path, local, remote }, index) => {
    const text = manual.value[index];
    return text === undefined ? [] : [{ path, local, remote, index, text }];
  });
  storageFailed.value = !memory.write(rows.length ? JSON.stringify(rows) : undefined);
}
const ready = computed(
  () => choices.value.length === props.entries.length && choices.value.every(Boolean),
);
watch(
  () => props.entries,
  (entries, previous) => {
    const oldChoices = choices.value;
    const oldDrafts = manual.value;
    const stored = recall();
    const previousIndex = entries.map((entry, i) => {
      const match = (p: StudioConflict) =>
        p.path === entry.path && p.local === entry.local && p.remote === entry.remote;
      return previous?.[i] && match(previous[i]) ? i : (previous?.findIndex(match) ?? -1);
    });
    choices.value = previousIndex.map((i) => oldChoices[i] ?? null);
    manual.value = previousIndex.map((i, index) => {
      if (oldDrafts[i] !== undefined) return oldDrafts[i];
      const entry = entries[index];
      return stored.find(
        (item) =>
          item.index === index &&
          item.path === entry.path &&
          item.local === entry.local &&
          item.remote === entry.remote,
      )?.text;
    });
  },
  { immediate: true },
);
function setManual(i: number, text: string) {
  manual.value[i] = text;
  choices.value[i] = { text };
  persist();
}
function resumeManual(i: number) {
  const entry = props.entries[i];
  setManual(i, manual.value[i] ?? (choices.value[i] === 'remote' ? entry.remote : entry.local));
}
function discard(i: number) {
  if (!confirm('丢弃此项的手动合并稿？其他项不受影响。')) return;
  manual.value[i] = undefined;
  if (typeof choices.value[i] === 'object') choices.value[i] = null;
  persist();
}
function submit() {
  if (ready.value)
    emit(
      'resolve',
      choices.value.filter((x): x is StudioChoice => x !== null),
    );
}
</script>
<template>
  <div class="conflict-records">
    <p v-if="storageFailed" role="alert">手工稿仅在当前页面保留，请先复制再离开。</p>
    <article v-for="(entry, i) in entries" :key="entry.path + i">
      <b>{{ i + 1 }} / {{ entries.length }}　{{ entry.path }}</b>
      <CompareText
        :local="entry.local"
        :remote="entry.remote"
        :editable="entry.editable"
        :draft="manual[i]"
        @merge="(text) => setManual(i, text)"
      />
      <div class="ui-toolbar">
        <button
          v-for="side in ['local', 'remote'] as const"
          :key="side"
          :aria-pressed="choices[i] === side"
          @click="choices[i] = side"
        >
          {{ side === 'local' ? '此项用本地' : '此项用服务器' }}
        </button>
        <button
          v-if="entry.editable"
          :aria-pressed="!!choices[i] && typeof choices[i] === 'object'"
          @click="resumeManual(i)"
          :disabled="!!choices[i] && typeof choices[i] === 'object'"
        >
          手动合并
        </button>
        <button v-if="manual[i] !== undefined" class="quiet" @click="discard(i)">
          丢弃此项手工稿
        </button>
      </div>
      <small v-if="manual[i] !== undefined && (!choices[i] || typeof choices[i] === 'string')">
        已保留手工稿，点“手动合并”可继续。提交将采用当前选项。
      </small>
      <label v-if="choices[i] && typeof choices[i] === 'object'"
        >合并预览
        <textarea
          :value="manual[i]"
          @input="setManual(i, ($event.target as HTMLTextAreaElement).value)"
          rows="4"
        />
      </label>
    </article>
  </div>
  <div class="ui-toolbar">
    <button class="accent" :disabled="!ready" @click="submit">提交选定结果</button>
    <button @click="emit('resolve', 'local')">
      {{ entries.length === 1 ? '冲突用本页' : '全部冲突用本页' }}
    </button>
    <button @click="emit('resolve', 'remote')">
      {{ entries.length === 1 ? '冲突用服务器' : '全部冲突用服务器' }}
    </button>
  </div>
</template>
<style scoped>
.conflict-records label {
  display: grid;
  gap: 6px;
  margin-top: 8px;
}
.conflict-records textarea {
  width: 100%;
  resize: vertical;
}
</style>
