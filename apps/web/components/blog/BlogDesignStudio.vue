<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { BlogWorkbench } from '../../blog-workbench';
import { useBlogSavebar } from '../../blog-savebar';
import BlogDesignAppearance from './BlogDesignAppearance.vue';
import BlogDesignLinks from './BlogDesignLinks.vue';
import BlogDesignModules from './BlogDesignModules.vue';
import BlogDesignCollections from './BlogDesignCollections.vue';
import BlogDesignProjects from './BlogDesignProjects.vue';
import BlogPreviewViewport from './BlogPreviewViewport.vue';
import '../../blog-studio-admin.css';
const props = defineProps<{ model: BlogWorkbench }>();
const state = props.model.state;
const { form: studioForm, savebar: studioSavebar, focusin: protectStudioFocus } = useBlogSavebar();
const tab = ref('appearance'),
  size = ref('desktop'),
  live = ref(true);
const dirty = computed(() => props.model.designDirty());
const panes = ref<HTMLElement>();
const editor = ref<HTMLElement>();
const editorOffsets = new Map<string, number>();
function storePosition() {
  if (editor.value) editorOffsets.set(tab.value, editor.value.scrollTop);
}
function restorePosition() {
  void nextTick(() => {
    if (editor.value) editor.value.scrollTop = editorOffsets.get(tab.value) || 0;
  });
}
function chooseTab(id: string) {
  if (tab.value === id) return;
  storePosition();
  tab.value = id;
  restorePosition();
}
const pane = ref<'edit' | 'preview'>('edit');
function switchPane(next: 'edit' | 'preview') {
  if (pane.value === 'edit' && next !== pane.value) storePosition();
  if (pane.value === 'preview' && next === 'edit') restorePosition();
  pane.value = next;
  const el = panes.value;
  if (el) el.scrollLeft = next === 'preview' ? el.clientWidth : 0;
}
function trackPane() {
  const el = panes.value;
  if (el && el.scrollWidth > el.clientWidth + 1) {
    const next = el.scrollLeft > el.clientWidth / 2 ? 'preview' : 'edit';
    if (pane.value === next) return;
    if (next === 'preview') storePosition();
    else restorePosition();
    pane.value = next;
  }
}
watch(
  panes,
  (el, _, cleanup) => {
    if (!el) return;
    const observer = new ResizeObserver(() => switchPane(pane.value));
    observer.observe(el);
    cleanup(() => observer.disconnect());
  },
  { flush: 'post' },
);
const previewDialog = ref<HTMLDialogElement>();
const expanded = ref(false);
let previewTrigger: HTMLElement | undefined;
let previousOverflow: string | undefined;
function openPreview(event: MouseEvent) {
  if (!previewDialog.value || previewDialog.value.open) return;
  previewTrigger = event.currentTarget as HTMLElement;
  previousOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  expanded.value = true;
  previewDialog.value.showModal();
}
function previewClosed() {
  if (previewDialog.value?.open) return;
  expanded.value = false;
  if (previousOverflow !== undefined) document.body.style.overflow = previousOverflow;
  previousOverflow = undefined;
  if (previewTrigger?.isConnected) previewTrigger.focus({ preventScroll: true });
  previewTrigger = undefined;
}
function closePreview() {
  previewDialog.value?.close();
}
function onPreviewBackdrop(event: MouseEvent) {
  const dialog = previewDialog.value;
  if (!dialog || event.target !== dialog) return;
  const bounds = dialog.getBoundingClientRect();
  if (
    event.clientX < bounds.left ||
    event.clientX > bounds.right ||
    event.clientY < bounds.top ||
    event.clientY > bounds.bottom
  )
    closePreview();
}

const tabs = [
  ['appearance', '主题与个人资料', '主题'],
  ['modules', '首页模块', '模块'],
  ['collections', '专题合集', '专题'],
  ['links', '导航与链接', '导航'],
  ['projects', '项目作品', '作品'],
];
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => state.design,
  () => {
    clearTimeout(timer);
    if (live.value && state.design) timer = setTimeout(() => void props.model.previewDesign(), 450);
  },
  { deep: true },
);
watch(live, (value) => {
  if (value) void props.model.previewDesign();
});
onMounted(() => {
  if (!state.design) void props.model.loadDesign();
  else void props.model.previewDesign();
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  closePreview();
  previewClosed();
});
async function upload(file: File) {
  const result = await props.model.uploadDesignMedia(file);
  return result.url;
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (dirty.value) {
    event.preventDefault();
    event.returnValue = '';
  }
}
onMounted(() => window.addEventListener('beforeunload', beforeUnload));
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));
</script>
<template>
  <div class="blog-studio">
    <div class="blog-section-title">
      <div>
        <span class="blog-eyebrow">主页设计</span>
        <h2 id="blog-design-title">装修主页</h2>
        <p>选择主题、编排内容，预览你的下一版主页。</p>
      </div>
      <div class="blog-studio-heading-actions">
        <slot />
        <span
          class="blog-badge"
          :class="{ changes: dirty || state.designState?.hasUnpublishedChanges }"
          >{{
            dirty
              ? '有未保存修改'
              : state.designState?.hasUnpublishedChanges
                ? '草稿尚未发布'
                : '与线上一致'
          }}</span
        ><button
          v-if="state.design"
          type="button"
          class="blog-button blog-expand-preview"
          @click="openPreview"
        >
          放大预览
        </button>
      </div>
    </div>
    <div v-if="state.designError && !state.design" class="blog-alert error" role="alert">
      {{ state.designError
      }}<button
        type="button"
        class="blog-text-button"
        :disabled="state.designBusy || state.designLoading"
        @click="model.loadDesign()"
      >
        重新核对版本
      </button>
    </div>
    <p v-if="state.designNotice" class="blog-alert success" role="status">
      {{ state.designNotice }}
    </p>
    <p v-if="state.designLoading" role="status" class="blog-read-status">
      正在读取装修配置，当前修改会保留…
    </p>
    <div v-if="state.design" class="blog-studio-switch" role="group" aria-label="装修工作区">
      <button
        type="button"
        :aria-pressed="pane === 'edit'"
        aria-controls="blog-design-fields"
        @click="switchPane('edit')"
      >
        编辑
      </button>
      <button
        type="button"
        :aria-pressed="pane === 'preview'"
        aria-controls="blog-design-view"
        @click="switchPane('preview')"
      >
        预览
      </button>
    </div>
    <div v-if="state.design" class="blog-studio-layout" ref="panes" @scroll.passive="trackPane">
      <div ref="editor" class="blog-studio-editor" id="blog-design-fields">
        <nav class="blog-studio-tabs" aria-label="装修设置">
          <button
            v-for="[id, label, shortLabel] in tabs"
            :key="id"
            type="button"
            class="blog-text-button"
            :class="{ active: tab === id }"
            :aria-pressed="tab === id"
            :aria-label="label"
            :title="label"
            @click="chooseTab(id)"
          >
            <span class="blog-tab-full">{{ label }}</span>
            <span class="blog-tab-short">{{ shortLabel }}</span>
          </button>
        </nav>
        <form
          ref="studioForm"
          class="blog-form"
          @focusin="protectStudioFocus"
          @submit.prevent="model.saveDesign()"
        >
          <BlogDesignAppearance
            v-if="tab === 'appearance'"
            :design="state.design"
            :upload="upload"
          />
          <BlogDesignModules v-else-if="tab === 'modules'" :modules="state.design.modules" />
          <BlogDesignCollections
            v-else-if="tab === 'collections'"
            :collections="state.design.collections"
            :posts="state.dashboard?.posts || []"
          />
          <template v-else-if="tab === 'links'"
            ><BlogDesignLinks title="站点导航" :links="state.design.navigation" /><BlogDesignLinks
              title="社交链接"
              :links="state.design.socialLinks" /><BlogDesignLinks
              title="友情链接"
              :links="state.design.friendLinks"
          /></template>
          <BlogDesignProjects v-else-if="tab === 'projects'" :projects="state.design.projects" />
          <div ref="studioSavebar" class="blog-studio-savebar">
            <div v-if="state.designError" class="blog-alert error blog-save-feedback" role="alert">
              {{ state.designError }}
              <button
                type="button"
                class="blog-text-button"
                :disabled="state.designBusy || state.designLoading"
                @click="model.loadDesign()"
              >
                重新核对版本
              </button>
            </div>
            <div class="blog-studio-save-status" role="status">
              <strong>{{
                state.designBusy ? '正在处理更改…' : dirty ? '有未保存修改' : '装修草稿已保存'
              }}</strong>
              <span>{{
                dirty
                  ? '先保存草稿，再发布到主页。'
                  : state.designState?.hasUnpublishedChanges
                    ? '草稿已保存，发布后访客才能看到。'
                    : '当前装修已与线上主页同步。'
              }}</span>
            </div>
            <div>
              <button
                type="submit"
                class="blog-button"
                :disabled="state.designBusy || state.designLoading || !dirty"
              >
                {{ state.designBusy ? '处理中…' : '保存装修草稿' }}</button
              ><button
                type="button"
                class="blog-button primary"
                :disabled="
                  state.designBusy ||
                  state.designLoading ||
                  dirty ||
                  !state.designState?.hasUnpublishedChanges
                "
                @click="model.publishDesign()"
              >
                发布主页
              </button>
            </div>
          </div>
        </form>
        <details class="blog-studio-card blog-history">
          <summary>
            发布历史 <span class="blog-badge">{{ state.designState?.history.length || 0 }}</span>
          </summary>
          <p v-if="!state.designState?.history.length" class="blog-muted">
            首次发布后，历史版本会保存在这里。
          </p>
          <p v-else class="blog-muted">恢复只会更新草稿；核对并发布后才会影响线上主页。</p>
          <div
            v-for="revision in state.designState?.history"
            :key="revision.revision"
            class="blog-history-row"
          >
            <span
              >版本 {{ revision.revision
              }}<small>{{ new Date(revision.publishedAt).toLocaleString('zh-CN') }}</small></span
            ><button
              type="button"
              class="blog-text-button"
              :disabled="state.designBusy || dirty"
              @click="model.restoreDesign(revision.revision)"
            >
              恢复到草稿
            </button>
          </div>
        </details>
      </div>
      <aside class="blog-studio-preview" id="blog-design-view" aria-label="主页实时预览">
        <div class="blog-studio-preview-heading">
          <div><strong>访客视角</strong><small>未保存的修改也能预览</small></div>
          <div class="blog-preview-devices">
            <button
              type="button"
              class="blog-text-button"
              :aria-pressed="size === 'desktop'"
              @click="size = 'desktop'"
            >
              桌面</button
            ><button
              type="button"
              class="blog-text-button"
              :aria-pressed="size === 'mobile'"
              @click="size = 'mobile'"
            >
              手机
            </button>
          </div>
        </div>
        <div class="blog-preview-options">
          <label class="blog-checkbox"><input v-model="live" type="checkbox" />实时预览</label
          ><button
            type="button"
            class="blog-text-button"
            :disabled="state.designPreviewBusy"
            @click="model.previewDesign()"
          >
            刷新预览
          </button>
          <span v-if="state.designPreviewBusy" role="status">正在生成…</span>
        </div>
        <p v-if="state.designPreviewError" class="blog-alert error" role="alert">
          {{ state.designPreviewError
          }}<button type="button" class="blog-text-button" @click="model.previewDesign()">
            重试预览
          </button>
        </p>
        <BlogPreviewViewport
          :html="state.designPreviewHtml"
          :device="size"
          title="博客主页草稿预览"
        >
          <div class="blog-empty">
            <p>正在准备你的主页。</p>
            <button
              type="button"
              class="blog-button"
              :disabled="state.designPreviewBusy"
              @click="model.previewDesign()"
            >
              生成预览
            </button>
          </div>
        </BlogPreviewViewport>
        <p class="blog-muted">预览仅自己可见。发布主页后访客才能看到更改。</p>
      </aside>
    </div>
    <div v-else-if="!state.designLoading" class="blog-empty">
      <h3>准备你的主页装修</h3>
      <button type="button" class="blog-button" @click="model.loadDesign()">读取装修配置</button>
    </div>
    <dialog
      ref="previewDialog"
      class="blog-preview-dialog"
      aria-label="主页预览"
      @cancel.prevent="closePreview"
      @close="previewClosed"
      @click="onPreviewBackdrop"
    >
      <div class="blog-preview-dialog-heading">
        <div>
          <h3>主页预览</h3>
          <p>查看当前草稿的访客视角</p>
        </div>
        <button type="button" class="blog-button" autofocus @click="closePreview">关闭预览</button>
      </div>
      <template v-if="expanded">
        <div class="blog-preview-dialog-toolbar">
          <div class="blog-preview-devices" aria-label="预览设备">
            <button
              type="button"
              class="blog-text-button"
              :aria-pressed="size === 'desktop'"
              @click="size = 'desktop'"
            >
              桌面
            </button>
            <button
              type="button"
              class="blog-text-button"
              :aria-pressed="size === 'mobile'"
              @click="size = 'mobile'"
            >
              手机
            </button>
          </div>
          <span>{{ size === 'mobile' ? '375' : '1100' }} px 视口 · 按窗口缩放</span>
          <button
            type="button"
            class="blog-text-button"
            :disabled="state.designPreviewBusy"
            @click="model.previewDesign()"
          >
            刷新预览
          </button>
          <span v-if="state.designPreviewBusy" role="status">正在生成…</span>
        </div>
        <p v-if="state.designPreviewError" class="blog-alert error" role="alert">
          {{ state.designPreviewError }}
        </p>
        <BlogPreviewViewport
          :html="state.designPreviewHtml"
          :device="size"
          title="博客主页放大预览"
          capture-escape
          @escape="closePreview"
        >
          <div class="blog-empty">
            <p>正在准备你的主页。</p>
            <button
              type="button"
              class="blog-button"
              :disabled="state.designPreviewBusy"
              @click="model.previewDesign()"
            >
              生成预览
            </button>
          </div>
        </BlogPreviewViewport>
        <p class="blog-preview-dialog-note">预览仅自己可见。按 Escape 可关闭并返回编辑。</p>
      </template>
    </dialog>
  </div>
</template>
