<script setup lang="ts">
import SelectionNotes from './SelectionNotes.vue';
import Icon from './Icon.vue';
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

const props = defineProps<{ bytes: ArrayBuffer; reference?:boolean; id:string; title:string; sourceVersion?: string; initialPage?:number; toolsOpen?: boolean }>();
const emit = defineEmits<{ 'page-change':[page:number]; ready: []; error: [message: string] }>();
GlobalWorkerOptions.workerSrc = workerUrl;
const selectionNotes = ref<InstanceType<typeof SelectionNotes>>();
defineExpose({
  hasUnsavedChanges: () => !!selectionNotes.value?.hasUnsavedChanges?.(),
  requestLeave: () => selectionNotes.value?.requestLeave?.() ?? true,
});
const viewer = ref<HTMLElement>();
const textMode=ref(!!props.reference),textPage=ref<HTMLElement>(),plain=ref('');
const paper = ref<HTMLElement>();
const pdf = shallowRef<PDFDocumentProxy>();
const page = ref(1);
watch(page, value=>emit('page-change',value));
watch([pdf,()=>props.initialPage],([doc,number])=>{if(doc&&number)page.value=Math.min(doc.numPages,Math.max(1,number))});
const zoom = ref(1);
const width = ref(0);
let observer: ResizeObserver | undefined;
let task: PDFDocumentLoadingTask | undefined;
let rendering: RenderTask | undefined;
let generation = 0;
let closed = false;

function fail(error: unknown) {
  if (!closed) emit('error', error instanceof Error ? error.message : 'PDF 加载失败');
}
async function render() {
  const current = ++generation;
  rendering?.cancel();
  const document = pdf.value;
  if (!document || !paper.value || (!width.value&&!textMode.value)) return;
  try {
    const pdfPage = await document.getPage(page.value);
    if (current !== generation) return;
    if(textMode.value){
      plain.value='';
      const items=await pdfPage.getTextContent();
      if(current===generation)plain.value=items.items.map(i=>'str' in i?i.str+(i.hasEOL?'\n':' '):'').join('').trim()||'本页没有文字层，可使用图片识别。';
      return;
    }
    const original = pdfPage.getViewport({ scale: 1 });
    const scale = (Math.max(100, width.value - 24) / original.width) * zoom.value;
    const viewport = pdfPage.getViewport({ scale });
    const density = Math.min(
      window.devicePixelRatio || 1,
      2,
      4096 / Math.max(viewport.width, viewport.height),
    );
    const canvas = window.document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width * density));
    canvas.height = Math.max(1, Math.ceil(viewport.height * density));
    canvas.style.width = viewport.width + 'px';
    canvas.style.height = viewport.height + 'px';
    canvas.setAttribute('aria-label', `PDF 第 ${page.value} 页`);
    rendering = pdfPage.render({ canvas, viewport, transform: [density, 0, 0, density, 0, 0] });
    await rendering.promise;
    if (current !== generation || closed) return;
    paper.value.replaceChildren(canvas);
    emit('ready');
  } catch (error) {
    if (current === generation) fail(error);
  }
}
watch([pdf, page, zoom, width,textMode], render);
onMounted(async () => {
  observer = new ResizeObserver(([entry]) => {
    width.value = Math.round(entry.contentRect.width);
  });
  observer.observe(viewer.value!);
  try {
    const assets = new URL('/assets/pdfjs/', window.location.href).href;
    task = getDocument({
      data: props.bytes,
      cMapUrl: assets + 'cmaps/',
      cMapPacked: true,
      standardFontDataUrl: assets + 'standard_fonts/',
      wasmUrl: assets + 'wasm/',
      iccUrl: assets + 'iccs/',
    });
    const loaded = await task.promise;
    if (!closed) pdf.value = loaded;
  } catch (error) {
    fail(error);
  }
});
onBeforeUnmount(() => {
  closed = true;
  generation++;
  observer?.disconnect();
  rendering?.cancel();
  void task?.destroy().catch(() => {});
});
</script>

<template>
  <div class="pdf-panel" :class="{ 'tools-open': toolsOpen }">
    <nav aria-label="PDF 阅读工具">
      <div class="pdf-paging">
        <button type="button" aria-label="上一页" title="上一页" :disabled="page <= 1" @click="page--">
          <Icon name="back" :size="16" /><span>上一页</span>
        </button>
        <span role="status">{{ page }} / {{ pdf?.numPages ?? '…' }}</span>
        <button type="button" aria-label="下一页" title="下一页" :disabled="!pdf || page >= pdf.numPages" @click="page++">
          <span>下一页</span><Icon name="forward" :size="16" />
        </button>
        <button type="button" class="pdf-mode" @click="textMode = !textMode">
          {{ textMode ? '查看原件' : reference?'查看文字':'文字与批注' }}
        </button>
      </div>
      <div class="pdf-tools">
        <slot />
        <label v-if="!textMode">缩放
          <select v-model="zoom">
            <option :value="0.75">75%</option>
            <option :value="1">适应宽度</option>
            <option :value="1.25">125%</option>
            <option :value="1.5">150%</option>
            <option :value="2">200%</option>
          </select>
        </label>
      </div>
    </nav>
    <SelectionNotes v-if="!reference" ref="selectionNotes" :source="id" :source-version="sourceVersion" :title="title" :page="page" :pages="pdf?.numPages" :target="textPage" @resume="p=>page=p" />
    <article v-if="textMode" ref="textPage">{{ plain }}</article>
    <div v-show="!textMode" ref="viewer" class="pdf-scroll"><div ref="paper" class="pdf-paper"></div></div>
  </div>
</template>

<style scoped>
.pdf-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
nav, .pdf-paging, .pdf-tools, nav label {
  display: flex;
  align-items: center;
  gap: 6px;
}
nav {
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}
.pdf-paging > span {
  padding-inline: 4px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
nav :slotted(a),
nav button,
nav select {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: var(--ui-control, 36px);
  min-width: var(--ui-control, 36px);
  font: inherit;
  cursor: pointer;
  padding: 4px 8px;
  background: var(--panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--ui-radius, 8px);
}
nav :slotted(a) { display: none; text-decoration: none; }
.pdf-mode,
nav button:not(:disabled):hover {
  background: var(--blue-soft);
  color: var(--blue);
}
.pdf-mode { white-space: nowrap; }
nav button:disabled {
  opacity: 0.5;
  cursor: default;
}
article {
  flex: 1;
  white-space: pre-wrap;
  overflow: auto;
  overflow-wrap: anywhere;
  line-height: 1.9;
  padding: 16px;
}
.pdf-panel :deep(.selection-notes) {
  max-height: 32%;
  overflow-y: auto;
}
@media (max-width: 720px) {
  nav { padding: 4px 6px; gap: 4px; }
  .pdf-paging, .pdf-tools { width: 100%; gap: 4px; }
  .pdf-tools { justify-content: space-between; flex-wrap: wrap; }
  nav :slotted(a) { display: inline-flex; }
  nav button:not(.pdf-mode) { padding-inline: 0; }
  .pdf-mode { margin-left: auto; }
  .pdf-paging button span,
  .pdf-panel:not(.tools-open) .pdf-tools,
  .pdf-panel:not(.tools-open) :deep(.progress-action) { display: none; }
  .pdf-panel:not(.tools-open) :deep(.selection-notes) { padding-block: 0; }
}
.pdf-scroll {
  flex: 1;
  overflow: auto;
  scrollbar-gutter: stable;
}
.pdf-paper {
  width: max-content;
  margin: 12px auto;
}
.pdf-paper :deep(canvas) {
  display: block;
}
</style>
