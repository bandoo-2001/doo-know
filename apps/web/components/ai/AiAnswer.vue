<script setup lang="ts">
import { ref, computed } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import { diffWordsWithSpace } from 'diff';
import {
  aiJobs,
  type AiTurn,
  type AiCitation,
  type AiOrganization,
} from '../../../../shared/ai-contracts';
import type { CapturedText } from '../../ai';
import { api } from '../../api';
import { copyText } from '../../copy-text';
import { answerMarkdown } from './answer-markdown';
import DirectoryTreeSelect from '../DirectoryTreeSelect.vue';
import Icon from '../Icon.vue';

const props = defineProps<{
  turn: AiTurn;
  capture?: CapturedText;
  folders: { label: string; value: string }[];
  compare: boolean;
  targetFolder: string;
}>();
const emit = defineEmits<{
  cite: [source: AiCitation];
  saved: [id: string];
  compare: [];
  applied: [];
  tasks: [];
  organize: [source: AiCitation, proposal: AiOrganization];
  move: [source: AiCitation, folder: string];
}>();
const busy = ref(false),
  error = ref(''),
  message = ref(''),
  mode = ref<'diff' | 'save' | ''>('');
const saved = ref(''),
  posted = ref(false),
  applied = ref(false);
const name = ref(''),
  folder = ref(''),
  content = ref('');
const requests = { note: crypto.randomUUID(), blog: crypto.randomUUID() };
const proposed = ref(
  props.turn.tasks.map((v, i) => ({
    ...v,
    checked: true,
    created: false,
    requestId: 'ai-' + props.turn.id + '-' + i,
  })),
);
const selected = computed(() => proposed.value.filter((t) => !t.created && t.checked));
const replacements = computed(
  () => props.capture && ['polish', 'expand', 'translate'].includes(props.turn.job),
);
const chunks = computed(() =>
  mode.value === 'diff' && props.capture
    ? (diffWordsWithSpace(props.capture.text, props.turn.answer, { timeout: 100 }) ?? [
        { removed: true, value: props.capture.text, added: false },
        { removed: false, added: true, value: props.turn.answer },
      ])
    : [],
);
const citations = computed(() => props.turn.sources.filter((s) => s.noteId));
const proposals = computed(() =>
  props.turn.proposals?.flatMap((p) => {
    const source = citations.value.find((s) => s.index === p.source && s.kind === 'note');
    return source ? [{ source, p }] : [];
  }),
);
const cited = computed(() => citations.value.filter((s) => props.turn.citations.includes(s.index)));
const formatted = computed(() => answerMarkdown(props.turn.answer, cited.value));
function openReference(e: MouseEvent) {
  const button =
    e.target instanceof Element ? e.target.closest<HTMLElement>('button[data-source]') : null;
  const source = cited.value.find((s) => s.index === Number(button?.dataset.source));
  if (source) emit('cite', source);
}
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  message.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作未完成';
  } finally {
    busy.value = false;
  }
}
function copy() {
  void run(async () => {
    await copyText(props.turn.answer);
    message.value = '已复制';
  });
}
function write() {
  name.value =
    aiJobs[props.turn.job] +
    '-' +
    props.turn.created.slice(0, 10) +
    '-' +
    props.turn.id.slice(0, 5);
  folder.value = props.targetFolder;
  content.value = props.turn.answer;
  if (citations.value.length && props.turn.job !== 'blog')
    content.value +=
      '\n\n## 参考笔记\n' +
      citations.value
        .map(
          (s) =>
            '- [' + s.index + '] [[' + s.path?.replace(/\.md$/i, '') + ']] · 第 ' + s.line + ' 行',
        )
        .join('\n');
  mode.value = 'save';
}
function save() {
  void run(async () => {
    const fileName = name.value.trim().replace(/\.md$/i, '') + '.md';
    if (fileName === '.md' || /[\\/]/.test(fileName)) throw Error('请输入有效的文件名');
    const result = await api('/api/notes', 'POST', {
      requestId: requests.note,
      folderPath: folder.value,
      fileName,
      content: content.value,
    });
    saved.value = result.id;
    mode.value = '';
    message.value = '已新建笔记';
    emit('saved', result.id);
  });
}
function blog() {
  void run(async () => {
    await api('/api/blog/posts', 'POST', { sourceNoteId: saved.value, requestId: requests.blog });
    posted.value = true;
    message.value = '已加入博客草稿，公开发布请在博客中核对。';
  });
}
function apply() {
  void run(async () => {
    if (!props.capture || !(await props.capture.replace(props.turn.answer)))
      throw Error('选区、笔记或编辑模式已变化。请重新选取后生成。');
    applied.value = true;
    mode.value = '';
    message.value = '已替换到草稿，仍需手动保存。';
    emit('applied');
  });
}
function createTasks() {
  void run(async () => {
    const chosen = selected.value.slice();
    if (chosen.some((t) => !t.title.trim())) throw Error('请填写任务名称');
    for (const item of chosen) {
      const from = citations.value.find((s) => s.index === item.source);
      const result = await api('/api/to-doo/commands', 'POST', {
        action: 'create_task',
        requestId: item.requestId,
        payload: {
          title: item.title.trim(),
          due: item.date
            ? {
                date: item.date,
                time: null,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              }
            : null,
          ...(from?.noteId
            ? {
                noteRefs: [{ noteId: from.noteId, role: 'source' }],
                source: {
                  noteId: from.noteId,
                  contentHash: from.hash ?? null,
                  draft: from.kind === 'selection',
                  quote: '',
                  startLineHint: from.line,
                },
              }
            : {}),
        },
      });
      if (!result.ids?.length) throw Error('请在 To Doo 核对创建结果');
      item.created = true;
      window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    }
    message.value = '已添加到 To Doo 收集箱';
    emit('tasks');
  });
}
</script>
<template>
  <article class="ai-turn">
    <div class="ai-question">{{ turn.question }}</div>
    <div class="ai-line">
      <strong class="ai-id"><Icon name="sparkles" :size="16" />{{ turn.model }}</strong
      ><span>{{ aiJobs[turn.job] }}</span>
    </div>
    <div
      v-if="!proposed.length"
      class="ai-answer ai-markdown"
      v-html="formatted"
      @click="openReference"
    ></div>
    <div v-if="cited.length" class="ai-ref-list">
      <button
        v-for="s in cited"
        :key="s.index"
        type="button"
        :title="s.path"
        @click="emit('cite', s)"
      >
        <Icon name="file" :size="14" /><span>{{ s.title }}</span
        ><small>[{{ s.index }}] 第 {{ s.line }} 行</small><Icon name="forward" :size="13" />
      </button>
    </div>
    <details v-for="{ source, p } in proposals" :key="source.index" class="ai-sources">
      <summary>采纳建议 · {{ source.title }}</summary>
      <p>将标题属性设为「{{ p.title }}」，合并标签，保留原来的正文和文件名。</p>
      <div class="ai-actions">
        <button @click="emit('cite', source)">定位原文</button>
        <button @click="emit('organize', source, p)">应用到当前笔记草稿</button>
        <button v-if="p.folder" @click="emit('move', source, p.folder)">核对移动目录</button>
      </div>
    </details>
    <div v-if="proposed.length" class="ai-drafts">
      <div v-for="(item, i) in proposed" :key="i">
        <label class="ai-check"
          ><input v-model="item.checked" type="checkbox" :disabled="busy || item.created" /><input
            v-model="item.title"
            type="text"
            maxlength="256"
            :aria-label="'任务名称 ' + (i + 1)"
            :disabled="busy || item.created"
        /></label>
        <div class="ai-line">
          <input
            v-model="item.date"
            type="date"
            :aria-label="'截止日期 ' + (i + 1)"
            :disabled="busy || item.created"
          /><small v-if="item.created">已添加</small
          ><small v-else-if="item.source">来源 [{{ item.source }}]</small>
        </div>
      </div>
      <AButton v-if="selected.length" type="primary" :loading="busy" @click="createTasks"
        >确认创建 {{ selected.length }} 项待办</AButton
      >
    </div>
    <p v-if="turn.warning" class="ai-tip">{{ turn.warning }}</p>
    <details v-if="turn.sources.length" class="ai-sources">
      <summary>来源与用量 · {{ turn.sources.length }} 个片段</summary>
      <template v-for="s in turn.sources" :key="s.index">
        <button v-if="s.noteId" class="ai-link" @click="emit('cite', s)">
          [{{ s.index }}] {{ s.path }} · 第 {{ s.line }} 行
        </button>
        <small v-else>[{{ s.index }}] {{ s.title }}</small>
      </template>
      <small
        >输入 {{ turn.input }} · 输出 {{ turn.output }} Token
        {{ turn.estimated ? '（估算）' : '' }} · 预估 ¥{{ turn.cost.toFixed(5) }}</small
      >
    </details>
    <div v-else class="ai-meta">
      {{ turn.input + turn.output }} Token · 预估 ¥{{ turn.cost.toFixed(5) }}
    </div>
    <div class="ai-actions" v-if="!mode">
      <button v-if="compare" @click="emit('compare')">换模型对照</button>
      <button v-if="replacements && !applied" @click="mode = 'diff'">查看改动</button>
      <button @click="copy">复制</button>
      <button v-if="!saved" @click="write">存为笔记</button>
      <button
        v-if="saved"
        @click="emit('cite', { index: 1, noteId: saved, kind: 'note', title: name, line: 1 })"
      >
        打开新笔记
      </button>
      <button v-if="saved && !posted" :disabled="busy" @click="blog">添加为博客草稿</button>
    </div>
    <div v-if="mode === 'diff'" class="ai-box">
      <strong>改动预览</strong>
      <div class="ai-answer">
        <template v-for="(part, i) in chunks" :key="i"
          ><del v-if="part.removed">{{ part.value }}</del
          ><ins v-else-if="part.added">{{ part.value }}</ins
          ><template v-else>{{ part.value }}</template></template
        >
      </div>
      <div class="ai-line">
        <AButton size="small" :disabled="busy" @click="mode = ''">取消</AButton
        ><AButton size="small" type="primary" :loading="busy" @click="apply"
          >替换选区到草稿</AButton
        >
      </div>
    </div>
    <form v-if="mode === 'save'" class="ai-box" @submit.prevent="save">
      <label>新笔记名称<input v-model="name" maxlength="160" type="text" required /></label>
      <DirectoryTreeSelect v-model:value="folder" label="AI 笔记保存目录" :folders="folders" />
      <label>核对 Markdown<textarea v-model="content" rows="6" required /></label>
      <div class="ai-line">
        <AButton :disabled="busy" @click="mode = ''">取消</AButton
        ><AButton html-type="submit" type="primary" :loading="busy">确认新建笔记</AButton>
      </div>
    </form>
    <p v-if="message" class="ai-meta" role="status">{{ message }}</p>
    <p v-if="error" class="ai-error" role="alert">{{ error }}</p>
  </article>
</template>
