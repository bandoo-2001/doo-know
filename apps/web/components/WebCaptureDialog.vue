<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { Alert as AAlert, Button as AButton, Input as AInput } from 'ant-design-vue';
import { NModal } from 'naive-ui';
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { api } from '../api';
import AppendTopic from './ai/AppendTopic.vue';
import { sha256Hex } from '../../../shared/sha256';

interface WebCapture {
  fromQuotes?: boolean;
  title: string;
  sourceUrl: string;
  markdown: string;
}

const emit = defineEmits<{
  close: [];
  ask: [value: WebCapture];
  saved: [note: { id: string; relativePath: string }];
}>();

const emptyCapture: WebCapture = { title: '', sourceUrl: '', markdown: '' };
const props = defineProps<{
  initial?: WebCapture;
  entries?: import('../../../shared/contracts').TreeEntry[];
  active?: string;
  dirty?: boolean;
}>();
const url = ref(props.initial?.sourceUrl || '');
const urlInput = ref<{ focus: (options?: { cursor: 'all' }) => void }>();
const previewHeading = ref<HTMLElement>();
const capture = ref({ ...(props.initial || emptyCapture) });
const editing = ref(false);
const busy = ref(false);
const error = ref('');
const readingNotice = ref('');
async function readLater() {
  if (busy.value || !sourceUrl.value) return;
  const web = new URL(sourceUrl.value);
  web.search = '';
  web.hash = '';
  if (web.href.length > 2048) {
    error.value = '网址过长，请用较短的原文链接';
    return;
  }
  if (!confirm('只将标题和以下地址加入阅读中心，不保存网页正文。\n' + web.href)) return;
  error.value = '';
  busy.value = true;
  try {
    const { scope, version, data } =
      await api<import('../../../shared/studio').StudioSnapshot>('/api/studio');
    if (data.reading.some((r) => r.source === web.href)) {
      readingNotice.value = '阅读列表已有此链接，已保留阅读进度。';
      return;
    }
    const entry = {
      id: crypto.randomUUID(),
      name: (capture.value.title.trim() || web.hostname).slice(0, 120),
      source: web.href,
      progress: 0,
      quotes: [],
    };
    await api('/api/studio', 'PUT', {
      scope,
      version,
      changes: [{ collection: 'reading', put: [entry] }],
    });
    readingNotice.value = '已加入阅读中心，可稍后打开原网页。';
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请先核对阅读列表';
  } finally {
    busy.value = false;
  }
}
const addTo = ref<{ key: string; content: string }>();
async function openTopic() {
  const address = sourceUrl.value ? new URL(sourceUrl.value) : null;
  if (address) {
    address.search = '';
    address.hash = '';
  }
  const origin = address?.href ?? '';
  const body = linkOnly.value ? '仅保存链接，未读取正文。' : capture.value.markdown;
  const title = capture.value.title.trim().replace(/[\r\n]/g, ' ') || '网页摘录';
  const content =
    '## ' +
    title +
    ' · ' +
    new Date().toLocaleDateString() +
    '\n\n' +
    (origin ? '来源 ' + origin + '\n\n' : '') +
    body
      .split(/\r?\n/)
      .map((line) => '> ' + line)
      .join('\n') +
    '\n\n我的理解：';
  addTo.value = { key: await sha256Hex(JSON.stringify([origin, body])), content };
}
let saveAttempt: (WebCapture & { requestId: string }) | undefined;

const markdown = new MarkdownIt({ html: false });
const preview = computed(() =>
  DOMPurify.sanitize(markdown.render(capture.value.markdown), {
    FORBID_TAGS: ['img'],
    FORBID_ATTR: ['href'],
  }),
);
const extracted = computed(() => !!capture.value.sourceUrl || !!capture.value.markdown);
const sourceUrl = computed(() => httpUrl(capture.value.sourceUrl));
const linkOnly = computed(() => {
  if (!sourceUrl.value) return false;
  const text = capture.value.markdown.trim();
  // System shares and the clipper escape Markdown punctuation in plain text.
  return !text || httpUrl(text.replace(/\\([\\`*_~\[\]<>#!&$])/g, '$1')) === sourceUrl.value;
});
const canSubmit = computed(() =>
  extracted.value
    ? !!(capture.value.title.trim() && capture.value.markdown.trim())
    : !!url.value.trim(),
);

function httpUrl(value: string) {
  try {
    const parsed = new URL(value);
    if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password)
      return parsed.href;
  } catch {
    // Let the caller show an error for incomplete or invalid input.
  }
}

async function changeLink() {
  readingNotice.value = '';
  capture.value = { ...emptyCapture };
  editing.value = false;
  error.value = '';
  await nextTick();
  urlInput.value?.focus({ cursor: 'all' });
}

async function submit() {
  if (busy.value || !canSubmit.value) return;
  error.value = '';
  if (!extracted.value && !httpUrl(url.value.trim())) {
    error.value = '请输入完整的 HTTP 或 HTTPS 网页链接';
    return;
  }
  busy.value = true;
  try {
    if (!extracted.value) {
      capture.value = await api<WebCapture>('/api/web-capture/preview', 'POST', {
        url: url.value.trim(),
      });
      await nextTick();
      previewHeading.value?.focus();
      return;
    }
    const input = {
      title: capture.value.title.trim(),
      sourceUrl: capture.value.sourceUrl,
      markdown: capture.value.markdown,
    };
    if (
      !saveAttempt ||
      input.title !== saveAttempt.title ||
      input.sourceUrl !== saveAttempt.sourceUrl ||
      input.markdown !== saveAttempt.markdown
    ) {
      saveAttempt = { ...input, requestId: crypto.randomUUID() };
    }
    const note = await api<{ id: string; relativePath: string }>(
      '/api/web-capture/save',
      'POST',
      saveAttempt,
    );
    emit('saved', note);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '操作失败，请重试';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <NModal
    :show="true"
    preset="card"
    class="dialog-card web-capture-dialog"
    :title="props.initial?.fromQuotes ? '保存摘录笔记' : '保存网页'"
    :aria-label="props.initial?.fromQuotes ? '保存摘录笔记' : '保存网页'"
    appear
    :mask-closable="false"
    :close-on-esc="!busy"
    :closable="!busy"
    @after-enter="urlInput?.focus()"
    @update:show="!$event && emit('close')"
  >
    <form :aria-busy="busy" @submit.prevent="submit">
      <AAlert v-if="error" type="error" :message="error" role="alert" />
      <AAlert v-if="readingNotice" type="success" :message="readingNotice" role="status" />
      <template v-if="!extracted">
        <label for="web-capture-url">网页链接</label>
        <AInput
          id="web-capture-url"
          ref="urlInput"
          v-model:value="url"
          type="url"
          inputmode="url"
          placeholder="https://example.com/article"
          :maxlength="4096"
          :disabled="busy"
          @update:value="error = ''"
        />
      </template>
      <template v-else>
        <label for="web-capture-title">笔记标题</label>
        <AInput
          id="web-capture-title"
          v-model:value="capture.title"
          :maxlength="240"
          :disabled="busy"
        />
        <div v-if="capture.sourceUrl" class="web-capture-source">
          <span>原网页</span>
          <a v-if="sourceUrl" :href="sourceUrl" target="_blank" rel="noopener noreferrer">{{
            capture.sourceUrl
          }}</a>
          <span v-else>{{ capture.sourceUrl }}</span>
        </div>
        <div class="web-capture-preview-heading">
          <h3 id="web-capture-preview-title" ref="previewHeading" tabindex="-1">
            {{ linkOnly ? '仅收到链接，尚未读取正文' : '正文预览' }}
          </h3>
          <AButton
            html-type="button"
            size="small"
            type="text"
            :disabled="busy"
            @click="editing = !editing"
          >
            {{ editing ? '查看预览' : '编辑 Markdown' }}
          </AButton>
        </div>
        <AInput.TextArea
          v-if="editing"
          v-model:value="capture.markdown"
          aria-label="Markdown 正文"
          class="web-capture-editor"
          :rows="8"
          :disabled="busy"
        />
        <section
          v-else
          class="markdown web-capture-preview"
          aria-labelledby="web-capture-preview-title"
          tabindex="0"
          v-html="preview"
        ></section>
      </template>
      <div class="dialog-actions">
        <AButton v-if="extracted" html-type="button" :disabled="busy" @click="changeLink"
          >更换链接</AButton
        >
        <AButton html-type="button" :disabled="busy" @click="emit('close')">取消</AButton>
        <AButton
          v-if="sourceUrl && !props.initial?.fromQuotes"
          html-type="button"
          :disabled="busy || !!readingNotice"
          @click="readLater"
          >稍后读</AButton
        >
        <AButton
          v-if="extracted"
          html-type="button"
          :disabled="
            busy || linkOnly || !capture.markdown.trim() || capture.markdown.length > 24000
          "
          @click="emit('ask', capture)"
          >问助手</AButton
        >
        <AButton v-if="extracted && entries" html-type="button" :disabled="busy" @click="openTopic"
          >加入专题</AButton
        >
        <small v-if="linkOnly">请先编辑并粘贴原文，或点「更换链接」后提取公开网页正文。</small>
        <small v-if="extracted && capture.markdown.length > 24000"
          >提问请先编辑到 24,000 字以内</small
        >
        <AButton type="primary" html-type="submit" :loading="busy" :disabled="busy || !canSubmit">
          {{ extracted ? '保存到收集箱' : '提取正文' }}
        </AButton>
      </div>
    </form>
  </NModal>
  <AppendTopic
    v-if="addTo && entries"
    :excerpt="addTo"
    :entries="entries"
    :active="active"
    :dirty="dirty"
    @close="addTo = undefined"
    @saved="
      (id, path) => {
        addTo = undefined;
        emit('saved', { id, relativePath: path });
      }
    "
  />
</template>

<style scoped>
:global(.web-capture-dialog) {
  width: 640px;
}
.web-capture-source {
  display: flex;
  gap: 8px;
  margin-top: 10px;
  align-items: baseline;
}
.web-capture-source > :first-child {
  flex-shrink: 0;
  color: var(--muted);
}
.web-capture-source > :last-child {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.web-capture-preview-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 14px 0 8px;
}
.web-capture-preview-heading h3 {
  margin: 0;
  font-size: 14px;
}
.web-capture-preview {
  padding: 12px 16px;
  max-height: min(40dvh, 340px);
  min-height: 92px;
  overflow: auto;
  overflow-wrap: anywhere;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
}
.web-capture-preview :deep(:first-child) {
  margin-top: 0;
}
.web-capture-preview :deep(:last-child) {
  margin-bottom: 0;
}
.web-capture-editor {
  font-family: ui-monospace, monospace;
}
</style>
