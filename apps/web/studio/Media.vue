<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue';
import { sha256Hex } from '../../../shared/sha256';
import { api, ApiError } from '../api';
import { uuid } from './mini';
import type { TreeEntry, NoteDocument } from '../../../shared/contracts';
const props = defineProps<{ entries: TreeEntry[]; scope: string }>();
const emit = defineEmits<{ open: [id: string] }>();
const chapters = ref<{ title: string; text: string }[]>([]),
  chapter = ref(0),
  bookKey = ref(''),
  player = ref<HTMLVideoElement>(),
  url = ref(''),
  subtitle = ref(''),
  text = ref(''),
  title = ref(''),
  message = ref(''),
  busy = ref(false),
  folder = ref('00-Inbox');
type SaveRequest = { folderPath: string; fileName: string; content: string; requestId: string };
const pending = ref<SaveRequest>(),
  recognition = ref(''),
  lastSaved = ref<NoteDocument>();
let active = true;
function hasUnsavedChanges() {
  return !!text.value || !!pending.value || !!recognition.value || busy.value;
}
function requestLeave() {
  if (busy.value) return false;
  return (
    !hasUnsavedChanges() ||
    confirm(
      pending.value
        ? '上次写入结果未确认。离开前请核对原请求并保留当前摘录。确定离开？'
        : '离开会丢弃未保存的媒体摘录，仍然离开吗？',
    )
  );
}
defineExpose({ hasUnsavedChanges, requestLeave });
const selectedMedia = ref<File>();
const transcript = ref('');
const folders = computed(() => [
  ...new Set(props.entries.map((e) => e.path.split('/').slice(0, -1).join('/')).filter(Boolean)),
]);
function clear() {
  selectedMedia.value = undefined;
  transcript.value = '';
  for (const u of [url.value, subtitle.value]) if (u) URL.revokeObjectURL(u);
  url.value = subtitle.value = '';
  chapters.value = [];
  chapter.value = 0;
  bookKey.value = '';
  recognition.value = '';
  lastSaved.value = undefined;
}
onBeforeUnmount(() => {
  active = false;
  clear();
});
function stamp() {
  text.value +=
    '\n- [' + new Date((player.value?.currentTime || 0) * 1000).toISOString().slice(11, 19) + '] ';
}
function annotate() {
  const selection = window.getSelection();
  if (!selection?.anchorNode?.parentElement?.closest('.epub-body')) return;
  text.value +=
    '\n\n### ' +
    chapters.value[chapter.value].title +
    '\n\n> ' +
    selection.toString().replaceAll('\n', '\n> ') +
    '\n';
}
async function run(fn: () => Promise<void>) {
  if (busy.value || !active) return;
  busy.value = true;
  message.value = '';
  try {
    await fn();
  } catch (e) {
    message.value = String(e);
  } finally {
    busy.value = false;
  }
}
function receiveText(content: string) {
  if (!active) return;
  if (!content.trim()) {
    message.value = '没有识别到文字';
    return;
  }
  if (text.value) {
    recognition.value = content;
    message.value = '已有手动输入，请核对后决定是否追加识别结果。';
  } else {
    text.value = content;
    message.value = '请核对识别结果';
  }
}
function appendRecognition() {
  if (!recognition.value) return;
  text.value += (text.value ? '\n\n' : '') + recognition.value;
  recognition.value = '';
  message.value = '识别结果已追加，请核对后保存。';
}
async function choose(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = '';
  if (
    !active ||
    !file ||
    busy.value ||
    pending.value ||
    ((text.value || recognition.value) && !confirm('更换文件并清空当前摘录？'))
  )
    return;
  clear();
  title.value = file.name.slice(0, 100);
  text.value = '';
  await run(async () => {
    if (/\.epub$/i.test(file.name)) {
      const loaded = await (await import('./epub')).readBook(file);
      const key =
        'dooknow.book:' +
        props.scope +
        ':' +
        (await sha256Hex(new Uint8Array(await file.arrayBuffer())));
      if (!active) return;
      let previous = 0;
      try {
        previous = Number(localStorage.getItem(key)) || 0;
      } catch {
        message.value = '无法读取此设备的章节书签';
      }
      bookKey.value = key;
      chapter.value = loaded[previous] ? previous : 0;
      chapters.value = loaded;
    } else if (file.type.startsWith('image/')) {
      const image = await createImageBitmap(file);
      if (!active) {
        image.close();
        return;
      }
      const scale = Math.min(2400 / Math.max(image.width, image.height), 1);
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(image.width * scale);
      canvas.height = Math.ceil(image.height * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        image.close();
        throw Error('无法读取该图片');
      }
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close();
      const result = await api<{ text: string }>(
        '/api/studio/ocr',
        'POST',
        { png: canvas.toDataURL().split(',')[1] },
        { timeoutMs: 30000 },
      );
      receiveText(result.text);
    } else {
      selectedMedia.value = file;
      url.value = URL.createObjectURL(file);
    }
  });
}
async function transcribe() {
  const file = selectedMedia.value;
  if (!file) return;
  if (file.size > 25 * 1024 * 1024) throw Error('转录文件最大 25 MB');
  const info = await api<{ destination: string | null }>('/api/studio/transcription');
  if (!active || file !== selectedMedia.value) return;
  if (!info.destination) throw Error('未配置转录服务，请先设置 DOOKNOW_TRANSCRIPTION_URL');
  if (!confirm('将所选文件完整发送到 ' + info.destination + ' 转录，请确认有权处理该录音。'))
    return;
  const form = new FormData();
  form.set('file', file);
  const result = await api<{ text: string }>('/api/studio/transcription', 'POST', form, {
    timeoutMs: 170000,
    transcriptionOrigin: info.destination,
  });
  if (!active || file !== selectedMedia.value) return;
  transcript.value = result.text;
  text.value += '\n\n## 会议转录\n\n' + result.text;
  message.value = '请核对文字后保存。可在知识助手里对这篇笔记提取会议纪要及任务。';
}
function caption(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (subtitle.value) URL.revokeObjectURL(subtitle.value);
  subtitle.value = URL.createObjectURL(file);
}
async function save() {
  if (busy.value || !active || recognition.value) return;
  const request = pending.value || {
    folderPath: folder.value,
    fileName: title.value.trim() + '-摘录.md',
    content: text.value,
    requestId: uuid(),
  };
  if (!request.content.trim() || request.fileName === '-摘录.md') return;
  let openId = '';
  await run(async () => {
    pending.value = request;
    try {
      const n = await api<NoteDocument>('/api/notes', 'POST', request);
      if (!active) return;
      if (!n?.id) throw Error('未收到保存回执');
      pending.value = undefined;
      lastSaved.value = n;
      const same =
        request.content === text.value &&
        request.folderPath === folder.value &&
        request.fileName === title.value.trim() + '-摘录.md';
      if (same && n.content === request.content) {
        text.value = '';
        message.value = '摘录已保存';
        openId = n.id;
      } else
        message.value = '已收到保存回执。编辑内容或原件发生了变化，保留当前摘录，请核对后另存。';
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status >= 400 &&
        e.status < 500 &&
        ![401, 403, 408, 429].includes(e.status) &&
        !e.data.retryable &&
        !['OPERATION_OUTCOME_UNKNOWN', 'OPERATION_IN_PROGRESS'].includes(String(e.data.code))
      ) {
        pending.value = undefined;
        throw e;
      }
      throw Error('保存结果尚未确认。请使用原请求核对，不会把后续编辑重发为新记录。');
    }
  });
  // The workspace checks our leave guard synchronously when opening a note.
  if (active && openId && !hasUnsavedChanges()) emit('open', openId);
}
function dismissPending() {
  if (
    !pending.value ||
    busy.value ||
    !confirm('请先检查目标目录。放弃核对不会撤销可能已经完成的保存，确定继续？')
  )
    return;
  pending.value = undefined;
  message.value = '已保留本页编辑内容。';
}
function bookmark() {
  try {
    localStorage.setItem(bookKey.value, String(chapter.value));
    message.value = '已在本设备保存章节书签';
  } catch {
    message.value = '无法保存书签，请核对浏览器存储空间。';
  }
}
</script>
<template>
  <p>
    EPUB
    和音视频在浏览器读取。选中图片后将上传到当前服务器进行文字识别。保存为笔记后可使用全文检索。
  </p>
  <input
    type="file"
    accept=".epub,image/png,image/jpeg,image/webp,audio/*,video/*"
    :disabled="busy || !!pending"
    @change="choose"
  />
  <p role="status">{{ busy ? '处理中…' : message }}</p>
  <section class="tile" v-if="recognition">
    <h3>待核对的识别文字</h3>
    <pre class="ocr-preview">{{ recognition }}</pre>
    <button @click="appendRecognition">追加识别结果</button>
    <button
      @click="
        recognition = '';
        message = '已忽略识别结果，保留当前摘录。';
      "
    >
      忽略识别结果
    </button>
  </section>
  <template v-if="chapters.length">
    <div class="line">
      <select v-model="chapter" aria-label="章节">
        <option v-for="(c, i) in chapters" :value="i" :key="i">{{ c.title }}</option>
      </select>
      <button @click="bookmark">保存书签</button
      ><button @mousedown.prevent @click="annotate">摘录选区</button>
    </div>
    <article class="epub-body">{{ chapters[chapter].text }}</article></template
  >
  <template v-if="url"
    ><video ref="player" :src="url" controls playsinline>
      <track v-if="subtitle" :src="subtitle" kind="subtitles" default label="字幕" />
    </video>
    <div class="line">
      <label>加载 VTT 字幕<input type="file" accept=".vtt" @change="caption" /></label
      ><button @click="stamp">插入时间点</button
      ><button :disabled="busy || !!transcript" @click="run(transcribe)">转录会议录音</button>
    </div></template
  >
  <div class="line">
    <input v-model="title" placeholder="笔记名称" /><select v-model="folder" aria-label="保存目录">
      <option value="00-Inbox">收集箱</option>
      <option v-for="f in folders.filter((f) => f !== '00-Inbox')" :key="f">{{ f }}</option></select
    ><button
      v-if="!pending"
      :disabled="busy || !!recognition || !text.trim() || !title.trim()"
      @click="save"
    >
      保存为笔记
    </button>
    <template v-else>
      <span>待核对 · {{ pending.folderPath }}/{{ pending.fileName }}</span>
      <button :disabled="busy" @click="save">核对上次保存</button>
      <button :disabled="busy" @click="dismissPending">放弃核对</button>
    </template>
    <button v-if="lastSaved && !pending" :disabled="busy" @click="emit('open', lastSaved.id)">
      查看已保存的笔记
    </button>
  </div>
  <textarea v-model="text" placeholder="记录摘录或核对识别文字" rows="8"></textarea>
</template>
<style scoped>
.ocr-preview {
  max-height: 24dvh;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
video,
textarea {
  display: block;
  width: 100%;
  max-height: 45dvh;
  margin: 12px auto;
}
.epub-body {
  max-height: 50dvh;
  overflow: auto;
  white-space: pre-wrap;
  line-height: 2;
  font-size: 17px;
}
</style>
