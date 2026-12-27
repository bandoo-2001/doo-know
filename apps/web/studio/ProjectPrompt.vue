<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Studio } from '../../../shared/studio';

type Project = Studio['projects'][number];
const props = defineProps<{
  mode: 'create' | 'rename' | 'task';
  project?: Project;
  projects: Project[];
  busy: boolean;
  error: string;
  pending?: { title: string; taskId?: string };
}>();
const emit = defineEmits<{
  submit: [title: string];
  close: [];
  dirty: [value: boolean];
  discard: [];
}>();
const dialog = ref<HTMLDialogElement>();
const field = ref<HTMLInputElement>();
const isTask = props.mode === 'task';
const initial = props.pending?.title || (props.mode === 'rename' ? props.project?.name || '' : '');
const value = ref(initial);
const label = isTask ? '任务标题' : '项目名称';
const title = { create: '新建项目', rename: '重命名项目', task: '新建关联任务' }[props.mode];
const limit = isTask ? 256 : 120;
const touched = ref(false);
const issue = computed(() => {
  const name = value.value.trim();
  if (!name) return '请填写' + label;
  if (name.length > limit) return label + '最多 ' + limit + ' 字';
  if (isTask) return '';
  if (props.mode === 'create' && props.projects.length >= 100) return '项目数量已达到 100 个上限。';
  if (
    props.projects.some(
      (p) =>
        (props.mode !== 'rename' || p.id !== props.project?.id) &&
        p.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
    )
  )
    return '项目名称已存在，请换一个名称。';
  return '';
});
watch(value, (next) => emit('dirty', next !== initial));
function cancel() {
  if (!props.busy) emit('close');
}
function submit() {
  touched.value = true;
  if (props.busy) return;
  if (issue.value) return field.value?.focus();
  if (props.mode === 'rename' && value.value.trim() === initial) return cancel();
  emit('submit', value.value.trim());
}
function discard() {
  if (
    !props.busy &&
    confirm('清除本标签页的核对记录？已创建的任务会保留，请先确认 To Doo 中的实际结果。')
  )
    emit('discard');
}
function resize() {
  const viewport = window.visualViewport;
  if (!viewport || !dialog.value) return;
  dialog.value.style.setProperty('--visible-height', viewport.height + 'px');
  dialog.value.style.setProperty('--visible-top', viewport.offsetTop + 'px');
}
onMounted(() => {
  dialog.value?.showModal();
  resize();
  window.visualViewport?.addEventListener('resize', resize);
  window.visualViewport?.addEventListener('scroll', resize);
  field.value?.focus();
  if (props.mode === 'rename') field.value?.select();
});
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener('resize', resize);
  window.visualViewport?.removeEventListener('scroll', resize);
  dialog.value?.close();
});
</script>
<template>
  <dialog ref="dialog" class="project-prompt" :aria-label="title" @cancel.prevent="cancel">
    <form @submit.prevent="submit">
      <h3>{{ title }}</h3>
      <p v-if="isTask">
        {{
          pending
            ? pending.taskId
              ? '任务已在 To Doo 创建，本次只补充关联。'
              : '结果尚未确认。核对原请求将沿用同一请求编号。'
            : '任务将加入 To Doo 收集箱，并关联当前项目。'
        }}
        当前项目为「{{ project?.name }}」。
      </p>
      <p v-else-if="mode === 'rename'">只修改项目名称，现有资料、任务和项目链接不变。</p>
      <label>
        {{ label }}
        <input
          ref="field"
          v-model="value"
          :aria-label="label"
          :readonly="!!pending"
          :disabled="busy"
          :aria-invalid="!!issue && (touched || !!value)"
          autocomplete="off"
          @input="touched = true"
        />
      </label>
      <p v-if="issue && (touched || value)" role="alert">{{ issue }}</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <div class="ui-toolbar">
        <button v-if="pending" type="button" :disabled="busy" @click="discard">已自行核对</button>
        <button type="button" :disabled="busy" @click="cancel">
          {{ pending ? '稍后核对' : '取消' }}
        </button>
        <button type="submit" class="accent" :disabled="busy">
          {{
            busy
              ? '提交中…'
              : pending
                ? pending.taskId
                  ? '继续关联'
                  : '核对原请求'
                : isTask
                  ? '创建并关联'
                  : mode === 'rename'
                    ? '保存名称'
                    : '创建项目'
          }}
        </button>
      </div>
    </form>
  </dialog>
</template>
<style scoped>
.project-prompt {
  position: fixed;
  inset: calc(var(--visible-top, 0px) + 8px) 0 auto;
  margin: auto;
  top: calc(var(--visible-top, 0px) + var(--visible-height, 100dvh) / 2);
  transform: translateY(-50%);
  width: min(430px, calc(100vw - 28px));
  max-height: calc(var(--visible-height, 100dvh) - 24px);
  box-sizing: border-box;
  padding: 22px;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--ui-panel-radius);
  background: var(--panel);
  color: var(--text);
}
.project-prompt::backdrop {
  background: rgb(8 16 38 / 36%);
}
.project-prompt input {
  margin-top: 7px;
  display: block;
  font-size: 16px;
  width: 100%;
}
.project-prompt .ui-toolbar {
  justify-content: flex-end;
  margin-top: 16px;
}
@media (max-width: 620px), (max-height: 470px) {
  .project-prompt {
    padding: 14px;
  }
  .project-prompt button {
    min-height: 44px;
  }
}
</style>
