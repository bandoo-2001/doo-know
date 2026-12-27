<script setup lang="ts">
import { ref, nextTick } from 'vue';
import Icon from '../components/Icon.vue';

const props = defineProps<{
  name: string;
  editLabel?: string;
  removable?: boolean;
  disabled?: boolean;
}>();
const emit = defineEmits<{ edit: []; remove: [] }>();
const shown = ref(false);
const dialog = ref<HTMLDialogElement>();
async function showMenu() {
  if (shown.value || props.disabled) return;
  shown.value = true;
  await nextTick();
  dialog.value?.showModal();
}
function run(action: 'edit' | 'remove') {
  dialog.value?.close();
  if (props.disabled) return;
  if (action === 'edit') emit('edit');
  else if (props.removable) emit('remove');
}
</script>
<template>
  <button
    type="button"
    class="record-action-trigger"
    :aria-label="'操作 · ' + name"
    title="更多操作"
    aria-haspopup="dialog"
    :aria-expanded="shown"
    :disabled="disabled"
    @click="showMenu"
  >
    <Icon name="more" :size="18" />
  </button>
  <Teleport to="body">
    <dialog
      v-if="shown"
      ref="dialog"
      class="record-action-dialog"
      :aria-label="'操作 · ' + name"
      @close="shown = false"
      @click.self="dialog?.close()"
    >
      <div>
        <h3>{{ name }}</h3>
        <slot />
        <button type="button" :disabled="disabled" @click="run('edit')">
          {{ editLabel || '修改' }}
        </button>
        <button
          v-if="removable"
          type="button"
          :disabled="disabled"
          class="record-delete"
          @click="run('remove')"
        >
          删除
        </button>
        <button type="button" class="record-cancel" @click="dialog?.close()">取消</button>
      </div>
    </dialog>
  </Teleport>
</template>
<style scoped>
.record-action-trigger.record-action-trigger {
  display: inline-grid;
  place-items: center;
  width: var(--ui-control);
  min-width: var(--ui-control);
  min-height: var(--ui-control);
  padding: 0;
  color: var(--text);
  background: transparent;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  cursor: pointer;
}
.record-action-trigger:hover {
  background: var(--blue-soft);
}
.record-action-dialog {
  position: fixed;
  margin: auto;
  padding: 0;
  width: min(340px, calc(100vw - 28px));
  max-height: calc(100dvh - 32px);
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  background: var(--panel);
  color: var(--text);
  box-shadow: 0 12px 40px #0002;
}
.record-action-dialog::backdrop {
  background: rgb(14 23 43 / 38%);
}
.record-action-dialog > div {
  display: grid;
  gap: var(--ui-gap);
  padding: var(--ui-pad);
}
.record-action-dialog h3 {
  font-size: var(--ui-section);
  margin: 0;
  max-height: 30dvh;
  overflow: auto;
  overflow-wrap: anywhere;
}
.record-action-dialog button {
  min-height: max(40px, var(--ui-control));
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font: inherit;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
}
.record-action-dialog .record-delete {
  color: var(--ui-danger-text);
}
.record-action-dialog .record-cancel {
  background: transparent;
  color: var(--muted);
}
.record-action-dialog button:enabled:hover {
  background: var(--blue-soft);
}
.record-action-dialog button:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
</style>
