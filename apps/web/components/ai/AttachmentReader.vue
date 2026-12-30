<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { api } from '../../api';
import type { AiMaterial } from '../../../../shared/ai-materials';
import {
  accepted,
  box,
  localText,
  pictureMaterial,
  type LocalAttachment,
  type Box,
} from './attachment-reader';
import Icon from '../Icon.vue';
import AiProse from './AiProse.vue';
import PdfNavigator from './PdfNavigator.vue';
import TableGrid from './TableGrid.vue';
import { tableExcerpt } from './table-range';

const props = defineProps<{
  files: LocalAttachment[];
  canAdd: boolean;
  problem: string;
  docked: boolean;
  canDock: boolean;
  locked: boolean;
  folders: { label: string; value: string }[];
}>();
const emit = defineEmits<{
  close: [];
  saved: [];
  dock: [];
  files: [files: File[]];
  remove: [id: string];
  add: [material: AiMaterial];
  teach: [material: AiMaterial];
}>();
const saving = ref(false),
  saveAs = ref<'original' | 'text'>(),
  saveName = ref(''),
  folder = ref(''),
  failure = ref('');
const written = ref(new Map<string, string>());
let attempt: { body: string; requestId: string } | undefined;
function startSave(type: 'original' | 'text') {
  saveAs.value = type;
  saveName.value =
    type === 'original'
      ? file.value.file.name
      : file.value.file.name.replace(/\.[^.]+$/, '') + '-摘录.md';
  failure.value = '';
}
async function save() {
  if (!saveAs.value || saving.value || props.locked) return;
  const source = file.value.file;
  const name = saveName.value.trim();
  failure.value = '';
  if (!name || /[\\/\r\n]/.test(name) || name === '.' || name === '..') {
    failure.value = '请输入有效的文件名';
    return;
  }
  const target = [folder.value, name].filter(Boolean).join('/');
  const original = saveAs.value === 'original';
  if (
    original &&
    name.split('.').pop()?.toLowerCase() !== source.name.split('.').pop()?.toLowerCase()
  ) {
    failure.value = '请保留原文件扩展名';
    return;
  }
  if (!original && !/\.md$/i.test(name)) {
    failure.value = '文字摘录请使用 .md 扩展名';
    return;
  }
  saving.value = true;
  try {
    if (!original || /\.md$/i.test(name)) {
      const content = original
        ? new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer())
        : text.value;
      const input = { folderPath: folder.value, fileName: name, content };
      const body = JSON.stringify(input);
      if (attempt?.body !== body) attempt = { body, requestId: crypto.randomUUID() };
      await api('/api/notes', 'POST', { ...input, requestId: attempt.requestId });
    } else {
      const body = new FormData();
      body.append('file', source);
      await api(
        '/api/library-files?' + new URLSearchParams({ folder: folder.value, path: name }),
        'POST',
        body,
        { timeoutMs: 180000 },
      );
    }
    if (original) written.value.set(file.value.id, target);
    message.value = '已保存到 ' + target;
    saveAs.value = undefined;
    attempt = undefined;
    emit('saved');
  } catch (e) {
    failure.value =
      (e instanceof Error ? e.message : '保存失败') + '。网络中断时请先核对目标目录。';
  } finally {
    saving.value = false;
  }
}
const findOpen = ref(false),
  term = ref(''),
  regionPane = ref<HTMLElement>(),
  visual = ref<HTMLElement>();
const matches = computed(() => {
  const q = term.value.trim().toLowerCase();
  if (!q || !findOpen.value) return [];
  const found: { page: number; from: number; length: number; heading: string; excerpt: string }[] =
    [];
  for (const [i, p] of (file.value?.pages ?? []).entries()) {
    const s = p.text.toLowerCase();
    for (let at = s.indexOf(q); at >= 0; at = s.indexOf(q, at + q.length)) {
      found.push({
        page: i + 1,
        from: at,
        length: q.length,
        heading: p.heading,
        excerpt: p.text.slice(Math.max(0, at - 16), at + q.length + 22),
      });
      if (found.length >= 100) return found;
    }
  }
  return found;
});
async function showMatch(hit: (typeof matches.value)[number]) {
  const selectedFile = file.value;
  if (selectedFile.kind === 'text' || markdown.value) plain.value = true;
  if (
    text.value !== selectedFile.pages?.[selectedFile.page - 1]?.text &&
    !confirm('查找使用原文，定位会重置当前页的手动修改。继续？')
  )
    return;
  await display(hit.page);
  await nextTick();
  if (selectedFile !== file.value || !area.value) return;
  area.value.focus();
  area.value.setSelectionRange(hit.from, hit.from + hit.length);
  const line = text.value.slice(0, hit.from).split('\n').length;
  area.value.scrollTop = Math.max(
    0,
    (line - 3) * (parseFloat(getComputedStyle(area.value).lineHeight) || 24),
  );
}
const dialog = ref<HTMLDialogElement>(),
  canvas = ref<HTMLCanvasElement>(),
  area = ref<HTMLTextAreaElement>();
const current = defineModel<string>('current', { required: true });
const rendered = ref<HTMLElement>(),
  plain = ref(false);
const markdown = computed(() => /\.(md|markdown)$/i.test(file.value?.file.name || ''));
const file = computed(() => props.files.find((f) => f.id === current.value) ?? props.files[0]);
const active = ref(false),
  error = ref(''),
  text = ref(''),
  message = ref(''),
  count = ref(1),
  draw = ref(false);
const dimensions = ref({ width: 1, height: 1 });
const selected = ref<Box>(),
  anchor = ref<{ x: number; y: number }>();
const selectionStyle = computed(() => {
  const d = dimensions.value,
    s = selected.value;
  return s
    ? {
        left: (s.x / d.width) * 100 + '%',
        top: (s.y / d.height) * 100 + '%',
        width: (s.w / d.width) * 100 + '%',
        height: (s.h / d.height) * 100 + '%',
      }
    : {};
});
const where = computed(() => {
  const f = file.value;
  if (!f) return '';
  if (f.kind === 'pdf') return '第 ' + f.page + ' 页';
  if (f.kind === 'picture') return '图片' + (f.rotation ? ' · 旋转 ' + f.rotation + '°' : '');
  return f.pages?.[f.page - 1]?.heading || '正文';
});
const raster = computed(() => ['picture', 'pdf'].includes(file.value?.kind));
const needsUpload = computed(() => file.value?.kind === 'office' && !file.value.pages);
const documentHandle = shallowRef<PDFDocumentProxy>();
const navigation = ref(false),
  range = ref(''),
  rangeError = ref('');
const grid = computed(() => file.value?.pages && /\.(xlsx|csv)$/i.test(file.value.file.name));
const rangePreview = ref<ReturnType<typeof tableExcerpt>>();
const tableGrid = ref<InstanceType<typeof TableGrid>>();
const tableData = computed(() => {
  const f = file.value;
  if (!f?.pages || !grid.value) return;
  const csv = /\.csv$/i.test(f.file.name);
  return {
    title: csv ? 'CSV' : where.value,
    source: csv ? f.pages.map((p) => p.text).join('') : (f.pages[f.page - 1]?.cells ?? []),
  };
});
function selectCells() {
  rangePreview.value = undefined;
  rangeError.value = '';
  if (!tableData.value) return;
  try {
    rangePreview.value = tableExcerpt(range.value, tableData.value.source);
    tableGrid.value?.jump();
  } catch (e) {
    rangeError.value = e instanceof Error ? e.message : '无法选择区域';
  }
}
function useRange() {
  const excerpt = rangePreview.value;
  if (!excerpt || !props.canAdd) return;
  const name = file.value.file.name;
  const sheet = /\.csv$/i.test(name) ? 'CSV' : where.value;
  emit('add', {
    title: name.slice(0, 180),
    location: sheet.slice(0, 170) + ' · ' + excerpt.range,
    text: excerpt.text,
  });
}
watch(range, () => {
  rangePreview.value = undefined;
  rangeError.value = '';
});
let loading: PDFDocumentLoadingTask | undefined, painting: RenderTask | undefined;
let controller: AbortController | undefined,
  revision = 0;
function dispose() {
  navigation.value = false;
  findOpen.value = false;
  term.value = '';
  revision++;
  controller?.abort();
  painting?.cancel();
  painting = undefined;
  void loading?.destroy().catch(() => {});
  loading = undefined;
  documentHandle.value = undefined;
}
function resetBox() {
  selected.value = undefined;
  anchor.value = undefined;
  draw.value = false;
}
async function load(upload = false) {
  dispose();
  resetBox();
  plain.value = false;
  text.value = message.value = error.value = '';
  count.value = 1;
  const item = file.value;
  active.value = false;
  if (!item || (needsUpload.value && !upload)) return;
  active.value = true;
  const ticket = revision;
  controller = new AbortController();
  try {
    if (item.kind === 'pdf') {
      const pdf = await import('pdfjs-dist');
      const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
      const data = await item.file.arrayBuffer();
      if (ticket !== revision) return;
      pdf.GlobalWorkerOptions.workerSrc = worker;
      const assets = new URL('/assets/pdfjs/', window.location.href).href;
      loading = pdf.getDocument({
        data,
        cMapUrl: assets + 'cmaps/',
        cMapPacked: true,
        standardFontDataUrl: assets + 'standard_fonts/',
        wasmUrl: assets + 'wasm/',
        iccUrl: assets + 'iccs/',
      });
      const doc = await loading.promise;
      if (ticket !== revision) return;
      documentHandle.value = doc;
      count.value = doc.numPages;
    } else if (!raster.value) {
      const pages = item.pages ?? (await localText(item, controller.signal));
      if (ticket !== revision) return;
      item.pages = pages;
      count.value = pages.length;
    }
    await display(Math.max(1, Math.min(item.page, count.value)));
    await nextTick();
    if (ticket === revision) {
      if (regionPane.value) regionPane.value.scrollTop = item.scroll || 0;
      if (visual.value) visual.value.scrollTop = item.scroll || 0;
      if (area.value) area.value.scrollTop = item.textScroll || 0;
    }
  } catch (e) {
    if (ticket === revision) error.value = e instanceof Error ? e.message : '文件读取失败';
  } finally {
    if (ticket === revision) active.value = false;
  }
}
async function display(page: number) {
  const f = file.value;
  if (!f || page < 1 || page > count.value || !Number.isInteger(page)) return;
  const ticket = revision;
  active.value = true;
  resetBox();
  text.value = message.value = error.value = '';
  if (f.page !== page) {
    f.scroll = f.textScroll = 0;
  }
  f.page = page;
  range.value = rangeError.value = '';
  rangePreview.value = undefined;
  try {
    if (!raster.value) {
      text.value = f.pages?.[page - 1]?.text || '';
      return;
    }
    await nextTick();
    const el = canvas.value;
    if (!el || ticket !== revision) return;
    const ctx = el.getContext('2d')!;
    if (f.kind === 'picture') {
      const bitmap = await createImageBitmap(f.file);
      try {
        if (ticket !== revision) return;
        const { width: w, height: h } = bitmap;
        if (w * h > 40000000) throw Error('图片过大，请缩小后再试。');
        const scale = Math.min(1, 3072 / Math.max(w, h)),
          swap = f.rotation % 180 !== 0;
        el.width = Math.max(1, Math.round((swap ? h : w) * scale));
        el.height = Math.max(1, Math.round((swap ? w : h) * scale));
        ctx.save();
        ctx.translate(el.width / 2, el.height / 2);
        ctx.rotate((f.rotation * Math.PI) / 180);
        ctx.drawImage(bitmap, (-w * scale) / 2, (-h * scale) / 2, w * scale, h * scale);
        ctx.restore();
      } finally {
        bitmap.close();
      }
    } else {
      const pageHandle = await documentHandle.value!.getPage(page);
      if (ticket !== revision) return;
      const original = pageHandle.getViewport({ scale: 1 });
      const viewport = pageHandle.getViewport({
        scale: Math.min(2, 2400 / Math.max(original.width, original.height)),
      });
      el.width = Math.ceil(viewport.width);
      el.height = Math.ceil(viewport.height);
      painting = pageHandle.render({ canvas: el, viewport });
      await painting.promise;
      const content = await pageHandle.getTextContent();
      if (ticket !== revision) return;
      text.value = content.items
        .map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : ''))
        .join('')
        .trim();
      pageHandle.cleanup();
    }
    dimensions.value = { width: el.width, height: el.height };
  } catch (e) {
    if (ticket === revision) error.value = e instanceof Error ? e.message : '显示失败';
  } finally {
    if (ticket === revision) active.value = false;
  }
}
function pick(e: Event) {
  const target = e.target as HTMLInputElement;
  emit('files', Array.from(target.files ?? []));
  target.value = '';
}
function point(e: PointerEvent) {
  const el = canvas.value!,
    rect = el.getBoundingClientRect();
  return {
    x: Math.max(
      0,
      Math.min(el.width, Math.round(((e.clientX - rect.left) * el.width) / rect.width)),
    ),
    y: Math.max(
      0,
      Math.min(el.height, Math.round(((e.clientY - rect.top) * el.height) / rect.height)),
    ),
  };
}
function start(e: PointerEvent) {
  if (!draw.value || active.value) return;
  canvas.value!.setPointerCapture(e.pointerId);
  anchor.value = point(e);
  selected.value = undefined;
}
function move(e: PointerEvent) {
  if (anchor.value) selected.value = box(anchor.value, point(e));
}
function region() {
  if (draw.value && !selected.value) throw Error('请在图上框选，或先取消框选。');
  return pictureMaterial(canvas.value!, selected.value, file.value, where.value);
}
const chosenCount = ref(0);
function selectionText() {
  if (area.value) return area.value.value.slice(area.value.selectionStart, area.value.selectionEnd);
  const range = window.getSelection();
  return rendered.value &&
    range?.rangeCount &&
    rendered.value.contains(range.getRangeAt(0).commonAncestorContainer)
    ? range.toString()
    : '';
}
function selectionChanged() {
  chosenCount.value = selectionText().trim().length;
}
watch([current, plain, () => file.value?.page, text], () => {
  chosenCount.value = 0;
});
async function use(action: 'ocr' | 'image' | 'text' | 'teach') {
  message.value = '';
  const ticket = revision;
  try {
    if (action === 'ocr') {
      const image = region();
      active.value = true;
      const result = await api<{ text: string }>(
        '/api/studio/ocr',
        'POST',
        { png: image.image },
        { timeoutMs: 35000, signal: controller?.signal },
      );
      if (ticket !== revision) return;
      text.value = result.text;
      message.value = result.text ? '已识别，请核对文字后再加入。' : '未识别到文字。';
      return;
    }
    if (action === 'image') {
      emit('add', region());
      return;
    }
    const from = area.value?.selectionStart ?? 0,
      to = area.value?.selectionEnd ?? 0;
    const excerpt = rendered.value ? selectionText() : '';
    const chosen = excerpt || (from < to ? text.value.slice(from, to) : text.value);
    if ((action === 'teach' || chosenCount.value) && !excerpt && from === to)
      throw Error('请先选中想讲解的文字。要使用全部文字，请点「加入文字」。');
    if (!chosen.trim()) throw Error('请选择要加入的文字。');
    const material = {
      title: file.value.file.name.slice(0, 180),
      location: (() => {
        if (file.value.kind === 'text' && !excerpt) {
          const start =
            Number(where.value.match(/\d+/)?.[0] || 1) +
            (from < to ? text.value.slice(0, from).split('\n').length - 1 : 0);
          const end = start + chosen.replace(/\n$/, '').split('\n').length - 1;
          return (
            '第 ' +
            start +
            (start === end ? '' : '–' + end) +
            ' 行' +
            (from < to ? ' · 选段' : '') +
            (text.value !== file.value.pages?.[file.value.page - 1].text ? ' · 已编辑' : '')
          );
        }
        return (where.value + (excerpt || from < to ? ' · 选段' : '')).slice(0, 220);
      })(),
      text: chosen.trim(),
    };
    if (action === 'teach') emit('teach', material);
    else emit('add', material);
  } catch (e) {
    if (ticket === revision) message.value = e instanceof Error ? e.message : '操作未完成';
  } finally {
    if (ticket === revision) active.value = false;
  }
}
watch(
  () => file.value?.id,
  () => {
    if (!file.value) emit('close');
    else void load();
  },
);
function placement() {
  dialog.value?.close();
  if (props.docked) dialog.value?.show();
  else dialog.value?.showModal();
}
watch(() => props.docked, placement, { flush: 'post' });
onMounted(() => {
  document.addEventListener('selectionchange', selectionChanged);
  placement();
  void load();
});
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', selectionChanged);
  dispose();
  dialog.value?.close();
});
</script>
<template>
  <dialog
    ref="dialog"
    class="ai-reader"
    :class="{ docked }"
    aria-label="浏览临时附件"
    @cancel.prevent="!saving && (saveAs ? (saveAs = undefined) : emit('close'))"
    @keydown.esc.stop
    @drop.prevent.stop="!saveAs && emit('files', Array.from($event.dataTransfer?.files ?? []))"
    @dragover.prevent
  >
    <header v-if="file" class="file-bar">
      <div class="file-heading">
        <span class="file-mark"
          ><Icon :name="file.kind === 'picture' ? 'image' : 'book'" :size="19"
        /></span>
        <b :title="file.file.name">{{ file.file.name }}</b>
        <small>{{ Math.ceil(file.file.size / 1024) }} KB</small>
      </div>
      <template v-if="!saveAs">
        <button
          v-if="file.pages && !grid"
          type="button"
          title="查找文字"
          aria-label="查找文字"
          :aria-pressed="findOpen"
          @click="findOpen = !findOpen"
        >
          <Icon name="search" :size="18" />
        </button>
        <button
          v-if="markdown"
          type="button"
          :title="plain ? '排版阅读' : '查看原文'"
          :aria-label="plain ? '排版阅读' : '查看原文'"
          @click="plain = !plain"
        >
          <Icon :name="plain ? 'book' : 'code'" :size="18" />
        </button>
        <button
          type="button"
          v-if="!locked"
          class="save-original"
          title="存入知识库"
          aria-label="存入知识库"
          @click="startSave('original')"
        >
          <Icon :name="written.has(file.id) ? 'check' : 'bookmark-plus'" :size="17" /><span
            >存入知识库</span
          >
        </button>
        <label class="attach-more" v-if="!locked" title="添加文件">
          <Icon name="plus" :size="19" /><input
            type="file"
            multiple
            :accept="accepted"
            aria-label="添加文件"
            @change="pick"
          />
        </label>
        <button
          type="button"
          v-if="canDock"
          :aria-label="docked ? '全屏预览' : '并排阅读'"
          :title="docked ? '全屏预览' : '并排阅读'"
          @click="emit('dock')"
        >
          <Icon :name="docked ? 'arrows-out' : 'split-view'" :size="18" />
        </button>
        <button
          type="button"
          aria-label="移除文件"
          title="移除文件"
          :disabled="locked"
          @click="emit('remove', file.id)"
        >
          <Icon name="trash" :size="17" />
        </button>
      </template>
      <button
        type="button"
        :disabled="saving"
        aria-label="关闭附件预览"
        title="关闭附件预览"
        @click="emit('close')"
      >
        <Icon name="close" :size="19" />
      </button>
    </header>
    <form v-if="saveAs && file" class="save-form" @submit.prevent="save">
      <b>保存「{{ file.file.name }}」</b>
      <div>
        <button
          type="button"
          :disabled="saving"
          :aria-pressed="saveAs === 'original'"
          @click="startSave('original')"
        >
          完整原件
        </button>
        <button
          v-if="text"
          type="button"
          :disabled="saving"
          :aria-pressed="saveAs === 'text'"
          @click="startSave('text')"
        >
          当前文字
        </button>
      </div>
      <small
        >{{
          saveAs === 'original'
            ? '保存全部原件，包含框选范围之外的内容。'
            : '仅保存当前页或当前段文字。'
        }}保存后将参与知识库管理和同步，同名文件不会被覆盖。</small
      >
      <label
        >保存位置<select v-model="folder" :disabled="saving">
          <option v-for="f in folders" :key="f.value" :value="f.value">{{ f.label }}</option>
        </select></label
      >
      <label
        >保存名称<input type="text" v-model="saveName" maxlength="200" :disabled="saving" required
      /></label>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <div class="reader-tools">
        <button type="button" :disabled="saving" @click="saveAs = undefined">取消</button>
        <button type="submit" class="main-action" :disabled="saving || locked">
          确认存入知识库
        </button>
      </div>
    </form>
    <div v-show="!saveAs" v-if="file" class="reader-preview">
      <nav v-if="files.length > 1" aria-label="临时附件列表">
        <button
          type="button"
          v-for="f in files"
          :key="f.id"
          :aria-pressed="file.id === f.id"
          @click="current = f.id"
        >
          <Icon :name="f.kind === 'picture' ? 'image' : 'file'" :size="15" />{{ f.file.name }} ·
          {{ Math.ceil(f.file.size / 1024) }} KB
        </button>
      </nav>
      <div v-if="count > 1 || raster || grid" class="reader-tools">
        <template v-if="count > 1 && !(tableData?.title === 'CSV' && navigation)">
          <button
            type="button"
            :disabled="active || file.page === 1"
            aria-label="上一页"
            @click="display(file.page - 1)"
          >
            ‹
          </button>
          <input
            type="number"
            aria-label="跳至页码或段落"
            :value="file.page"
            :min="1"
            :max="count"
            :disabled="active"
            @change="display(Number(($event.target as HTMLInputElement).value))"
          />
          / {{ count }}
          <button
            type="button"
            :disabled="active || file.page === count"
            aria-label="下一页"
            @click="display(file.page + 1)"
          >
            ›
          </button>
        </template>
        <button
          v-if="documentHandle || grid"
          type="button"
          :aria-pressed="navigation"
          @click="navigation = !navigation"
        >
          {{ documentHandle ? '查找与缩略图' : navigation ? '返回文字' : '选择单元格' }}
        </button>
        <select v-if="raster" v-model="file.zoom" aria-label="预览缩放">
          <option v-for="z in [0.5, 0.75, 1, 1.5, 2, 3]" :key="z" :value="z">
            {{ z === 1 ? '适应宽度' : z * 100 + '%' }}
          </option>
        </select>
        <button
          type="button"
          v-if="file.kind === 'picture'"
          :disabled="active"
          @click="
            file.rotation = (file.rotation + 90) % 360;
            display(1);
          "
        >
          旋转
        </button>
        <button
          type="button"
          v-if="raster"
          :aria-pressed="draw"
          :disabled="active || !!error"
          @click="draw ? resetBox() : (draw = true)"
        >
          {{ draw ? '取消框选' : '框选' }}
        </button>
      </div>
      <div class="find-text" v-if="findOpen && file.pages && !grid">
        <input
          v-model="term"
          type="search"
          maxlength="120"
          aria-label="查找文档内容"
          placeholder="在原文各章节中查找"
        />
        <small>{{
          term.trim()
            ? '找到 ' + matches.length + (matches.length === 100 ? ' 条，显示前 100 条' : ' 条')
            : ''
        }}</small>
        <button
          type="button"
          v-for="hit in matches"
          :key="hit.page + ':' + hit.from"
          :disabled="active"
          @click="showMatch(hit)"
        >
          {{ hit.heading }} · {{ hit.excerpt }}
        </button>
      </div>
      <PdfNavigator
        v-if="documentHandle && navigation"
        :key="file.id"
        :document="documentHandle"
        :busy="active"
        :page="file.page"
        @go="display"
      />
      <form v-if="grid && navigation" class="range-picker" @submit.prevent="selectCells">
        <input
          type="text"
          v-model="range"
          placeholder="B2:D6"
          maxlength="24"
          aria-label="单元格范围"
        />
        <button type="submit" :disabled="active || !range.trim()">预览区域</button>
        <button
          v-if="rangePreview"
          type="button"
          class="main-action"
          :disabled="!canAdd || active"
          @click="useRange"
        >
          加入选中区域
        </button>
        <small>{{
          rangePreview
            ? '已选 ' + rangePreview.count + ' 个非空格，请核对后加入。'
            : '按原文件选择，忽略文字视图中的编辑。'
        }}</small>
        <span role="alert" v-if="rangeError">{{ rangeError }}</span>
        <pre v-if="rangePreview">{{ rangePreview.text }}</pre>
        <small v-if="problem" role="alert">{{ problem }}</small>
      </form>
      <TableGrid
        v-if="navigation && tableData && !error"
        ref="tableGrid"
        :key="file.id + ':' + file.page"
        :title="tableData.title"
        :range="range"
        :source="tableData.source"
        @select="range = $event"
      />
      <section
        v-else
        ref="regionPane"
        @scroll="file.scroll = ($event.target as HTMLElement).scrollTop"
        class="reader-content"
        :class="{ dual: raster && text }"
      >
        <div v-if="error" role="alert">
          {{ error }} <button type="button" @click="load(true)">重试</button>
        </div>
        <div v-else-if="needsUpload && !active" class="file-consent">
          <b>{{ file.file.name }}</b>
          <p>
            将此办公文件上传至当前 DooKnow
            实例提取文字，按章节、工作表或幻灯片阅读。不会保存原件或调用模型。
          </p>
          <button type="button" @click="load(true)">上传并提取文字</button>
        </div>
        <p v-show="active" role="status">正在读取…</p>
        <div
          v-show="raster && !error && !active"
          ref="visual"
          @scroll="file.scroll = ($event.target as HTMLElement).scrollTop"
          class="visual"
        >
          <div :style="{ width: file.zoom * 100 + '%' }">
            <canvas
              ref="canvas"
              :class="{ draw }"
              :aria-label="where"
              @pointerdown="start"
              @pointermove="move"
              @pointerup="
                move($event);
                anchor = undefined;
              "
              @pointercancel="anchor = undefined"
            ></canvas>
            <span v-if="selected" :style="selectionStyle"></span>
          </div>
        </div>
        <div v-if="text && !error && !active" class="words">
          <article
            ref="rendered"
            class="reading-page"
            v-if="markdown && !plain"
            aria-label="排版阅读"
          >
            <AiProse :text="text" />
          </article>
          <template v-else>
            <b>{{ where }} · 可选中文字</b>
            <textarea
              ref="area"
              aria-label="提取的文字"
              @select="selectionChanged"
              @scroll="file.textScroll = ($event.target as HTMLTextAreaElement).scrollTop"
              v-model="text"
              spellcheck="false"
            ></textarea>
          </template>
        </div>
      </section>
      <footer v-if="!(navigation && grid)">
        <small
          v-if="chosenCount && !message && !problem && !draw"
          class="selection-notice"
          role="status"
          ><Icon name="quote" :size="14" /> 已选 {{ chosenCount }} 字，将加入选段</small
        >
        <small v-else role="status">{{
          problem ||
          message ||
          (draw
            ? '拖动框选，仅使用框内像素。'
            : written.has(file.id)
              ? '已保存原件'
              : file.remote
                ? '会话暂存 · 加入后需核对'
                : '临时预览 · 仅发送确认的内容')
        }}</small>
        <button type="button" v-if="raster" :disabled="active || !!error" @click="use('ocr')">
          本机识别文字
        </button>
        <button
          type="button"
          v-if="raster"
          class="main-action"
          :disabled="!canAdd || active || !!error"
          @click="use('image')"
        >
          {{ draw ? '加入选区图' : file.kind === 'pdf' ? '加入本页图片' : '加入图片' }}
        </button>
        <button
          type="button"
          v-if="text"
          :disabled="!canAdd || active || !!error"
          @mousedown.prevent
          @click="use('teach')"
        >
          <Icon name="sparkles" :size="16" />讲解所选内容
        </button>
        <button
          type="button"
          v-if="text"
          class="main-action"
          :disabled="!canAdd || active || !!error"
          @mousedown.prevent
          @click="use('text')"
        >
          <Icon name="plus" :size="16" />{{ chosenCount ? '加入选段' : '加入文字' }}
        </button>
      </footer>
    </div>
  </dialog>
</template>
<style scoped>
.ai-reader {
  width: min(1080px, 96vw);
  max-width: 100%;
  height: min(840px, 92dvh);
  max-height: 100%;
  border: 1px solid var(--border);
  border-radius: 15px;
  background: var(--panel);
  color: var(--text);
  padding: 0;
  overflow: auto;
  font-size: 14px;
}
.ai-reader[open] {
  display: flex;
  flex-direction: column;
}
.find-text {
  padding: 8px 12px;
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  align-items: center;
  max-height: 25dvh;
  overflow: auto;
  flex: none;
}
.find-text input {
  flex: 1;
}
.find-text button {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  width: 100%;
  text-align: left;
}
.range-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  max-height: 30dvh;
  overflow: auto;
  flex: none;
  border-bottom: 1px solid var(--border);
}
.range-picker input {
  width: 8em;
}
.range-picker pre {
  width: 100%;
  max-height: min(17dvh, 140px);
  overflow: auto;
  padding: 6px 8px;
  background: var(--surface);
  border-radius: 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  margin: 0;
}
.reader-preview {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.save-form {
  padding: 22px;
  display: grid;
  gap: 14px;
  max-width: 550px;
  width: 100%;
  margin: auto;
}
.ai-reader .save-form :is(input, select) {
  width: 100%;
  margin-top: 6px;
}
.ai-reader.docked {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--reader-width);
  height: 100%;
  margin: 0;
  border-radius: 0;
  border: none;
  border-right: 1px solid var(--border);
  z-index: 2;
}
.docked .reader-content.dual {
  flex-direction: column;
}
.docked .dual .visual,
.docked .dual .words {
  min-height: 145px;
}
.ai-reader {
  --paper-accent: var(--blue);
  --paper-tint: var(--blue-soft);
  --paper-rule: color-mix(in srgb, var(--text) 11%, transparent);
  --chat-line: var(--paper-rule);
  --chat-muted: var(--muted);
  --chat-hover: color-mix(in srgb, var(--text) 5%, transparent);
  --chat-ink: var(--text);
  --chat-bubble: var(--surface);
  font-family: var(--chat-font);
  container: reader / inline-size;
}
.ai-reader .file-bar {
  display: flex;
  gap: 3px;
  flex-wrap: nowrap;
  align-items: center;
  padding: 7px 15px 7px 20px;
  min-height: 51px;
  flex: none;
  border-color: var(--paper-rule);
}
.file-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-right: auto;
  flex: 1;
  overflow: hidden;
}
.file-heading b {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  font-size: 15px;
}
.file-heading small {
  white-space: nowrap;
  font-size: 12px;
  flex: none;
}
.file-heading .file-mark {
  display: grid;
  place-items: center;
  color: var(--paper-accent);
  margin: 0;
  flex: none;
}
.ai-reader .file-bar :is(button, .attach-more) {
  width: 34px;
  height: 34px;
  flex: none;
  border: 0;
  padding: 0;
  background: transparent;
  border-radius: 9px;
  color: var(--muted);
}
.ai-reader .file-bar :is(button, .attach-more):hover,
.ai-reader .file-bar button[aria-pressed='true'] {
  background: var(--paper-tint);
  color: var(--paper-accent);
}
.ai-reader .file-bar button[aria-label='移除文件']:hover {
  color: var(--ui-danger-text);
}
.ai-reader .reader-content:has(.reading-page) {
  padding: 0;
  background: var(--panel);
  overflow: hidden;
}
.reading-page {
  background: var(--panel);
  width: 100%;
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: clamp(28px, 5.2cqi, 56px) max(clamp(20px, 6.5cqi, 64px), calc((100% - 748px) / 2)) 48px;
  scrollbar-width: thin;
  scrollbar-color: var(--border) transparent;
}
.ai-reader .reading-page :deep(.ai-markdown) {
  font: 400 17.5px/1.98 var(--chat-font);
  color: var(--text);
}
.reading-page :deep(.ai-markdown h1) {
  font-size: 1.52em;
  line-height: 1.45;
  font-weight: 700;
  margin: 0 0 0.75em;
}
.reading-page :deep(.ai-markdown blockquote) {
  border-radius: 0 10px 10px 0;
  background: var(--paper-tint);
  border-color: var(--paper-accent);
  padding: 11px 18px;
  margin-inline: 0;
  color: var(--text);
  font-size: 0.94em;
}
.reading-page :deep(.ai-markdown blockquote p) {
  margin: 0;
}
.reading-page :deep(.ai-markdown h2) {
  border-top: 1px solid var(--paper-rule);
  padding-top: 1.05em;
  font-size: 1.18em;
  margin-top: 1.35em;
}
.reading-page :deep(.ai-markdown .ai-table-scroll table) {
  font-size: 16px;
}
.reading-page :deep(.ai-markdown .ai-table-scroll th) {
  background: var(--surface);
  color: var(--text);
  padding-block: 10px;
}
.reading-page :deep(.ai-markdown .ai-table-scroll) {
  border: 1px solid var(--paper-rule);
  border-radius: 10px;
}
.reading-page :deep(.ai-markdown .ai-table-scroll tr:last-child td) {
  border-bottom: 0;
}
.reading-page :deep(.ai-answer-toc) {
  margin: 0 0 16px;
  color: var(--paper-accent);
}
.ai-reader .reader-preview footer {
  flex: none;
  gap: 10px;
  padding: 12px 20px;
  border-top: 1px solid var(--paper-rule);
  background: var(--panel);
}
.ai-reader .reader-preview footer button {
  border-radius: 10px;
  font-size: 14px;
  min-height: 37px;
  gap: 6px;
  border: none;
  background: var(--paper-tint);
  color: var(--paper-accent);
  padding-inline: 14px;
}
.ai-reader .reader-preview footer .main-action {
  background: var(--paper-accent);
  color: var(--on-accent);
}
.ai-reader .reader-preview footer button:hover:not(:disabled) {
  filter: brightness(0.93);
}
.ai-reader .reader-preview nav {
  background: var(--panel);
  padding: 6px 14px;
}
.ai-reader .reader-preview nav button {
  font-size: 13px;
  border: none;
  border-radius: 8px;
  background: var(--surface);
}
.ai-reader .reader-preview nav button[aria-pressed='true'] {
  background: var(--paper-tint);
  color: var(--paper-accent);
}
.ai-reader .reader-tools {
  padding: 7px 12px;
  gap: 6px;
  background: var(--panel);
}
.ai-reader .reader-tools :is(button, select) {
  font-size: 13px;
  background: var(--surface);
  border: none;
  border-radius: 8px;
}
@container reader (max-width:575px) {
  .ai-reader .file-bar {
    padding-inline: 10px;
    gap: 0;
  }
  .ai-reader .file-bar :is(button, .attach-more) {
    width: 32px;
  }
  .file-heading small {
    display: none;
  }
  .file-heading b {
    font-size: 14px;
  }
  .ai-reader .reader-preview footer {
    padding: 8px 12px max(12px, env(safe-area-inset-bottom));
    gap: 6px;
    justify-content: flex-end;
  }
  .ai-reader .reader-preview footer button {
    padding-inline: 10px;
    font-size: 13px;
  }
  .ai-reader .reading-page :deep(.ai-markdown) {
    font-size: 16px;
    line-height: 1.9;
  }
}
.ai-reader::backdrop {
  background: #101c356e;
}
header,
nav,
footer,
.reader-tools,
.words {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  padding: 10px 15px;
}
header,
nav,
.reader-tools {
  border-bottom: 1px solid var(--border);
}
header b {
  font-size: 16px;
}
header span,
small {
  font-size: 12px;
  color: var(--muted);
  margin-right: auto;
}
button,
select,
.attach-more,
input {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  justify-content: center;
  min-height: 34px;
  padding: 4px 10px;
  font: inherit;
  border-radius: 8px;
  background: var(--panel);
  border: 1px solid var(--border);
  color: inherit;
  cursor: pointer;
}
input {
  width: 70px;
}
button:disabled {
  opacity: 0.5;
}
button[aria-pressed='true'],
button:hover:not(:disabled) {
  background: var(--blue-soft);
  color: var(--blue);
  border-color: var(--blue);
}
button.main-action {
  background: var(--blue);
  color: var(--on-accent, #fff);
}
nav {
  flex-wrap: nowrap;
  overflow-x: auto;
  flex: none;
  background: var(--surface);
}
nav button {
  font-size: 13px;
  flex: none;
  max-width: 100%;
  overflow-wrap: anywhere;
  white-space: normal;
}
.attach-more {
  position: relative;
  overflow: hidden;
}
.attach-more input {
  position: absolute;
  opacity: 0;
  inset: 0;
  width: 100%;
}
.attach-more:focus-within {
  outline: 2px solid var(--blue);
}
.reader-content {
  flex: 1;
  min-height: 170px;
  display: flex;
  align-items: stretch;
  gap: 12px;
  padding: 12px;
  background: var(--surface);
  overflow: auto;
}
.visual {
  flex: 1;
  overflow: auto;
}
.visual > div {
  position: relative;
  margin: auto;
}
.visual canvas {
  display: block;
  width: 100%;
}
.draw {
  touch-action: none;
  cursor: crosshair;
}
.visual span {
  position: absolute;
  border: 2px solid var(--blue);
  background: #4485f133;
  pointer-events: none;
}
.words {
  display: flex;
  flex-direction: column;
  flex: 1;
  align-items: stretch;
  flex-wrap: nowrap;
  padding: 0;
}
.words b {
  font-size: 13px;
}
.ai-reader .words textarea {
  margin: 0;
  flex: 1;
  resize: none;
  white-space: pre-wrap;
  font-size: 15px;
  line-height: 1.8;
  max-height: none;
}
.ai-reader .reader-tools select {
  width: auto;
  min-height: 34px;
}
.ai-reader .reader-tools button[aria-label] {
  min-width: 34px;
  font-size: 18px;
}
.file-consent {
  margin: auto;
  max-width: 32rem;
  text-align: center;
}
.file-consent p {
  padding: 14px 0;
}
@media (max-width: 720px) {
  .ai-reader {
    margin: 0;
    width: 100vw;
    height: 100dvh;
    border-radius: 0;
  }
  header,
  nav,
  footer,
  .reader-tools {
    padding: 8px;
    gap: 5px;
  }
  button,
  select,
  .attach-more {
    min-height: 40px;
    padding: 5px 8px;
  }
  .reader-content.dual {
    flex-direction: column;
  }
  .dual .visual,
  .dual .words {
    min-height: 140px;
  }
  small {
    flex-basis: 100%;
  }
  footer {
    padding-bottom: max(8px, env(safe-area-inset-bottom));
  }
}
.ai-reader .file-bar .save-original span {
  display: none;
}
@container reader (min-width:600px) {
  .ai-reader .file-bar .save-original {
    width: auto;
    gap: 6px;
    padding: 0 10px;
  }
  .ai-reader .file-bar .save-original span {
    display: inline;
    color: inherit;
    font-size: 13px;
    margin: 0;
  }
}
.ai-reader .reader-preview footer button {
  border-radius: var(--ui-radius);
}
.ai-reader .file-heading .file-mark {
  width: 29px;
  height: 29px;
  background: var(--paper-tint);
  border-radius: var(--ui-radius);
}
.ai-reader .reader-preview footer small {
  color: var(--muted);
}
.ai-reader .reader-preview .selection-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--blue);
  font-weight: 500;
}
.ai-reader .reading-page :deep(::selection),
.ai-reader .words textarea::selection {
  background: var(--editor-selection);
  color: var(--text);
}
</style>
