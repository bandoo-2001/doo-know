<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import ProgressSync from '../components/ai/ProgressSync.vue';
import type { MediaSource } from './media-source';
import {
  libraryMime,
  attributedText,
  mediaVersion,
  playbackTime,
  playbackStamps,
  restoredPlayback,
  type PlaybackMark,
} from './media-kinds';
import { sha256Hex } from '../../../shared/sha256';
import { api, ApiError } from '../api';
import { uuid } from './browser';
import type { TreeEntry, NoteDocument } from '../../../shared/contracts';
const props = defineProps<{
  entries: TreeEntry[];
  scope: string;
  mode?: 'reading' | 'ocr';
  source?: MediaSource;
}>();
const emit = defineEmits<{ ask:[value:import('../../../shared/ai-contracts').AiLaunch]; open: [id: string]; insert: [text: string] }>();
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
const origin = ref<MediaSource>();
const sourceQuery = ref(''),
  sourcePath = ref('');
const libraryFiles = computed(() =>
  props.entries.filter((f) => {
    if (f.type !== 'file') return false;
    const mime = libraryMime(f.path);
    if (!mime) return false;
    if (props.mode && (props.mode === 'ocr') !== mime.startsWith('image/')) return false;
    return f.path.toLocaleLowerCase().includes(sourceQuery.value.trim().toLocaleLowerCase());
  }),
);
watch(libraryFiles, (files) => {
  if (!files.some((f) => f.path === sourcePath.value)) sourcePath.value = '';
});
const attributed = computed(() => attributedText(text.value, origin.value, folder.value));
function insert() {
  if (
    !origin.value?.noteId ||
    !text.value.trim() ||
    busy.value ||
    pending.value ||
    recognition.value
  )
    return;
  emit('insert', text.value);
}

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
const formats = [
  {
    kind: 'image',
    title: '图片识别',
    accept: 'image/png,image/jpeg,image/webp',
    note: 'PNG、JPEG、WebP · 上传到当前服务识别',
  },
  {
    kind: 'media',
    title: '音视频',
    accept: 'audio/*,video/*',
    note: '本机播放 · 可加载 VTT 字幕和记录时间点',
  },
  { kind: 'book', title: '电子书', accept: '.epub', note: 'EPUB · 本机阅读、章节书签和选区摘录' },
] as const;
const choices = computed(() =>
  formats.filter((item) => !props.mode || (props.mode === 'ocr') === (item.kind === 'image')),
);
const mediaName = ref('');
const manual = ref(false);
const selectedMedia = ref<File>();
const transcript = ref('');
const folders = computed(() => [
  ...new Set(props.entries.map((e) => e.path.split('/').slice(0, -1).join('/')).filter(Boolean)),
]);
const playback = ref<PlaybackMark>(),
  playbackMessage = ref('');
let playbackKey = '';
const marks = computed(() =>
  Array.from(new Set([...(playback.value?.stamps || []), ...playbackStamps(text.value)])).sort(
    (a, b) => a - b,
  ),
);
function storePosition(force = false) {
  const video = player.value,
    mark = playback.value;
  if (!mark || !video || !playbackKey || !video.readyState || video.currentSrc !== url.value)
    return;
  const time = video.ended ? 0 : Math.floor(video.currentTime);
  if (!Number.isFinite(time) || (!force && Math.abs(time - mark.seconds) < 4)) return;
  mark.seconds = time;
  try {
    localStorage.setItem(playbackKey, JSON.stringify(mark));
  } catch {
    playbackMessage.value = '浏览器无法保留播放进度，此次仍可播放。';
  }
}
function beforeHide() {
  storePosition(true);
}
function seek(seconds: number) {
  const video = player.value;
  if (
    !video ||
    !video.readyState ||
    !Number.isFinite(seconds) ||
    seconds < 0 ||
    seconds >= video.duration
  ) {
    playbackMessage.value = '当前时间点不可用，请核对文件或重新定位。';
    return;
  }
  try {
    video.currentTime = seconds;
    playbackMessage.value = '已定位到 ' + playbackTime(seconds);
  } catch {
    playbackMessage.value = '此文件暂时无法跳转，请手动定位。';
  }
}
function resumePlayback() {
  if (playback.value?.seconds) seek(playback.value.seconds);
}
function clear() {
  beforeHide();
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', beforeHide);
  playback.value = undefined;
  playbackKey = '';
  playbackMessage.value = '';
  selectedMedia.value = undefined;
  origin.value = undefined;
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
function askAtTime(){
 const media=player.value;if(!media)return;
 const at=playbackTime(media.currentTime);
 const cues=Array.from(media.textTracks).flatMap(track=>Array.from(track.activeCues||[]).map(cue=>'text' in cue?String(cue.text):'')).filter(Boolean);
 const material=prompt('核对 '+at+' 的字幕或补充你的笔记。仅这段文字和时间点会带到助手，不上传音视频。',cues.join(' '));
 if(!material?.trim())return;
 if(material.length>24000){playbackMessage.value='摘录过长，请缩小到 24000 字内。';return}
 emit('ask',{job:'ask',noteIds:[],question:'请讲解这段摘录，说明尚未给出的上下文。',excerpt:{title:mediaName.value.slice(0,180),text:material.trim(),location:'音视频 · '+at}});
}
function stamp() {
  text.value += '\n- [' + playbackTime(player.value?.currentTime || 0) + '] ';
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
  if (!file || pending.value || busy.value || !active) return;
  await run(() => processFile(file));
}
async function processFile(file: File, source?: MediaSource) {
  const book = /\.epub$/i.test(file.name);
  const image = file.type
    ? /^image\/(png|jpe?g|webp)$/i.test(file.type)
    : /\.(png|jpe?g|webp)$/i.test(file.name);
  const media = file.type
    ? /^(audio|video)\//i.test(file.type)
    : /\.(m4[av]|mp[34]|webm|ogg|opus|wav|aac|flac|mov)$/i.test(file.name);
  if (props.mode === 'ocr' && (book || !image)) {
    message.value = '请选择 PNG、JPEG 或 WebP 图片。';
    return;
  }
  if (props.mode === 'reading' && !book && !media) {
    message.value = '请选择 EPUB、音频或视频文件。';
    return;
  }
  if ((text.value || recognition.value) && !confirm('更换文件并清空当前摘录？')) return;
  clear();
  mediaName.value = file.name;
  title.value = file.name.slice(0, 100);
  text.value = '';
  origin.value = source;
  if (book) {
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
  } else if (image) {
    const bitmap = await createImageBitmap(file).catch(() => {
      throw Error('无法解码图片，请检查文件是否完整，或改用 PNG、JPEG、WebP 格式。');
    });
    if (!active) {
      bitmap.close();
      return;
    }
    const scale = Math.min(2400 / Math.max(bitmap.width, bitmap.height), 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(bitmap.width * scale);
    canvas.height = Math.ceil(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      throw Error('无法读取该图片');
    }
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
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
    const current = () => active && selectedMedia.value === file;
    try {
      const identity = source?.path
        ? ['path', source.path]
        : source?.assetId
          ? ['asset', source.assetId]
          : ['device', file.name];
      const key =
        'dooknow.media.v1:' + props.scope + ':' + (await sha256Hex(JSON.stringify(identity)));
      const version = await mediaVersion(file, current);
      if (!version || !current()) return;
      const { mark, replaced } = restoredPlayback(localStorage.getItem(key), version);
      playbackKey = key;
      playback.value = mark;
      window.addEventListener('pagehide', beforeHide);
      if (replaced) playbackMessage.value = '文件版本已变化，未套用旧进度和时间点，请重新定位。';
      else if (player.value?.readyState && player.value.paused && player.value.currentTime === 0)
        resumePlayback();
    } catch {
      if (current()) playbackMessage.value = '暂时无法恢复播放记录，仍可使用当前文件。';
    }
  }
}
async function loadLibrary(source: MediaSource) {
  if (!active || busy.value || pending.value || (!source.path && !source.assetId)) return;
  const name = source.path?.split('/').at(-1) || source.name || '';
  const declared = libraryMime(name);
  if (!declared && !source.assetId) {
    message.value = '不支持此附件类型。';
    return;
  }
  await run(async () => {
    const url = source.assetId
      ? '/api/assets/' + encodeURIComponent(source.assetId) + '?download=1'
      : '/api/library-files/download?' + new URLSearchParams({ path: source.path! });
    const response = await fetch(url, {
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(60000),
    });
    if (!response.ok) throw Error('无法读取附件，请核对来源路径和访问权限。');
    const maximum = 100 * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > maximum) {
      await response.body?.cancel();
      throw Error('附件超过 100 MB，请选择更小的文件。');
    }
    const blob = await response.blob();
    if (blob.size > maximum) throw Error('附件超过 100 MB，请选择更小的文件。');
    if (!active) return;
    const mime = declared || blob.type;
    if (!/^(image\/(png|jpeg|webp)$|audio\/|video\/|application\/epub\+zip$)/.test(mime))
      throw Error('不支持此附件类型。');
    await processFile(new File([blob], name || '库内附件', { type: mime }), source);
  });
}
watch(
  () => props.source,
  (value) => {
    if (value) void loadLibrary(value);
  },
  { immediate: true },
);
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
    content: attributed.value,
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
        request.content === attributed.value &&
        request.folderPath === folder.value &&
        request.fileName === title.value.trim() + '-摘录.md';
      if (same && n.content === request.content) {
        if (playback.value) {
          playback.value.stamps = marks.value.slice(-128);
          playback.value.noteId = n.id;
          storePosition(true);
        }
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
  <section class="media-room">
    <div class="ui-section-heading">
      <h3 class="section-title">
        {{ mode === 'ocr' ? '图片识别' : mode === 'reading' ? '电子书与音视频' : '媒体与识别' }}
      </h3>
      <button v-if="mode !== 'ocr' && !mediaName && !manual" class="quiet" @click="manual = true">
        手动写摘录
      </button>
    </div>
    <div v-if="libraryFiles.length || sourceQuery" class="library-picker">
      <input
        v-model="sourceQuery"
        type="search"
        aria-label="搜索库内附件"
        placeholder="搜索库内附件"
      />
      <select v-model="sourcePath" aria-label="库内附件">
        <option value="">{{ libraryFiles.length ? '选择库内附件' : '没有匹配的附件' }}</option>
        <option v-for="f in libraryFiles.slice(0, 200)" :value="f.path" :key="f.path">
          {{ f.path }}
        </option>
      </select>
      <button
        :disabled="!sourcePath || busy || !!pending"
        @click="loadLibrary({ path: sourcePath })"
      >
        {{ mode === 'ocr' ? '读取并识别' : '打开附件' }}
      </button>
      <small v-if="libraryFiles.length > 200">显示前 200 项，可输入名称筛选。</small>
    </div>
    <div class="media-choices">
      <label
        v-for="item in choices"
        :key="item.title"
        class="ui-panel media-choice"
        :class="{ unavailable: busy || !!pending }"
      >
        <input
          type="file"
          :aria-label="item.title"
          :accept="item.accept"
          :disabled="busy || !!pending"
          @change="choose"
        />
        <svg
          viewBox="0 0 24 24"
          width="24"
          height="24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            v-if="item.kind === 'image'"
            d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5M7 9h10M7 12h8M7 15h6"
          />
          <path
            v-else-if="item.kind === 'media'"
            d="M9 7v10l8-5Z M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0"
          />
          <path v-else d="M12 6C9 3 4 3 2 4v15c3-1 7-1 10 2 3-3 7-3 10-2V4c-3-1-7-1-10 2Zm0 0v15" />
        </svg>
        <strong>{{ item.title }}</strong>
        <small>{{ item.note }}</small>
        <span>选择文件</span>
      </label>
    </div>
    <p class="hint" v-if="!mediaName && mode === 'ocr'">
      选图后自动识别。核对并修改文字后，可选择目录保存为笔记。
    </p>
    <p class="hint" v-else-if="!mediaName">
      再次打开同一文件可续播。设备文件需重新选择，转录需另行确认。
    </p>
    <p v-else class="media-current">当前文件 · {{ mediaName }}</p>
    <p v-if="origin">
      库内来源 · {{ origin.path || origin.name || mediaName }}。新建摘录时附上来源链接。
    </p>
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
      ><video
        ref="player"
        :key="url"
        :src="url"
        controls
        playsinline
        preload="metadata"
        @loadedmetadata="resumePlayback"
        @timeupdate="storePosition()"
        @pause="storePosition(true)"
        @seeked="storePosition(true)"
        @ended="storePosition(true)"
      >
        <track v-if="subtitle" :src="subtitle" kind="subtitles" default label="字幕" />
      </video>
      <p v-if="playbackMessage" role="status">{{ playbackMessage }}</p>
      <div class="line">
        <button @click="stamp">插入时间点</button>
        <button @click="askAtTime">问这一段</button>
        <ProgressSync v-if="playback" :key="playback.version" :identity="'media-'+playback.version" :position="playback.seconds" :stamps="marks" @restore="mark=>{if(playback){playback.stamps=[...new Set([...mark.stamps,...playback.stamps])].slice(-128);seek(mark.offset)}}"/>
        <button :disabled="busy || !!transcript" @click="run(transcribe)">转录会议录音</button>
        <label class="caption-control"
          >加载 VTT 字幕<input type="file" accept=".vtt" @change="caption"
        /></label>
      </div>
      <details v-if="marks.length || playback?.seconds">
        <summary>播放进度与时间点（{{ marks.length }}）</summary>
        <div class="line playback-points">
          <button type="button" @click="seek(0)">从头播放</button>
          <button
            type="button"
            v-for="n in marks"
            :key="n"
            :aria-label="'跳到摘录 ' + playbackTime(n)"
            @click="seek(n)"
          >
            {{ playbackTime(n) }}
          </button>
          <button
            type="button"
            v-if="playback?.noteId && entries.some((e) => e.id === playback?.noteId)"
            @click="emit('open', playback.noteId)"
          >
            打开上次摘录
          </button>
        </div>
      </details></template
    >
    <div class="ui-panel media-draft" v-if="mediaName || manual || text || pending || lastSaved">
      <h3>
        {{ mode === 'ocr' ? '核对识别文字' : mode === 'reading' ? '摘录与转录' : '摘录与识别文字' }}
      </h3>
      <textarea
        v-model="text"
        aria-label="摘录正文"
        :placeholder="mode === 'ocr' ? '核对识别文字' : '记录摘录或核对识别文字'"
        rows="7"
      ></textarea>
      <div class="line">
        <input aria-label="笔记名称" v-model="title" placeholder="笔记名称" /><select
          v-model="folder"
          aria-label="保存目录"
        >
          <option value="00-Inbox">收集箱</option>
          <option v-for="f in folders.filter((f) => f !== '00-Inbox')" :key="f">
            {{ f }}
          </option></select
        ><button
          v-if="!pending"
          class="accent"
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
        <button
          v-if="origin?.noteId && !pending"
          :disabled="busy || !!recognition || !text.trim()"
          @click="insert"
        >
          插回原笔记
        </button>
        <button v-if="lastSaved && !pending" :disabled="busy" @click="emit('open', lastSaved.id)">
          查看已保存的笔记
        </button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.playback-points {
  max-height: min(25dvh, 175px);
  overflow: auto;
}
.playback-points button {
  color: var(--blue);
  font-variant-numeric: tabular-nums;
}

.library-picker {
  display: grid;
  grid-template-columns: minmax(110px, 1fr) minmax(160px, 1.5fr) auto;
  gap: 9px;
  margin-bottom: 14px;
}
.library-picker small {
  grid-column: 1/-1;
  color: var(--muted);
}
.library-picker select {
  width: 100%;
  text-overflow: ellipsis;
}
@media (max-width: 640px) {
  .library-picker {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .library-picker input {
    grid-column: 1/-1;
  }
  .library-picker button {
    min-height: 42px;
  }
}

.media-choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: var(--ui-gap);
  margin: 18px 0;
}
.media-room .media-choice {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  cursor: pointer;
  padding: clamp(16px, 2.2vw, 28px);
}
.media-choice svg {
  color: var(--blue);
}
.media-choice strong {
  font-size: var(--ui-section);
}
.media-choice small {
  color: var(--muted);
  font-size: 13px;
  margin-bottom: auto;
}
.media-choice span {
  font-weight: 600;
  color: var(--blue);
  background: var(--blue-soft);
  padding: 6px 11px;
  border-radius: var(--ui-radius);
}
.media-choice input[type='file'] {
  position: absolute;
  inset: 0;
  height: 100%;
  width: 100%;
  opacity: 0;
  cursor: pointer;
}
.media-choice.unavailable {
  opacity: 0.6;
}
.media-choice:not(.unavailable):hover {
  border-color: var(--blue);
  background: var(--surface);
}
.media-choice:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.media-room .media-current {
  color: var(--text);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.media-draft :is(input, select) {
  flex: 1 1 170px;
}
.media-draft .line {
  margin-bottom: 0;
}
@media (min-width: 761px) {
  .media-room .media-choice:only-child {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 14px;
    row-gap: 4px;
  }
  .media-choice:only-child :is(svg, span) {
    grid-row: 1 / 3;
  }
  .media-choice:only-child span {
    grid-column: 3;
  }
}
@media (max-width: 760px) {
  .media-choices {
    grid-template-columns: minmax(0, 1fr);
  }
  .media-room .media-choice {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 8px;
    align-items: center;
  }
  .media-choice small {
    grid-column: 1/-1;
    grid-row: 2;
  }
  .media-choice span {
    grid-column: 3;
    grid-row: 1;
  }
}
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
  overflow-wrap: anywhere;
  line-height: 2;
  font-size: 17px;
}
</style>
