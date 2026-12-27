<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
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
import OfficeCitation from './OfficeCitation.vue';
import {
  meetingSession,
  proposedTasks,
  taskLabel,
  type Proposal,
  type TrackedTask,
} from './meeting-tasks';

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
const proposed = ref(proposedTasks(props.turn));
const meeting =
  props.turn.meeting && props.turn.job === 'tasks' ? meetingSession(props.turn) : undefined;
const ready = ref(!meeting);
const selected = computed(() =>
  proposed.value.filter(
    (t) =>
      !t.created &&
      t.checked &&
      !t.match.matches?.length &&
      !t.match.warning &&
      (!meeting || !!t.source || !!saved.value),
  ),
);
const unlinked = computed(() =>
  proposed.value.flatMap((item) => {
    const task = item.match.task;
    return task && !task.linked && task.status !== 'archived' ? [{ item, task }] : [];
  }),
);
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
const citations = computed(() => props.turn.sources.filter((s) => s.noteId || s.officeId));
const proposals = computed(() =>
  props.turn.proposals?.flatMap((p) => {
    const source = citations.value.find((s) => s.index === p.source && s.kind === 'note');
    return source ? [{ source, p }] : [];
  }),
);
const cited = computed(() => citations.value.filter((s) => props.turn.citations.includes(s.index)));
const formatted = computed(() => answerMarkdown(props.turn.answer, cited.value));
const office = ref<AiCitation>();
function cite(source: AiCitation) {
  if (source.officeId) {
    office.value = source;
    return;
  }
  emit('cite', source);
}
function openReference(e: MouseEvent) {
  const button =
    e.target instanceof Element ? e.target.closest<HTMLElement>('button[data-source]') : null;
  const source = cited.value.find((s) => s.index === Number(button?.dataset.source));
  if (source) cite(source);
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
async function refreshMeeting() {
  if (!meeting) return;
  ready.value = false;
  const result = await meeting.review(proposed.value, saved.value);
  if (result.minutes) {
    saved.value = result.minutes.id;
    if (!name.value) name.value = result.minutes.title;
  }
  ready.value = true;
  return result;
}
onMounted(() => {
  if (meeting)
    void run(async () => {
      await refreshMeeting();
    });
});
function taskChanged() {
  window.dispatchEvent(new Event('dooknow-to-doo-changed'));
  emit('tasks');
}
function linkTask(item: Proposal, task: TrackedTask) {
  if (
    !meeting ||
    !confirm(
      '跟进已有任务「' +
        taskLabel(task) +
        '」？' +
        (saved.value ? '将追加会议纪要关联。' : '保存纪要后可继续关联。') +
        '保留已有名称、日期、状态和其他关联。',
    )
  )
    return;
  void run(async () => {
    await meeting.apply(item, saved.value, task);
    taskChanged();
    message.value = saved.value
      ? '已关联已有任务与会议纪要'
      : '已选用已有任务，保存纪要时会追加关联。';
  });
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
  const references = props.turn.sources.filter(
    (s) => s.noteId || s.officeId || s.kind === 'project' || s.kind === 'tasks',
  );
  if (references.length && props.turn.job !== 'blog')
    content.value +=
      '\n\n## 参考笔记\n' +
      references
        .map((s) =>
          !s.path
            ? '- [' + s.index + '] ' + s.title
            : '- [' +
              s.index +
              '] [[' +
              s.path?.replace(/\.md$/i, '') +
              ']] · ' +
              (s.location ? s.location + ' · ' : '') +
              (s.cell || '第 ' + s.line + ' 行'),
        )
        .join('\n');
  mode.value = 'save';
}
function save() {
  void run(async () => {
    const fileName = name.value.trim().replace(/\.md$/i, '') + '.md';
    if (fileName === '.md' || /[\\/]/.test(fileName)) throw Error('请输入有效的文件名');
    const noteInput = { folderPath: folder.value, fileName, content: content.value };
    // Keep exactly the tasks and revisions visible at approval time. A second
    // tab may have created another task, or already saved this turn's note.
    const approved = unlinked.value.slice();
    const review = meeting ? await refreshMeeting() : undefined;
    if (review?.minutes)
      throw Error('此会议已保存纪要，当前编辑没有覆盖已有笔记。请复制需要保留的文字再核对。');
    const result = await api('/api/notes', 'POST', {
      requestId: review?.noteRequest || requests.note,
      ...noteInput,
    });
    saved.value = result.id;
    mode.value = '';
    message.value = '已新建笔记';
    emit('saved', result.id);
    if (meeting && approved.length) {
      const failures: string[] = [];
      for (const { item, task } of approved) {
        try {
          await meeting.apply(item, result.id, task);
        } catch (e) {
          failures.push(task.title + ' · ' + (e instanceof Error ? e.message : String(e)));
        }
      }
      taskChanged();
      if (failures.length)
        throw Error('纪要已保存。以下任务尚未关联，请刷新后逐条补关联。\n' + failures.join('\n'));
      message.value = '已新建笔记并关联 ' + approved.length + ' 项待办';
    }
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
    if (meeting) {
      let created = 0,
        duplicates = 0;
      const failures: string[] = [];
      for (const item of chosen) {
        try {
          const result = await meeting.apply(item, saved.value);
          if (result.task) created++;
          else duplicates++;
        } catch (e) {
          failures.push(item.title + ' · ' + (e instanceof Error ? e.message : String(e)));
        }
      }
      if (created) taskChanged();
      message.value = [
        created
          ? '已跟进 ' +
            created +
            ' 项待办' +
            (saved.value
              ? unlinked.value.length
                ? '，请核对尚未关联纪要的任务。'
                : '，可在会议纪要中查看进展。'
              : '，保存纪要时会追加关联。')
          : '',
        duplicates ? duplicates + ' 项有同来源同名任务，请核对后选择。' : '',
      ].join(' ');
      if (failures.length) throw Error(failures.join('\n'));
      return;
    }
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
defineExpose({
  hasUnsavedChanges: () =>
    busy.value ||
    mode.value === 'save' ||
    proposed.value.some((item) => {
      const original = props.turn.tasks[item.slot];
      return !item.created && (item.title !== original.title || item.date !== original.date);
    }),
});
</script>
<template>
  <article class="ai-turn">
    <div class="ai-question">{{ turn.question }}</div>
    <div class="ai-line">
      <strong class="ai-id"><Icon name="sparkles" :size="16" />{{ turn.model }}</strong
      ><span>{{ aiJobs[turn.job] }}</span>
    </div>
    <div
      v-if="!proposed.length || turn.meeting"
      class="ai-answer ai-markdown"
      v-html="formatted"
      @click="openReference"
    ></div>
    <p
      v-for="source in turn.sources.filter(
        (s) => s.kind === 'project' && turn.citations.includes(s.index),
      )"
      :key="source.index"
      class="ai-meta"
    >
      [{{ source.index }}] {{ source.title }}
    </p>
    <div v-if="cited.length" class="ai-ref-list">
      <button v-for="s in cited" :key="s.index" type="button" :title="s.path" @click="cite(s)">
        <Icon name="file" :size="14" /><span>{{ s.title }}</span
        ><small>[{{ s.index }}] {{ s.cell || '第 ' + s.line + ' 行' }}</small
        ><Icon name="forward" :size="13" />
      </button>
    </div>
    <OfficeCitation
      v-if="office"
      :source="office"
      @open="(s) => emit('cite', s)"
      @close="office = undefined"
    />
    <details v-for="{ source, p } in proposals" :key="source.index" class="ai-sources">
      <summary>采纳建议 · {{ source.title }}</summary>
      <p>将标题属性设为「{{ p.title }}」，合并标签，保留原来的正文和文件名。</p>
      <div class="ai-actions">
        <button @click="emit('cite', source)">定位原文</button>
        <button @click="emit('organize', source, p)">应用到当前笔记草稿</button>
        <button v-if="p.folder" @click="emit('move', source, p.folder)">核对移动目录</button>
      </div>
    </details>
    <div v-if="meeting" class="ai-line">
      <small>{{
        saved
          ? '已保存会议纪要。可从笔记的关联任务查看进展。'
          : '可先保存纪要，也可先确认任务。保存时会补上双方的关联。'
      }}</small>
      <button
        class="ai-link"
        :disabled="busy"
        @click="
          run(async () => {
            await refreshMeeting();
          })
        "
      >
        刷新会议关联
      </button>
    </div>
    <div v-if="proposed.length" class="ai-drafts">
      <div v-for="(item, i) in proposed" :key="i">
        <label class="ai-check"
          ><input
            v-model="item.checked"
            type="checkbox"
            :disabled="
              busy || item.created || !!item.match.matches?.length || !!item.match.warning
            " /><input
            v-model="item.title"
            type="text"
            maxlength="256"
            :aria-label="'任务名称 ' + (i + 1)"
            :disabled="busy || item.created"
            @input="item.match = {}"
        /></label>
        <div class="ai-line">
          <input
            v-model="item.date"
            type="date"
            :aria-label="'截止日期 ' + (i + 1)"
            :disabled="busy || item.created"
          /><small v-if="item.created">{{ meeting ? '已跟进' : '已添加' }}</small
          ><small v-else-if="item.source">来源 [{{ item.source }}]</small>
        </div>
        <template v-if="meeting">
          <small v-if="!item.source && !saved"
            >未标明原文，请先存为笔记，以新纪要作为任务来源。</small
          >
          <p v-if="item.match.warning" class="ai-error" role="alert">{{ item.match.warning }}</p>
          <div v-if="item.match.task" class="ai-line">
            <small>{{ taskLabel(item.match.task) }}</small>
            <small v-if="item.match.task.linked">已关联纪要</small>
            <button
              v-else-if="saved && item.match.task.status !== 'archived'"
              class="ai-link"
              :disabled="busy || !ready"
              @click="linkTask(item, item.match.task)"
            >
              补关联纪要
            </button>
          </div>
          <div v-else-if="item.match.matches?.length">
            <p class="ai-tip">
              同一来源已有 {{ item.match.total }} 项同名任务，未重复创建。
              请核对日期和状态，选择已有任务或修改名称区分新事项。
              {{ (item.match.total || 0) > 10 ? '仅显示最近 10 项。' : '' }}
            </p>
            <div v-for="task in item.match.matches" :key="task.id" class="ai-line">
              <small>{{ taskLabel(task) }}</small>
              <button
                v-if="task.status !== 'archived'"
                class="ai-link"
                :disabled="busy || !ready"
                @click="linkTask(item, task)"
              >
                使用已有任务
              </button>
            </div>
          </div>
        </template>
      </div>
      <AButton
        v-if="selected.length"
        type="primary"
        :loading="busy"
        :disabled="!ready"
        @click="createTasks"
        >确认创建 {{ selected.length }} 项待办</AButton
      >
    </div>
    <p v-if="turn.warning" class="ai-tip">{{ turn.warning }}</p>
    <details v-if="turn.sources.length" class="ai-sources">
      <summary>来源与用量 · {{ turn.sources.length }} 个片段</summary>
      <template v-for="s in turn.sources" :key="s.index">
        <button v-if="s.officeId" class="ai-link" @click="cite(s)">
          [{{ s.index }}] {{ s.title }} · {{ s.cell || '第 ' + s.line + ' 行' }}
        </button>
        <button v-else-if="s.noteId" class="ai-link" @click="cite(s)">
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
      <button v-if="!saved" :disabled="!!meeting && busy" @click="write">存为笔记</button>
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
      <label
        >新笔记名称<input v-model="name" :disabled="busy" maxlength="160" type="text" required
      /></label>
      <DirectoryTreeSelect
        v-model:value="folder"
        :disabled="busy"
        label="AI 笔记保存目录"
        :folders="folders"
      />
      <label>核对 Markdown<textarea v-model="content" :disabled="busy" rows="6" required /></label>
      <p v-if="meeting && unlinked.length" class="ai-tip">
        确认新建笔记后，也会向已跟进的 {{ unlinked.length }} 项任务追加纪要关联，保留已有内容。
      </p>
      <div class="ai-line">
        <AButton :disabled="busy" @click="mode = ''">取消</AButton
        ><AButton html-type="submit" type="primary" :loading="busy">确认新建笔记</AButton>
      </div>
    </form>
    <p v-if="message" class="ai-meta" role="status">{{ message }}</p>
    <p v-if="error" class="ai-error" role="alert">{{ error }}</p>
  </article>
</template>
