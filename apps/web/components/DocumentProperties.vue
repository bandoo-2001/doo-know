<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { Modal as AModal } from 'ant-design-vue';
import {
  readDocumentProperties,
  updateDocumentProperties,
  type DocumentPropertyValue,
} from '../../../shared/frontmatter';

const props = defineProps<{
  markdown: string;
  readOnly?: boolean;
  fileName?: string;
  saving?: boolean;
  saveError?: string;
}>();
const emit = defineEmits<{ apply: [markdown: string]; close: [] }>();
type Field = {
  key: string;
  text: string;
  initial: string;
  type: 'text' | 'number' | 'boolean' | 'list';
  editable: boolean;
  added?: boolean;
};
const parsed = computed(() => readDocumentProperties(props.markdown));
const form = ref<HTMLFormElement>();
const fields = ref<Field[]>([]);
const newKey = ref('');
const newType = ref<Field['type']>('text');
const message = ref('');
const labels: Record<string, string> = {
  title: '标题',
  tags: '标签',
  aliases: '别名',
  status: '状态',
};

watch(
  () => props.markdown,
  () => {
    fields.value = parsed.value.properties.map((property) => {
      const value = property.value;
      const type = Array.isArray(value)
        ? 'list'
        : typeof value === 'number'
          ? 'number'
          : typeof value === 'boolean'
            ? 'boolean'
            : 'text';
      const text = Array.isArray(value)
        ? value.join('\n')
        : value === null || value === undefined
          ? ''
          : String(value);
      const editable =
        property.editable &&
        (!Array.isArray(value) || value.every((item) => typeof item === 'string'));
      return { key: property.key, text, initial: text, type, editable };
    });
    for (const key of ['title', 'tags'])
      if (!fields.value.some((field) => field.key === key))
        fields.value.push({
          key,
          text: '',
          initial: '',
          type: key === 'tags' ? 'list' : 'text',
          editable: true,
        });
    newKey.value = '';
    message.value = '';
  },
  { immediate: true },
);

function add() {
  if (props.readOnly || props.saving || parsed.value.error) return;
  const key = newKey.value.trim();
  if (!key) return;
  if (fields.value.some((field) => field.key === key)) {
    message.value = '此属性已存在';
    return;
  }
  fields.value.push({
    key,
    text: newType.value === 'boolean' && !['tags', 'aliases'].includes(key) ? 'false' : '',
    initial: '',
    type: key === 'tags' || key === 'aliases' ? 'list' : newType.value,
    editable: true,
    added: true,
  });
  newKey.value = '';
  newType.value = 'text';
  message.value = '';
  void nextTick(() => form.value?.querySelector<HTMLElement>(`#document-property-${fields.value.length - 1}`)?.focus());
}

function apply() {
  if (props.readOnly || props.saving || parsed.value.error) return;
  const updates: Record<string, DocumentPropertyValue> = Object.create(null);
  for (const field of fields.value) {
    if (!field.editable || (!field.added && field.text === field.initial)) continue;
    if (field.type === 'number') {
      if (!field.text.trim() || !Number.isFinite(Number(field.text))) {
        message.value = `“${field.key}”需要填写数字`;
        return;
      }
      updates[field.key] = Number(field.text);
    } else if (field.type === 'boolean') updates[field.key] = field.text === 'true';
    else if (field.type === 'list')
      updates[field.key] = field.text
        .split(/[,，\r\n]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    else updates[field.key] = field.text;
  }
  const result = updateDocumentProperties(props.markdown, updates);
  if (!result.ok) message.value = result.message;
  else emit('apply', result.markdown);
}
</script>

<template>
  <AModal
    centered
    class="document-properties-dialog"
    :open="true"
    :title="fileName ? '笔记属性 · ' + fileName : '笔记属性'"
    :width="560"
    :footer="null"
    @cancel="!saving && emit('close')"
  >
    <form ref="form" class="document-properties" @submit.prevent="apply">
      <p v-if="readOnly" class="properties-description">只读查看笔记开头的 YAML 属性。</p>
      <p v-else-if="fileName" class="properties-description">保存会更新这篇笔记开头的 YAML 属性。</p>
      <p v-else class="properties-description">
        先将 YAML 属性应用到草稿，保存笔记后生效。
      </p>
      <p v-if="parsed.error" role="alert" class="properties-message">{{ parsed.error }}</p>
      <p v-if="!parsed.error && !fields.length" class="properties-description">
        暂时没有属性。可添加 title、tags、aliases 或其他名称。
      </p>
      <div v-for="(field, index) in fields" :key="field.key" class="property-field">
        <label :for="`document-property-${index}`">{{ labels[field.key] || field.key }}</label>
        <span v-if="!field.editable" class="properties-description"
          >复杂属性已保留，可在源码中编辑。</span
        >
        <textarea
          v-else-if="field.type === 'list'"
          :id="`document-property-${index}`"
          v-model="field.text"
          :readonly="readOnly || saving"
          rows="2"
          placeholder="用逗号、中文逗号或换行分隔"
        />
        <select
          v-else-if="field.type === 'boolean'"
          :id="`document-property-${index}`"
          v-model="field.text"
          :disabled="readOnly || saving"
        >
          <option value="true">是</option>
          <option value="false">否</option>
        </select>
        <input
          v-else
          :id="`document-property-${index}`"
          :value="field.text"
          @input="field.text = ($event.target as HTMLInputElement).value"
          :readonly="readOnly || saving"
          :type="field.type === 'number' ? 'number' : 'text'"
          step="any"
        />
      </div>
      <div v-if="!readOnly && !parsed.error" class="property-add platform-dialog-actions">
        <input
          v-model="newKey"
          aria-label="新属性名称"
          placeholder="新属性名称"
          maxlength="128"
          :disabled="saving"
          @keydown.enter.prevent="add"
        />
        <select v-model="newType" aria-label="新属性类型" :disabled="saving">
          <option value="text">文字</option>
          <option value="number">数字</option>
          <option value="boolean">开关</option>
          <option value="list">列表</option>
        </select>
        <button type="button" class="btn" :disabled="!newKey.trim() || saving" @click="add">
          添加属性
        </button>
      </div>
      <p v-if="message || saveError" role="alert" class="properties-message">
        {{ message || saveError }}
      </p>
      <div class="properties-actions platform-dialog-actions">
        <button type="button" class="btn" :disabled="saving" @click="emit('close')">
          {{ readOnly ? '关闭' : '取消' }}
        </button>
        <button
          v-if="!readOnly"
          type="submit"
          class="btn primary"
          :disabled="!!parsed.error || saving"
        >
          {{ saving ? '保存中…' : fileName ? '保存属性' : '应用到草稿' }}
        </button>
      </div>
    </form>
  </AModal>
</template>

<style scoped>
:global(.document-properties-dialog .ant-modal-content) {
  display: flex;
  flex-direction: column;
  max-height: calc(100dvh - 32px);
  border-radius: var(--ui-radius, 8px);
}
:global(.document-properties-dialog .ant-modal-header) {
  flex-shrink: 0;
}
:global(.document-properties-dialog .ant-modal-title) {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  padding-right: 36px;
}
:global(.document-properties-dialog .ant-modal-body) {
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
}

.document-properties {
  container-type: inline-size;
  color: var(--text);
}
.properties-description {
  margin: 0 0 14px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}
.property-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  margin: 12px 0;
}
.property-field label {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.property-field input,
.property-field textarea,
.property-field select,
.property-add select,
.property-add input {
  min-width: 0;
  min-height: var(--ui-control, 36px);
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--ui-field-line, var(--border));
  border-radius: var(--ui-radius, 8px);
  color: var(--text);
  background: var(--panel, #fff);
  font: inherit;
}
.property-field textarea {
  resize: vertical;
}
.property-add {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 8px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
}
.document-properties .btn {
  min-height: var(--ui-control, 36px);
}
@container (max-width: 330px) {
  .property-add { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .property-add input { grid-column: 1 / -1; }
}
@container (min-width: 430px) {
  .property-field { grid-template-columns: minmax(80px, 24%) minmax(0, 1fr); }
  .property-field label { padding-top: 8px; }
}
.properties-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  position: sticky;
  bottom: 0;
  margin-top: 12px;
  padding-block: 8px 2px;
  background: var(--panel);
}
.properties-message {
  color: var(--ui-danger-text);
  font-size: 13px;
}
</style>
