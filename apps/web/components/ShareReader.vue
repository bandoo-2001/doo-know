<script setup lang="ts">
import ShareReadingTools from './ShareReadingTools.vue';
import {syncDiagrams,clearDiagrams} from '../whiteboards/diagrams';
import {watch, defineAsyncComponent} from 'vue';
import type { PublicShareAccess, SharePageState } from '../../../shared/share-contracts';
const PublicShareEditor = defineAsyncComponent(() => import('./PublicShareEditor.vue'));
import { renderShareMarkdown } from '../share-markdown';
import { deferRenderedImages } from '../image-requests';

import { ref, computed, onMounted, onUnmounted, nextTick } from 'vue';
import DOMPurify from 'dompurify';
import { api, ApiError } from '../api';
import Icon from './Icon.vue';
import { Button as AButton, Alert as AAlert, Spin as ASpin } from 'ant-design-vue';
const props = defineProps<{ token: string }>();
const access = ref<PublicShareAccess>({ permission: 'view', expiresAt: null, canEdit: false });
const editing = ref(false);
let editSaved = false;
async function closeEditor() { editing.value = false; if (editSaved) { editSaved = false; await loadShare(); } }
const doc = ref<any>(),
  error = ref(''),
  missing = ref(false),
  fragmentError = ref(''),
  opening = ref(false),
  article = ref<HTMLElement>();
const large = ref(false),
  nextCursor = ref<string>(),
  loading = ref(false);
const serverReader = document.getElementById('share-ssr');
const initial: SharePageState | undefined = serverReader?.dataset.page
  ? JSON.parse(serverReader.dataset.page)
  : undefined;
if (initial?.kind === 'ready') {
  access.value = initial;
  large.value = !!initial.large;
  nextCursor.value = initial.nextCursor;
  doc.value = {
    ...initial,
    html: DOMPurify.sanitize(serverReader!.querySelector('.markdown')!.innerHTML),
  };
} else if (initial?.kind === 'missing' || initial?.kind === 'error') {
  missing.value = initial.kind === 'missing';
  error.value = missing.value ? '分享不存在或已取消' : '暂时无法读取分享笔记';
}
const headings = computed(() =>
  (doc.value?.headings || []).filter(
    (heading: { text: string }, index: number) => index !== 0 || heading.text !== doc.value.title,
  ),
);
let disposed = false;
function readError(cause: unknown, cursor?: string) {
  if (cause instanceof ApiError && cause.status === 404) {
    missing.value = true;
    error.value = '分享不存在或已取消';
  } else if (cursor && doc.value?.html) {
    fragmentError.value = '下一片段读取失败，当前内容已保留。请检查连接后重试。';
  } else {
    missing.value = false;
    error.value = '暂时无法读取分享笔记';
  }
}
async function readPage(cursor?: string) {
  if (loading.value) return;
  loading.value = true;
  fragmentError.value = '';
  try {
    let result: any;
    for (let i = 0; i < 60; i++) {
      if (disposed) return;
      result = await api(
        `/api/public/shares/${encodeURIComponent(props.token)}/read`,
        'POST',
        cursor ? { cursor } : {},
      );
      if (result.kind === 'ready') break;
      if (!['queued', 'running'].includes(result.operation.status)) throw new Error();
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (result.kind !== 'ready') throw new Error();
    if (disposed) return;
    const page = result.data;
    doc.value = {
      title: doc.value?.title || page.content.match(/^#\s+(.+)$/m)?.[1] || '分享笔记',
      updatedAt: new Date(Number(BigInt(page.modifiedAt) / 1000000n)).toISOString(),
      html: renderShareMarkdown(page.content, props.token),
      headings: [],
    };
    nextCursor.value = page.nextCursor;
    if (cursor) {
      await nextTick();
      article.value?.scrollIntoView({ block: 'start' });
    }
  } catch (cause) {
    if (!disposed) readError(cause, cursor);
  } finally {
    loading.value = false;
  }
}
async function loadShare() {
  if (opening.value || loading.value) return;
  opening.value = true;
  error.value = '';
  fragmentError.value = '';
  missing.value = false;
  nextCursor.value = undefined;
  try {
    const meta = await api(`/api/public/shares/${encodeURIComponent(props.token)}/meta`);
    if (disposed) return;
    access.value = { permission: meta.permission || 'view', expiresAt: meta.expiresAt || null, canEdit: !!meta.canEdit, editUnavailableReason: meta.editUnavailableReason };
    large.value = meta.editorMode !== 'full';
    if (large.value) {
      if (meta.readState === 'ready') doc.value = { title: meta.title };
      await readPage();
    } else {
      const result = await api(`/api/public/shares/${encodeURIComponent(props.token)}`);
      if (disposed) return;
      doc.value = { ...result, html: deferRenderedImages(DOMPurify.sanitize(result.html || '')) };
      access.value = { ...access.value, permission: result.permission || access.value.permission, expiresAt: result.expiresAt || null, canEdit: !!result.canEdit, editUnavailableReason: result.editUnavailableReason || access.value.editUnavailableReason };
    }
    if (doc.value && !error.value) document.title = `${doc.value.title} · DooKnow 分享`;
  } catch (cause) {
    if (!disposed) readError(cause);
  } finally {
    opening.value = false;
  }
}
watch(editing, value => { if (value && article.value) clearDiagrams(article.value); });
watch([doc,article],async()=>{await nextTick();if(article.value)syncDiagrams(article.value,{shareToken:props.token,readOnly:true});},{flush:'post'});
const robotsMeta = document.createElement('meta');
onMounted(() => {
  robotsMeta.name = 'robots';
  robotsMeta.content = 'noindex, nofollow';
  document.head.append(robotsMeta);
  serverReader?.remove();
  if (!initial || initial.kind === 'preparing') void loadShare();
});
onUnmounted(() => {
  disposed = true;
  if(article.value)clearDiagrams(article.value);
  robotsMeta.remove();
});
</script>
<template>
  <div class="share-page">
    <header class="reader-header">
      <div class="brand"><Icon name="book" :size="30" /><strong>DooKnow</strong></div>
      <span>分享笔记</span><span class="read-only"><Icon :name="access.canEdit ? 'file' : 'eye'" :size="17" />{{ access.canEdit ? '可编辑' : '只读' }}</span>
      <AButton v-if="access.canEdit && !editing && !error" type="primary" @click="editing = true">编辑笔记</AButton>
    </header>
    <PublicShareEditor v-if="editing" :token="token" :access="access" @close="closeEditor" @saved="editSaved = true" />
    <div v-else-if="error" class="share-error" role="alert">
      <div class="reader-state-icon"><Icon :name="missing ? 'lock' : 'refresh'" :size="25" /></div>
      <h1>{{ error }}</h1>
      <p>{{ missing ? '请向笔记主人获取有效链接。' : '连接可能暂时中断，请稍后重新加载。' }}</p>
      <AButton v-if="!missing" type="primary" :loading="opening || loading" @click="loadShare"
        >重新加载</AButton
      >
    </div>
    <div v-else-if="doc" class="reader-layout" :class="{ 'has-toc': headings.length }">
      <article ref="article">
        <h1 class="reader-title">{{ doc.title }}</h1>
        <p v-if="access.expiresAt" class="reader-expiry">有效期至 {{ new Date(access.expiresAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}</p>
        <p v-if="access.editUnavailableReason" class="reader-edit-limitation" role="note">{{ access.editUnavailableReason }}</p>
        <p v-if="doc.updatedAt" class="reader-meta">
          更新于
          {{ new Date(doc.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}
        </p>
        <ShareReadingTools :html="doc.html" :fragment="large" />
        <details v-if="headings.length" class="reader-mobile-toc">
          <summary>
            本文目录 <span>{{ headings.length }} 个章节</span>
          </summary>
          <nav aria-label="本文目录">
            <a v-for="heading in headings" :key="heading.id" :href="`#${heading.id}`">{{
              heading.text
            }}</a>
          </nav>
        </details>
        <div class="markdown" v-html="doc.html"></div>
        <div v-if="loading && !doc.html" class="reader-loading" role="status">
          <ASpin size="small" />
          <p>正在读取笔记…</p>
        </div>
        <AAlert
          v-if="fragmentError"
          type="warning"
          show-icon
          :message="fragmentError"
          class="reader-fragment-error"
        />
        <div v-if="large && doc.html" class="reader-fragment-actions">
          <p class="reader-fragment">正在阅读当前片段</p>
          <AButton
            v-if="nextCursor"
            :loading="loading"
            :disabled="loading"
            @click="readPage(nextCursor)"
          >
            下一片段
          </AButton>
        </div>
      </article>
      <nav v-if="headings.length" class="reader-toc" aria-label="本文目录">
        <b>本文目录</b><a v-for="h in headings" :key="h.id" :href="`#${h.id}`">{{ h.text }}</a>
      </nav>
    </div>
    <div v-else class="reader-loading" role="status">
      <ASpin />
      <p>正在读取分享笔记…</p>
    </div>
    <footer>由 DooKnow 分享　｜　内容随原笔记保存同步更新</footer>
  </div>
</template>
