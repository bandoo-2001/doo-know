<script setup lang="ts">
import { nextTick, ref, useId, watch } from 'vue';
import { NPopover } from 'naive-ui';
import type { MarkdownAction, MarkdownToolbarState } from '../markdown-format';
import HeadingPicker from './HeadingPicker.vue';
import Icon from './Icon.vue';
import TablePicker from './TablePicker.vue';
import TextColorPicker from './TextColorPicker.vue';

const props = defineProps<{
  state: MarkdownToolbarState;
  disabled: boolean;
  label?: string;
  uploading?: boolean;
  allowPrivateResources?: boolean;
}>();
const emit = defineEmits<{
  format: [action: MarkdownAction];
  'insert-table': [rows: number, columns: number];
  upload: [];
  whiteboard: [];
  search: [];
  'insert-menu': [];
  'paste-markdown': [];
}>();

const open = ref(false);
const moreButton = ref<HTMLButtonElement>();
const morePanel = ref<HTMLElement>();
const moreId = useId();
watch(open, async (shown) => {
  if (!shown) return;
  await nextTick();
  morePanel.value
    ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
    ?.focus({ preventScroll: true });
});
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) open.value = false;
  },
);

function actionDisabled(action: MarkdownAction) {
  return props.disabled || !!props.state.disabledActions?.includes(action);
}
function format(action: MarkdownAction) {
  if (!actionDisabled(action)) emit('format', action);
}
function closeMore(restoreFocus = false) {
  open.value = false;
  if (restoreFocus) moreButton.value?.focus({ preventScroll: true });
}
function moreFormat(action: MarkdownAction) {
  closeMore();
  format(action);
}
function moreInsert(event: 'whiteboard' | 'paste-markdown') {
  closeMore(true);
  if (event === 'whiteboard') emit('whiteboard');
  else emit('paste-markdown');
}

const alignments = [
  { action: 'alignLeft', label: '左对齐', icon: 'align-left', value: 'left' },
  { action: 'alignCenter', label: '居中对齐', icon: 'align-center', value: 'center' },
  { action: 'alignRight', label: '右对齐', icon: 'align-right', value: 'right' },
] as const;
const blocks = [
  { action: 'quote', label: '引用', icon: 'quote', state: 'quote' },
  { action: 'bulletList', label: '无序列表', icon: 'list', state: 'bullet' },
  { action: 'orderedList', label: '有序列表', icon: 'ordered', state: 'ordered' },
  { action: 'taskList', label: '任务列表', icon: 'task', state: 'task' },
  { action: 'indent', label: '增加缩进', icon: 'indent' },
  { action: 'outdent', label: '减少缩进', icon: 'outdent' },
] as const;
const inserts = [
  { action: 'link', label: '插入链接', icon: 'link' },
  { action: 'codeBlock', label: '代码块', icon: 'code' },
  { action: 'rule', label: '分隔线', icon: 'rule' },
] as const;

function color(value: string | null) {
  if (props.state.styleDisabled || actionDisabled('colorDefault')) return;
  format(value ? `color:${value as `#${string}`}` : 'colorDefault');
}
function heading(level: number) {
  if (!props.state.headingDisabled)
    format(level ? (`heading${level}` as MarkdownAction) : 'paragraph');
}
function insertTable(rows: number, columns: number) {
  if (!actionDisabled('table')) emit('insert-table', rows, columns);
}
function keydown(event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const controls = Array.from(
    (event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(
      'button:not(:disabled)',
    ),
  );
  const index = controls.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? controls.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + controls.length) % controls.length;
  controls[next]?.focus();
}
function preserveSelection(event: MouseEvent) {
  if ((event.target as HTMLElement).closest('button')) event.preventDefault();
}
</script>

<template>
  <div
    class="format-toolbar editor-primary-toolbar"
    role="toolbar"
    :aria-label="label || 'Markdown 格式'"
    @keydown="keydown"
    @mousedown="preserveSelection"
  >
    <HeadingPicker
      :value="state.heading"
      :disabled="disabled || !!state.headingDisabled"
      @select="heading"
    />
    <button
      type="button"
      aria-label="加粗"
      title="加粗 · Ctrl/Cmd+B"
      :aria-pressed="state.bold"
      :disabled="actionDisabled('bold') || state.code"
      @click="format('bold')"
    >
      <b>B</b>
    </button>
    <TextColorPicker
      :value="state.color"
      :disabled="actionDisabled('colorDefault') || state.styleDisabled"
      @select="color"
    />
    <TablePicker :disabled="actionDisabled('table')" @select="insertTable" />
    <button
      type="button"
      aria-label="快捷插入"
      title="快捷插入"
      :disabled="disabled"
      @click="emit('insert-menu')"
    >
      <Icon name="plus" :size="18" />
    </button>
    <button
      v-if="allowPrivateResources"
      type="button"
      aria-label="上传附件"
      :title="uploading ? '正在上传附件，请稍候' : '上传附件'"
      :aria-busy="uploading || undefined"
      :disabled="disabled || uploading"
      @click="emit('upload')"
    >
      <Icon :name="uploading ? 'clock' : 'image'" :size="18" />
    </button>
    <button
      type="button"
      aria-label="查找替换"
      title="查找替换 · Ctrl/Cmd+F"
      @click="emit('search')"
    >
      <Icon name="search" :size="18" />
    </button>
    <NPopover v-model:show="open" trigger="click" placement="bottom-end" :show-arrow="false">
      <template #trigger>
        <button
          ref="moreButton"
          type="button"
          aria-label="更多编辑工具"
          title="更多编辑工具"
          aria-haspopup="dialog"
          :aria-controls="open ? moreId : undefined"
          :aria-expanded="open"
          :disabled="disabled"
          @keydown.esc.stop="closeMore(true)"
        >
          <Icon name="more" :size="18" />
        </button>
      </template>
      <div
        :id="moreId"
        ref="morePanel"
        class="editor-more-tools"
        role="dialog"
        aria-label="更多编辑工具"
        @keydown="keydown"
        @keydown.esc.stop.prevent="closeMore(true)"
        @mousedown="preserveSelection"
      >
        <div class="editor-more-group" role="group" aria-label="文字格式">
          <button
            type="button"
            :aria-pressed="state.italic"
            :disabled="actionDisabled('italic') || state.code"
            @click="moreFormat('italic')"
          >
            <i aria-hidden="true">I</i>斜体
          </button>
          <button
            type="button"
            :aria-pressed="state.strike"
            :disabled="actionDisabled('strike') || state.code"
            @click="moreFormat('strike')"
          >
            <s aria-hidden="true">S</s>删除线
          </button>
          <button
            type="button"
            :aria-pressed="state.code"
            :disabled="actionDisabled('inlineCode')"
            @click="moreFormat('inlineCode')"
          >
            <Icon name="inline-code" :size="16" />行内代码
          </button>
          <button
            type="button"
            :disabled="actionDisabled('clearFormatting') || state.styleDisabled"
            @click="moreFormat('clearFormatting')"
          >
            <span aria-hidden="true">T×</span>清除格式
          </button>
        </div>
        <div class="editor-more-group" role="group" aria-label="段落与列表">
          <button
            v-for="item in alignments"
            :key="item.action"
            type="button"
            :aria-pressed="state.alignment === item.value"
            :disabled="actionDisabled(item.action) || state.styleDisabled"
            @click="moreFormat(item.action)"
          >
            <Icon :name="item.icon" :size="16" />{{ item.label }}
          </button>
          <button
            v-for="item in blocks"
            :key="item.action"
            type="button"
            :aria-pressed="'state' in item ? state[item.state] : undefined"
            :disabled="actionDisabled(item.action)"
            @click="moreFormat(item.action)"
          >
            <Icon :name="item.icon" :size="16" />{{ item.label }}
          </button>
        </div>
        <div class="editor-more-group" role="group" aria-label="插入内容">
          <button
            v-for="item in inserts"
            :key="item.action"
            type="button"
            :disabled="actionDisabled(item.action) || (item.action === 'link' && state.code)"
            @click="moreFormat(item.action)"
          >
            <Icon :name="item.icon" :size="16" />{{ item.label }}
          </button>
          <button v-if="allowPrivateResources" type="button" :disabled="disabled" @click="moreInsert('whiteboard')">
            <Icon name="whiteboard" :size="16" />插入白板
          </button>
          <button type="button" :disabled="disabled" @click="moreInsert('paste-markdown')">
            <Icon name="file" :size="16" />按 Markdown 粘贴
          </button>
        </div>
      </div>
    </NPopover>
  </div>
</template>

<style scoped>
.editor-more-tools {
  width: min(292px, calc(100vw - 48px));
  max-height: min(420px, 56dvh);
  overflow-y: auto;
  overscroll-behavior: contain;
  color: var(--text);
}
.editor-more-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 2px;
}
.editor-more-group + .editor-more-group {
  margin-top: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
}
.editor-more-group button {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding: 4px 6px;
  border: 0;
  border-radius: 5px;
  color: inherit;
  background: transparent;
  text-align: start;
  font-size: 13px;
}
.editor-more-group button > :first-child {
  flex: 0 0 16px;
  text-align: center;
  color: var(--muted);
}
.editor-more-group button[aria-pressed='true'],
.editor-more-group button:not(:disabled):hover {
  color: var(--blue);
  background: var(--blue-soft);
}
.editor-more-group button:disabled {
  opacity: 0.55;
}
</style>
