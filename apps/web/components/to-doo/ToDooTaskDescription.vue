<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, triggerRef, watch } from 'vue';
import type { Editor } from '@tiptap/core';
import { Textarea as ATextarea } from 'ant-design-vue';
import type { TaskBlock } from '../../editor/task-description';
import { hasTaskMarkdown } from '../../to-doo-description-text';
import Icon from '../Icon.vue';
import ToDooDescriptionTools from './ToDooDescriptionTools.vue';

const value = defineModel<string>({ required: true });
const props = defineProps<{ creating?: boolean; disabled?: boolean }>();
const root = ref<HTMLElement>();
const host = ref<HTMLElement>();
const formatButton = ref<HTMLButtonElement>();
const editor = shallowRef<Editor>();
const raw = ref(false);
const hint = ref('');
const tools = ref<'selection' | 'manual' | 'link'>();
let library: typeof import('../../editor/task-description') | undefined;
let generation = 0;
let last = value.value;

function nativeField() {
  return root.value?.querySelector('textarea');
}
function focus() {
  if (editor.value) editor.value.commands.focus();
  else nativeField()?.focus();
}
defineExpose({ focus });

function change(text: string) {
  last = text;
  value.value = text;
}
function destroyEditor() {
  generation++;
  tools.value = undefined;
  editor.value?.destroy();
  editor.value = undefined;
}
function selection() {
  if (document.activeElement?.closest('.todo-description-tools')) return;
  if (tools.value === 'manual' || tools.value === 'link' || raw.value || props.disabled) return;
  const field = nativeField();
  const selected = editor.value
    ? editor.value.isFocused && !editor.value.state.selection.empty && !editor.value.view.composing
    : field && document.activeElement === field && field.selectionStart !== field.selectionEnd;
  tools.value = selected ? 'selection' : undefined;
}

async function activate(select = false) {
  if (editor.value) return editor.value;
  const id = ++generation;
  const text = value.value;
  const field = nativeField();
  const from = field?.selectionStart ?? 0;
  const to = field?.selectionEnd ?? from;
  try {
    library ??= await import('../../editor/task-description');
    if (id !== generation || !host.value || text !== value.value) return;
    const plain = !hasTaskMarkdown(text);
    const doc = plain ? library.plainTaskDescription(text) : library.readTaskDescription(text);
    if (!doc) {
      raw.value = true;
      tools.value = undefined;
      hint.value = '说明中含有暂不支持的格式，已保留 Markdown 原文。';
      return;
    }
    // Setting content, focusing, and switching views never publish a draft.
    // Undo back to the initial document also restores its exact source.
    const instance = library.createTaskEditor(host.value, doc, {
      onUpdate: ({ editor: current }) => {
        change(
          current.state.doc.eq(original) ? text : library!.writeTaskDescription(current.getJSON()),
        );
        if (tools.value === 'manual' && current.state.selection.empty) tools.value = undefined;
        triggerRef(editor);
      },
      onSelectionUpdate: selection,
      onFocus: selection,
    });
    const original = instance.state.doc;
    editor.value = instance;
    instance.setEditable(!props.disabled, false);
    hint.value = '';
    raw.value = false;
    if (select && plain) {
      instance.commands.setTextSelection({
        from: library.taskPosition(text, from),
        to: library.taskPosition(text, to),
      });
    }
    await nextTick();
    if (id !== generation || instance.isDestroyed) return;
    return instance;
  } catch {
    if (id !== generation) return;
    destroyEditor();
    raw.value = true;
    hint.value = '无法打开排版视图，可以继续编辑 Markdown 原文。';
  }
}
function showFormatted() {
  if (!raw.value && !editor.value && hasTaskMarkdown(value.value)) void activate();
}
function switchView() {
  if (raw.value) {
    void activate().then((instance) => instance?.commands.focus());
  } else {
    destroyEditor();
    raw.value = true;
    void nextTick(focus);
  }
}
async function format(action: string, url?: string) {
  const current = await activate(true);
  if (!current || props.disabled) return;
  if (action === 'link') {
    if (url == null) {
      tools.value = 'link';
      return;
    }
    const chain = current.chain().focus().extendMarkRange('link');
    if (!url) chain.unsetLink().run();
    else if (current.state.selection.empty && !current.isActive('link'))
      chain
        .insertContent({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] })
        .run();
    else chain.setLink({ href: url }).run();
    current.commands.setTextSelection(current.state.selection.to);
    tools.value = undefined;
  } else if (['bold', 'italic', 'underline', 'strike', 'highlight', 'code'].includes(action)) {
    current.chain().focus().toggleMark(action).run();
  } else {
    library!.setTaskBlock(current, action as TaskBlock);
    tools.value = undefined;
  }
  triggerRef(editor);
}
function keys(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape' && tools.value) {
    event.preventDefault();
    event.stopPropagation();
    tools.value = undefined;
    return;
  }
  if (raw.value || !(event.metaKey || event.ctrlKey) || event.altKey || props.disabled) return;
  // Keep select-all scoped to the description even when a touch browser
  // maps Ctrl+A to the beginning of the line or forwards Meta+A to the host.
  if (
    editor.value &&
    event.target === editor.value.view.dom &&
    event.key.toLowerCase() === 'a' &&
    !event.shiftKey
  ) {
    event.preventDefault();
    event.stopPropagation();
    editor.value.commands.selectAll();
    return;
  }
  const action = ({ b: 'bold', i: 'italic', u: 'underline', k: 'link' } as Record<string, string>)[
    event.key.toLowerCase()
  ];
  if (action && (!editor.value || action === 'link')) {
    event.preventDefault();
    event.stopPropagation();
    void format(action);
  }
}
function dismiss(event: Event) {
  if (
    !(event.target instanceof Element) ||
    root.value?.contains(event.target) ||
    event.target.closest('.todo-description-tools')
  )
    return;
  tools.value = undefined;
}
function nativePaste() {
  if (!raw.value)
    requestAnimationFrame(() => {
      if (
        root.value &&
        !editor.value &&
        !raw.value &&
        document.activeElement === nativeField() &&
        hasTaskMarkdown(value.value)
      )
        void activate().then((instance) => instance?.commands.focus('end'));
    });
}
function nativeBlur(event: FocusEvent) {
  if (
    event.relatedTarget instanceof Element &&
    (root.value?.contains(event.relatedTarget) ||
      event.relatedTarget.closest('.todo-description-tools'))
  )
    return;
  if (!editor.value) showFormatted();
}

watch(value, (text) => {
  if (text === last) return;
  last = text;
  destroyEditor();
  hint.value = '';
  raw.value = false;
  void nextTick(showFormatted);
});
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) tools.value = undefined;
    editor.value?.setEditable(!disabled, false);
  },
);
onMounted(() => {
  showFormatted();
  document.addEventListener('pointerdown', dismiss, true);
  document.addEventListener('focusin', dismiss);
  document.addEventListener('selectionchange', selection);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismiss, true);
  document.removeEventListener('focusin', dismiss);
  document.removeEventListener('selectionchange', selection);
  destroyEditor();
});
</script>

<template>
  <div
    ref="root"
    class="todo-document-description"
    :class="{ 'is-creating': creating, 'is-source': raw }"
    @keydown.capture="keys"
  >
    <div class="todo-description-heading">
      <span class="todo-document-field-label" @click="focus">任务说明</span>
      <button
        v-if="!raw"
        type="button"
        ref="formatButton"
        title="文字格式"
        aria-label="文字格式"
        :disabled="disabled"
        :aria-expanded="!!tools"
        @mousedown.prevent
        @click="tools = tools ? undefined : 'manual'"
      >
        Aa
      </button>
      <button
        type="button"
        :title="raw ? '切换到排版视图' : '编辑 Markdown 源码'"
        :aria-label="raw ? '切换到排版视图' : '编辑 Markdown 源码'"
        :disabled="disabled"
        @mousedown.prevent
        @click="switchView"
      >
        <template v-if="raw">排版</template>
        <Icon v-else name="inline-code" :size="15" />
      </button>
    </div>
    <p v-if="hint" class="todo-description-hint" role="status">{{ hint }}</p>
    <div
      ref="host"
      v-show="editor"
      class="todo-description-host"
      :class="{ 'is-empty': editor?.isEmpty }"
    ></div>
    <ATextarea
      v-if="!editor"
      aria-label="任务说明"
      :value="value"
      @update:value="change"
      :auto-size="creating ? false : { minRows: 1 }"
      :rows="creating ? 3 : 1"
      :disabled="disabled"
      :placeholder="raw ? '输入 Markdown…' : '添加说明，或记下下一步…'"
      @select="selection"
      @blur="nativeBlur"
      @paste="nativePaste"
    />
    <ToDooDescriptionTools
      v-if="tools && !disabled"
      :mode="tools"
      :editor="editor"
      :field="nativeField()"
      :trigger="formatButton"
      @format="format"
      @close="
        tools = undefined;
        focus();
      "
    />
  </div>
</template>

<style src="../../to-doo-description.css"></style>
