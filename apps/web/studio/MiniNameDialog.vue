<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
type Question = {
  title: string;
  used?: string[];
  original?: string;
  remove?: { name: string; rows: number; tables?: number };
  view?: boolean;
};
const dialog = ref<HTMLDialogElement>();
const input = ref<HTMLInputElement>();
const asking = ref<Question>();
const value = ref('');
const invalid = ref(false);
const name = computed(() => value.value.trim());
const replacement = computed(() => asking.value?.view && asking.value.used?.includes(name.value));
const issue = computed(() => {
  const q = asking.value;
  if (!q) return '';
  if (q.remove) return value.value === q.remove.name ? '' : '名称不一致，请完整输入上方名称。';
  if (!name.value || name.value.length > 120 || /[\u0000-\u001f]/.test(value.value))
    return '请输入 1 至 120 字符的单行名称。';
  if (!q.view && name.value !== q.original && q.used?.includes(name.value))
    return '名称已使用，请换一个名称。';
  return '';
});
let result: ((v?: string) => void) | undefined;
function ask(q: Question) {
  if (result) return Promise.resolve(undefined);
  value.value = q.original ?? '';
  invalid.value = false;
  asking.value = q;
  return new Promise<string | undefined>((resolve) => {
    result = resolve;
    void nextTick(() => {
      dialog.value?.showModal();
      input.value?.focus();
      input.value?.select();
    });
  });
}
function close(v?: string) {
  const done = result;
  result = undefined;
  dialog.value?.close();
  asking.value = undefined;
  done?.(v);
}
function submit() {
  if (issue.value) {
    invalid.value = true;
    input.value?.focus();
    return;
  }
  close(name.value);
}
onBeforeUnmount(() => close());
defineExpose({ ask, cancel: () => close(), opened: computed(() => !!asking.value) });
</script>

<template>
  <dialog
    v-if="asking"
    ref="dialog"
    class="mini-name-dialog"
    :aria-label="asking.title"
    @keydown.stop
    @cancel.prevent="close()"
  >
    <form @submit.prevent="submit">
      <h3>{{ asking.title }}</h3>
      <p v-if="asking.remove">
        将删除「<strong>{{ asking.remove.name }}</strong
        >」及其中的
        <span v-if="asking.remove.tables !== undefined">{{ asking.remove.tables }} 张表、</span>
        {{ asking.remove.rows }} 条记录。此操作无法撤销，请输入名称确认。
      </p>
      <label>
        名称
        <input
          ref="input"
          v-model="value"
          autofocus
          autocomplete="off"
          aria-label="名称"
          :aria-invalid="invalid && !!issue"
          @input="invalid = true"
        />
      </label>
      <p v-if="invalid && issue" role="alert">{{ issue }}</p>
      <p v-else-if="replacement">保存时将覆盖同名视图的设置，表内记录保留。</p>
      <p v-else-if="!asking.remove">最多 120 字符</p>
      <footer>
        <button type="button" @click="close()">取消</button>
        <button type="submit" :class="asking.remove ? 'danger' : 'accent'">
          {{ asking.remove ? '确认删除' : replacement ? '确认覆盖' : '确定' }}
        </button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.mini-name-dialog {
  width: min(410px, 94vw);
  max-height: 88dvh;
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  background: var(--panel);
  color: var(--text);
  overflow-wrap: anywhere;
  padding: var(--ui-pad);
  overscroll-behavior: contain;
}
.mini-name-dialog::backdrop {
  background: rgb(5 15 36 / 32%);
}
.mini-name-dialog input {
  margin-top: 8px;
  display: block;
  width: 100%;
}
.mini-name-dialog footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
.mini-name-dialog footer button {
  min-width: 78px;
}
@media (max-width: 540px) {
  .mini-name-dialog footer button {
    flex: 1;
    min-height: 44px;
  }
}
</style>
