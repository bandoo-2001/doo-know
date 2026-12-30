<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue';
import type { Editor } from '@tiptap/core';
import type { TaskBlock } from '../../editor/task-description';
import { createFloatingTools, virtualAnchor } from '../../editor/floating-tools';
import Icon from '../Icon.vue';

const props = defineProps<{
  editor?: Editor;
  field?: HTMLTextAreaElement | null;
  trigger?: HTMLButtonElement;
  mode: 'selection' | 'manual' | 'link';
}>();
const emit = defineEmits<{ format: [action: string, href?: string]; close: [] }>();
const marks = [
  ['bold', '加粗', 'B'],
  ['italic', '斜体', 'I'],
  ['strike', '删除线', 'S'],
  ['underline', '下划线', 'U'],
  ['highlight', '高亮', 'A'],
  ['code', '行内代码', ''],
];
const blocks: [TaskBlock, string, string][] = [
  ['paragraph', '正文', 'T'],
  ['heading1', '一级标题', 'H₁'],
  ['heading2', '二级标题', 'H₂'],
  ['heading3', '三级标题', 'H₃'],
  ['bulletList', '无序列表', 'list'],
  ['orderedList', '有序列表', 'ordered'],
  ['taskList', '检查项', 'task'],
  ['blockquote', '引用', 'quote'],
];
const panel = ref<HTMLElement>();
const url = ref<HTMLInputElement>();
const href = ref('');
const error = ref(false);
const menu = ref(false);
const style = ref<CSSProperties>({ visibility: 'hidden' });
const current = ref<TaskBlock>('paragraph');
const active = ref<string[]>([]);
let floating: ReturnType<typeof createFloatingTools> | undefined;

// Textareas have no DOM Range. Measure just the prefix, mirroring line wrapping
// so the floating tools stay with the selection even in a long description.
function nativeRect(field: HTMLTextAreaElement) {
  const box = field.getBoundingClientRect();
  const measure = document.createElement('div');
  const css = getComputedStyle(field);
  Object.assign(measure.style, {
    position: 'fixed',
    visibility: 'hidden',
    pointerEvents: 'none',
    left: '0',
    top: '0',
    width: field.clientWidth + 'px',
    boxSizing: 'border-box',
    font: css.font,
    padding: css.padding,
    lineHeight: css.lineHeight,
    letterSpacing: css.letterSpacing,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    tabSize: css.tabSize,
  });
  measure.textContent = field.value.slice(0, field.selectionStart);
  const start = document.createElement('span');
  start.textContent = field.value.slice(field.selectionStart, field.selectionEnd);
  measure.append(start);
  document.body.append(measure);
  const r = start.getClientRects()[0] || start.getBoundingClientRect();
  measure.remove();
  return new DOMRect(box.left + r.x, box.top + r.y - field.scrollTop, r.width, r.height);
}
function referenceRect() {
  if (props.mode === 'manual' && props.trigger) return props.trigger.getBoundingClientRect();
  if (props.editor && !props.editor.isDestroyed) {
    const { view, state } = props.editor;
    const a = view.coordsAtPos(state.selection.from);
    const b = view.coordsAtPos(state.selection.to);
    return new DOMRect(a.left, a.top, a.top === b.top ? b.right - a.left : 0, a.bottom - a.top);
  }
  return props.field ? nativeRect(props.field) : new DOMRect();
}
function refresh() {
  const editor = props.editor;
  active.value = editor
    ? [...marks.map(([name]) => name), 'link'].filter((name) => editor.isActive(name))
    : [];
  current.value =
    blocks.find(([name]) =>
      name.startsWith('heading')
        ? editor?.isActive('heading', { level: Number(name.at(-1)) })
        : name !== 'paragraph' && editor?.isActive(name),
    )?.[0] ?? 'paragraph';
  void floating?.update();
}
async function applyLink() {
  const link = href.value.trim();
  const { taskLink } = await import('../../editor/task-description');
  if (!taskLink(link)) {
    error.value = true;
    url.value?.focus();
    return;
  }
  emit('format', 'link', link);
}
function escape() {
  if (menu.value) {
    menu.value = false;
    void nextTick(() => panel.value?.querySelector('button')?.focus());
  } else emit('close');
}
function openMenu() {
  menu.value = true;
  void nextTick(() =>
    panel.value
      ?.querySelector<HTMLButtonElement>('[aria-checked="true"]')
      ?.focus({ preventScroll: true }),
  );
}
function navigate(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    escape();
    return;
  }
  if (!menu.value || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = Array.from(panel.value?.querySelectorAll('button') ?? []);
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const target =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[target]?.focus();
}
function position() {
  floating?.stop();
  if (!panel.value) return;
  const anchor = props.editor?.view.dom ?? props.field ?? props.trigger;
  const firstLine =
    props.trigger && referenceRect().top - props.trigger.getBoundingClientRect().bottom < 52;
  floating = createFloatingTools(
    virtualAnchor(referenceRect, anchor),
    panel.value,
    {
      placement: props.mode === 'manual' ? 'bottom-end' : firstLine ? 'bottom' : 'top',
      gap: 8,
      padding: 8,
    },
    (next) => {
      style.value = next;
    },
  );
  refresh();
  if (props.mode === 'link') {
    href.value = props.editor?.getAttributes('link').href || '';
    url.value?.focus({ preventScroll: true });
    url.value?.select();
  }
}
watch(
  () => props.editor,
  (editor, _, clean) => {
    editor?.on('transaction', refresh);
    clean(() => editor?.off('transaction', refresh));
  },
  { immediate: true },
);
watch([() => props.mode, () => props.editor, menu], position, { flush: 'post' });
onMounted(() => {
  position();
  document.addEventListener('selectionchange', refresh);
});
onBeforeUnmount(() => {
  floating?.stop();
  document.removeEventListener('selectionchange', refresh);
});
</script>
<template>
  <Teleport to="body">
    <div
      ref="panel"
      class="todo-description-tools"
      :style="style"
      :role="menu ? 'menu' : mode === 'link' ? 'dialog' : 'toolbar'"
      :aria-label="menu ? '段落格式' : mode === 'link' ? '设置链接' : '任务说明格式'"
      @keydown.stop="navigate"
      @mousedown="($event.target as HTMLElement).closest('button') && $event.preventDefault()"
    >
      <template v-if="mode === 'link'">
        <div class="todo-description-link">
          <input
            ref="url"
            type="text"
            inputmode="url"
            v-model="href"
            aria-label="链接地址"
            placeholder="https://…"
            @input="error = false"
            @keydown.enter.prevent="applyLink"
          />
          <button
            v-if="active.includes('link')"
            type="button"
            aria-label="移除链接"
            @click="emit('format', 'link', '')"
          >
            移除
          </button>
          <button type="button" aria-label="应用链接" title="应用链接" @click="applyLink">
            <Icon name="check" :size="16" />
          </button>
          <button type="button" aria-label="取消链接" title="取消" @click="emit('close')">
            <Icon name="close" :size="16" />
          </button>
        </div>
        <span v-if="error" role="alert">请输入完整的网址、邮箱或电话链接</span>
      </template>
      <template v-else-if="menu">
        <button
          v-for="([key, label, icon], i) in blocks"
          :key="key"
          role="menuitemradio"
          type="button"
          :aria-checked="current === key"
          @click="emit('format', key)"
        >
          <span v-if="i < 4" aria-hidden="true">{{ icon }}</span
          ><Icon v-else :name="icon" :size="15" /> {{ label
          }}<Icon v-if="current === key" name="check" :size="14" />
        </button>
      </template>
      <template v-else>
        <button
          type="button"
          class="todo-description-paragraph"
          aria-label="段落格式"
          aria-haspopup="menu"
          title="段落格式"
          @click="openMenu"
        >
          T <Icon name="chevron" :size="11" />
        </button>
        <button
          v-for="[key, label, letter] in marks"
          :key="key"
          type="button"
          :title="label"
          :aria-label="label"
          :aria-pressed="active.includes(key)"
          @click="emit('format', key)"
        >
          <span v-if="letter" :class="'is-' + key">{{ letter }}</span
          ><Icon v-else name="inline-code" :size="16" />
        </button>
        <button
          type="button"
          title="链接"
          aria-label="链接"
          :aria-pressed="active.includes('link')"
          @click="emit('format', 'link')"
        >
          <Icon name="link" :size="16" />
        </button>
      </template>
    </div>
  </Teleport>
</template>
