<script setup lang="ts">
import { defineAsyncComponent, ref, shallowRef } from 'vue';
import { createEditorSnippet, type EditorSnippet } from '../../../shared/editor-snippets';
import type { EditorSnapshot } from '../editor/contracts';
import type { MarkdownToolbarState } from '../editor/toolbar-state';
import type NoteEditorHost from './NoteEditorHost.vue';
import EditorToolbar from './EditorToolbar.vue';

const EditorInsertMenu = defineAsyncComponent(() => import('./EditorInsertMenu.vue'));
const MarkdownPaste = defineAsyncComponent(() => import('./MarkdownPaste.vue'));
const props = defineProps<{
  editor?: InstanceType<typeof NoteEditorHost>;
  state: MarkdownToolbarState;
  disabled: boolean;
  label?: string;
  allowPrivateResources?: boolean;
  uploading?: boolean;
}>();
const emit = defineEmits<{ upload: []; whiteboard: []; warning: [message: string] }>();
const dialog = ref<'insert' | 'paste'>();
const target = shallowRef<EditorSnapshot>();

async function openDialog(name: 'insert' | 'paste') {
  const editor = props.editor;
  if (!editor || props.disabled) return;
  try {
    const snapshot = await editor.flush();
    if (props.editor !== editor || props.disabled) return;
    target.value = snapshot;
    dialog.value = name;
  } catch (cause) {
    emit('warning', cause instanceof Error ? cause.message : '请先完成当前输入');
  }
}
function close() {
  dialog.value = undefined;
  target.value = undefined;
}
function insert(value: EditorSnippet | string) {
  const editor = props.editor,
    snapshot = target.value;
  if (!editor || !snapshot || props.disabled) return;
  const current = editor.session.snapshot();
  if (
    current.noteId !== snapshot.noteId ||
    current.generation !== snapshot.generation ||
    current.revision !== snapshot.revision
  ) {
    close();
    emit('warning', '正文已变化，请重新选择插入位置');
    return;
  }
  const ok =
    typeof value === 'string'
      ? editor.pasteMarkdown(value, snapshot.markdown, snapshot.selection)
      : editor.insertSourceSnippet(
          createEditorSnippet(value.id, snapshot.markdown).markdown,
          snapshot.markdown,
          snapshot.selection,
        );
  if (ok) close();
  else emit('warning', '暂时无法插入，请重新选择插入位置');
}
defineExpose({ openInsertMenu: () => openDialog('insert') });
</script>

<template>
  <EditorToolbar
    :state="state"
    :disabled="disabled || !editor"
    :label="label || '正文格式'"
    :allow-private-resources="allowPrivateResources"
    :uploading="uploading"
    @format="editor?.format($event)"
    @insert-table="(rows, columns) => editor?.insertTable(rows, columns)"
    @search="editor?.openSearch()"
    @insert-menu="openDialog('insert')"
    @paste-markdown="openDialog('paste')"
    @upload="emit('upload')"
    @whiteboard="emit('whiteboard')"
  />
  <EditorInsertMenu
    v-if="dialog === 'insert'"
    open
    :read-only="disabled"
    :allow-private-resources="allowPrivateResources"
    @insert="insert"
    @close="close"
  />
  <MarkdownPaste v-if="dialog === 'paste'" :read-only="disabled" @insert="insert" @close="close" />
</template>
