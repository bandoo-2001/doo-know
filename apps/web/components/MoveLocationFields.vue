<script setup lang="ts">
import { useId } from 'vue';
import { Checkbox as ACheckbox, Input as AInput } from 'ant-design-vue';
import DirectoryTreeSelect from './DirectoryTreeSelect.vue';
import MoveReferenceReview from './MoveReferenceReview.vue';
import Icon from './Icon.vue';

defineProps<{
  path: string;
  folders: { label: string; value: string }[];
  subtree?: boolean;
  note?: boolean;
  busy: boolean;
}>();
const folder = defineModel<string>('folder', { required: true });
const name = defineModel<string>('name', { required: true });
const updateReferences = defineModel<boolean>('updateReferences', { required: true });
const emit = defineEmits<{ ready: [value: boolean] }>();
const id = useId();
</script>

<template>
  <div class="move-fields">
    <div class="move-source">
      <Icon :name="subtree ? 'folder' : 'file'" :size="18" />
      <span :title="path">{{ path }}</span>
    </div>
    <div class="move-field">
      <label :for="id + '-directory'">目标目录</label>
      <DirectoryTreeSelect
        :id="id + '-directory'"
        v-model:value="folder"
        :folders="folders"
        label="目标目录"
        :disabled="busy"
      />
      <small v-if="note && !folder">知识库根目录仅支持 README.md。</small>
    </div>
    <div class="move-field">
      <label :for="id + '-name'">{{ subtree ? '文件夹名' : '文件名' }}</label>
      <AInput
        :id="id + '-name'"
        v-model:value="name"
        :maxlength="note ? undefined : 180"
        :disabled="busy"
        :autofocus="note"
      />
      <small v-if="note">保留笔记身份、历史版本和分享链接，不会覆盖已有文件。</small>
    </div>
    <MoveReferenceReview :path="path" :subtree="subtree" @ready="emit('ready', $event)">
      <ACheckbox v-model:checked="updateReferences" :disabled="busy">同时更新引用链接</ACheckbox>
    </MoveReferenceReview>
  </div>
</template>

<style>
:root .dialog-card.n-card.move-dialog {
  --move-inset: clamp(16px, 4vw, 22px);
  width: min(520px, calc(100vw - 24px));
  border-radius: 14px;
  box-shadow: 0 16px 56px #12234326, 0 4px 12px #1223430d;
}
.move-dialog.n-card > .n-card-header {
  padding: 18px var(--move-inset) 12px;
}
.move-dialog.n-card > .n-card-content {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0 var(--move-inset) 16px;
  color: var(--text);
  line-height: 1.5;
}
.move-dialog.n-card > .n-card__footer {
  padding: 12px var(--move-inset);
  border-top: 1px solid var(--border);
}
.move-dialog .dialog-actions { margin: 0; }
.move-dialog .ant-alert { margin: 12px 0 0; }
.move-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  font-size: 13px;
}
.move-fields .move-source {
  display: flex;
  align-items: center;
  gap: 9px;
  color: var(--muted);
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--surface);
  overflow-wrap: anywhere;
}
.move-source svg { flex: none; color: var(--blue); }
.move-fields .move-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
}
.move-dialog .move-field > label:not([class*='ant-']) {
  margin: 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 550;
}
.move-field small { color: var(--muted); font-size: 12px; }
@media (max-width: 520px) {
  .move-dialog.n-card > .n-card-header { padding: 14px var(--move-inset) 10px !important; }
  .move-fields { gap: 12px; }
  .move-dialog .dialog-actions > button { flex: 1; }
}
</style>
