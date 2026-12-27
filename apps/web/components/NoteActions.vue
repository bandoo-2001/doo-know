<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { NPopover, NButton } from 'naive-ui';
import Icon from './Icon.vue';
const props = withDefaults(
  defineProps<{
    lineNumbers: boolean;
    fullEditor: boolean;
    sourceEditor?: boolean;
    uploading?: boolean;
  }>(),
  { sourceEditor: true, uploading: false },
);
const emit = defineEmits<{
  history: [];
  move: [];
  download: [];
  portable: [];
  upload: [];
  delete: [];
  'update:lineNumbers': [value: boolean];
}>();
const open = ref(false);
const menu = ref<HTMLElement>();
const trigger = ref<InstanceType<typeof NButton>>();
const placement = ref<'bottom-end' | 'top-end'>('bottom-end');
const maxHeight = ref(560);
function measureSpace() {
  if (!open.value) return;
  const button = trigger.value?.$el as HTMLElement | undefined;
  if (!button) return;
  const rect = button.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - 12,
    above = rect.top - 12;
  placement.value = below >= above ? 'bottom-end' : 'top-end';
  maxHeight.value = Math.max(48, Math.min(560, Math.floor(Math.max(below, above))));
}
function close() {
  open.value = false;
  (trigger.value?.$el as HTMLElement | undefined)?.focus();
}
watch(open, async (shown) => {
  if (shown) {
    measureSpace();
    await nextTick();
    menu.value?.querySelector('button')?.focus();
  }
});
onMounted(() => window.addEventListener('resize', measureSpace));
onBeforeUnmount(() => window.removeEventListener('resize', measureSpace));
function action(kind: 'history' | 'upload' | 'delete' | 'move' | 'download' | 'portable') {
  if (kind === 'upload' && props.uploading) return;
  close();
  if (kind === 'history') emit('history');
  else if (kind === 'upload') emit('upload');
  else if (kind === 'move') emit('move');
  else if (kind === 'download') emit('download');
  else if (kind === 'portable') emit('portable');
  else emit('delete');
}
</script>
<template>
  <NPopover
    v-model:show="open"
    trigger="click"
    :placement="placement"
    :show-arrow="false"
    :style="{ maxHeight: maxHeight + 'px', overflowY: 'auto', scrollPaddingBlock: '8px' }"
  >
    <template #trigger>
      <NButton
        ref="trigger"
        aria-label="更多操作"
        title="更多操作"
        aria-haspopup="dialog"
        :aria-expanded="open"
        @keydown.esc="close"
      >
        <Icon name="more" />
      </NButton>
    </template>
    <div
      class="note-action-menu"
      ref="menu"
      role="dialog"
      aria-label="笔记操作"
      :inert="!open"
      :aria-hidden="!open"
      @keydown.esc.stop="close"
    >
      <section>
        <h3>文件</h3>
        <div class="note-extra-paired">
          <button @click="action('move')"><Icon name="folder" />重命名或移动</button>
          <button @click="action('history')"><Icon name="clock" />历史版本</button>
          <button :disabled="uploading" @click="action('upload')">
            <Icon name="image" />插入图片或 PDF
          </button>
          <label v-if="fullEditor && sourceEditor" class="line-number-option">
            <input
              type="checkbox"
              :checked="lineNumbers"
              @change="emit('update:lineNumbers', ($event.target as HTMLInputElement).checked)"
            />显示行号
          </label>
        </div>
      </section>
      <section v-if="$slots.organize">
        <h3>组织</h3>
        <div @click="close"><slot name="organize" /></div>
      </section>
      <section v-if="$slots.tasks">
        <h3>关联任务</h3>
        <div @click="close"><slot name="tasks" /></div>
      </section>
      <section v-if="fullEditor">
        <h3>导出与打印</h3>
        <div class="note-extra-paired">
          <button aria-label="下载完整文档" title="下载 Markdown 和实际引用的图片、附件及图形原件" @click="action('portable')">
            <Icon name="download" /><span>下载完整文档<small>含引用的图片与附件</small></span>
          </button>
          <button aria-label="下载 Markdown" title="仅下载 Markdown 原文，不包含图片和附件" @click="action('download')">
            <Icon name="file" /><span>下载 Markdown<small>仅原文，不含附件</small></span>
          </button>
        </div>
        <div @click="close"><slot name="export" /></div>
      </section>
      <section>
        <button class="danger-action" @click="action('delete')"><Icon name="trash" />移入回收站</button>
      </section>
    </div>
  </NPopover>
</template>

<style scoped>
.note-action-menu {
  color: var(--text);
  width: 334px;
  max-width: calc(100vw - 54px);
  container-type: inline-size;
}
.note-action-menu section + section {
  padding-top: 6px;
  margin-top: 4px;
  border-top: 1px solid var(--border);
}
.note-action-menu h3,
.note-action-menu small {
  display: block;
  margin: 0;
  font-size: var(--ui-caption, 12px);
  line-height: 1.5;
  color: var(--muted);
}
.note-action-menu h3 { padding: 0 7px 2px; font-weight: 600; }
.note-action-menu :deep(.note-extra-paired) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 4px;
}
.note-action-menu :deep(button),
.note-action-menu .line-number-option {
  min-height: var(--ui-control, 36px);
  scroll-margin-block: 4px;
  border-radius: var(--ui-radius, 8px);
  padding: 5px 7px;
  gap: 7px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.note-action-menu .danger-action,
.note-action-menu .danger-action :deep(svg) {
  margin-top: 0;
  border-top: 0;
  color: var(--ui-danger-text, #ac3745);
}
@container (max-width: 300px) {
  .note-action-menu :deep(.note-extra-paired button) { padding-inline: 4px; gap: 4px; }
  .note-action-menu :deep(.note-extra-paired button:has(small) svg) { display: none; }
}
</style>
