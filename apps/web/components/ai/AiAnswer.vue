<script setup lang="ts">
import { ref, computed, onMounted, nextTick } from 'vue';
import { Button as AButton } from 'ant-design-vue';
import {
  mergeChanges,
  reviewChanges,
  publicationChecks,
  type DraftTarget,
  type PrepareInsertion,
} from './assistant-writing';
import {
  feedbackNames,
  type AnswerReview,
  type AnswerFeedback,
} from '../../../../shared/assistant-study';
import {
  aiJobs,
  type AiTurn,
  type AiThread,
  type AiCitation,
  type AiOrganization,
} from '../../../../shared/ai-contracts';
import type { CapturedText } from '../../ai';
import { api } from '../../api';
import { copyText } from '../../copy-text';
import AiProse from './AiProse.vue';
import AnswerSpeech from './AnswerSpeech.vue';
import AppendTopic from './AppendTopic.vue';
import DirectoryTreeSelect from '../DirectoryTreeSelect.vue';
import Icon from '../Icon.vue';
import OfficeCitation from './OfficeCitation.vue';
import NoteCitation from './NoteCitation.vue';
import {
  meetingSession,
  proposedTasks,
  taskLabel,
  type Proposal,
  type TrackedTask,
} from './meeting-tasks';

const props = defineProps<{
  conversation?: string;
  dirty?: boolean;
  topicEntries?: import('../../../../shared/contracts').TreeEntry[];
  summarizable?: boolean;
  thread?: AiThread;
  materials?: import('./attachment-session').PickedMaterial[];
  branchable?: boolean;
  activeNote?: string;
  insert?: PrepareInsertion;
  turn: AiTurn;
  capture?: CapturedText;
  folders: { label: string; value: string }[];
  compare: boolean;
  targetFolder: string;
}>();
const emit = defineEmits<{
  summarize: [];
  card: [];
  records: [];
  files: [];
  material: [id: string];
  topic: [value: AiThread];
  branch: [];
  plan: [];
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
  mode = ref<'diff' | 'save' | 'insert' | ''>('');
const topicOpen = ref(false);
function openTopic() {
  topicOpen.value = true;
}
async function trace(
  kind: string,
  label: string,
  requestId = crypto.randomUUID() as string,
  state = 'done',
  resource?: string,
) {
  if (!props.conversation) return;
  try {
    await api('/api/ai/activity', 'POST', {
      thread: props.conversation,
      turnId: props.turn.id,
      requestId,
      kind,
      label: label.slice(0, 300),
      state,
      resource,
    });
  } catch {
    error.value = '操作记录暂未确认，请先到目标位置核对，避免重复操作。';
  }
}
const insertionNote = ref('');
const insertion = ref<DraftTarget>();
const destination = ref<'cursor' | 'end' | number>('cursor');
function beginInsert() {
  void run(async () => {
    const id = props.activeNote;
    const target = id ? await props.insert?.(id) : undefined;
    if (!target || !id || props.activeNote !== id) throw Error('请先进入目标笔记的编辑模式。');
    insertionNote.value = id;
    insertion.value = target;
    content.value = props.turn.answer;
    destination.value = 'cursor';
    mode.value = 'insert';
  });
}
function insertDraft() {
  void run(async () => {
    if (
      insertionNote.value !== props.activeNote ||
      !content.value.trim() ||
      !(await insertion.value?.apply(content.value, destination.value))
    )
      throw Error('笔记或编辑位置已经变化，请取消并重新打开插入预览。');
    insertion.value = undefined;
    mode.value = '';
    message.value = '已插入草稿，请核对后手动保存。';
    await trace('edit', '插入笔记草稿，等待手动保存');
  });
}
const saved = ref(''),
  posted = ref(false),
  applied = ref(false);
const review = ref<AnswerReview>(
  props.turn.review ?? {
    pending: !!(props.turn.tasks.length || props.turn.proposals?.length),
    revision: 0,
  },
);
function updateReview(pending: boolean, feedback?: AnswerFeedback) {
  if (!props.conversation) return;
  void run(async () => {
    review.value = await api<AnswerReview>(
      '/api/ai/conversations/' + props.conversation + '/review',
      'PUT',
      {
        revision: review.value.revision,
        turnId: props.turn.id,
        feedback,
        pending,
      },
    );
    message.value = pending ? '已标记待核对，可从会话历史筛选。' : '已保存核对状态。';
  });
}
const name = ref(''),
  folder = ref(''),
  content = ref('');
const requests = { note: crypto.randomUUID(), blog: crypto.randomUUID() };
const bindTopic = ref(false);
const readingLink = computed(() => {
  const raw = temporaryReference.value?.location;
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!url.username && !url.password && ['http:', 'https:'].includes(url.protocol))
      return url.origin + url.pathname;
  } catch {}
  return '';
});
const proposed = ref(proposedTasks(props.turn));
const lists = ref<{ id: string; name: string }[]>([]);
const advanced = ref(false);
const ordinaryReview =
  props.turn.job === 'tasks' && !props.turn.meeting ? meetingSession(props.turn) : undefined;
function options() {
  if (advanced.value) {
    advanced.value = false;
    return;
  }
  void run(async () => {
    const state = await api<import('../../../../shared/to-doo-contracts').ToDooSnapshot>(
      '/api/to-doo/state?kind=list&limit=1000',
    );
    lists.value = state.lists
      .filter((item) => !item.deletedAt && !item.archivedAt)
      .map((item) => ({ id: item.id, name: item.name }));
    advanced.value = true;
  });
}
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
    ? reviewChanges(props.capture.text, props.turn.answer)
    : [],
);
const accepted = ref<number[]>([]);
function openDiff() {
  mode.value = 'diff';
  accepted.value = chunks.value.filter((v) => v.number && !v.guarded).map((v) => v.number);
}
const merged = computed(() => mergeChanges(chunks.value, accepted.value));
const checks = computed(() => publicationChecks(content.value));
const citations = computed(() =>
  props.turn.sources.filter(
    (s) => s.noteId || s.officeId || s.kind === 'material' || s.occurrenceId,
  ),
);
const temporaryReference = ref<AiCitation>();
const excerptPanel = ref<HTMLElement>();
const material = computed(() =>
  temporaryReference.value?.hash
    ? props.materials?.find((m) => m.hash === temporaryReference.value?.hash)
    : undefined,
);
const proposals = computed(() =>
  props.turn.proposals?.flatMap((p) => {
    const source = citations.value.find((s) => s.index === p.source && s.kind === 'note');
    return source ? [{ source, p }] : [];
  }),
);
const cited = computed(() => citations.value.filter((s) => props.turn.citations.includes(s.index)));
const office = ref<AiCitation>();
const noteReference = ref<AiCitation>();
function cite(source: AiCitation) {
  if (source.kind === 'tasks' && source.taskId && source.occurrenceId) {
    const query = new URLSearchParams({
      view: 'apps',
      app: 'to-doo',
      appSection: 'tasks',
      task: source.taskId,
      occurrence: source.occurrenceId,
    });
    window.open('/?' + query, '_blank', 'noopener,noreferrer');
    return;
  }
  if (source.kind === 'material') {
    temporaryReference.value = source;
    void nextTick(() => excerptPanel.value?.scrollIntoView({ block: 'nearest' }));
    return;
  }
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
  bindTopic.value = false;
  name.value =
    aiJobs[props.turn.job] +
    '-' +
    props.turn.created.slice(0, 10) +
    '-' +
    props.turn.id.slice(0, 5);
  folder.value = props.targetFolder;
  content.value = props.turn.answer;
  const references = props.turn.sources.filter(
    (s) =>
      (s.noteId ||
        s.officeId ||
        s.kind === 'project' ||
        s.kind === 'tasks' ||
        s.kind === 'material') &&
      (!props.turn.citations.length || props.turn.citations.includes(s.index)),
  );
  if (references.length && props.turn.job !== 'blog')
    content.value +=
      (props.turn.citations.length
        ? '\n\n## 回答引用的出处\n'
        : '\n\n## 提供的参考资料（回答未标明出处）\n') +
      references
        .map((s) =>
          !s.path
            ? '- [' +
              s.index +
              '] ' +
              [s.title, s.kind === 'material' ? s.location : '']
                .filter(Boolean)
                .join(' · ')
                .replace(/[\\`*_~\[\]<>#!&$]/g, '\\$&')
                .replace(/[\r\n]+/g, ' ') +
              (s.kind === 'material' ? ' · 临时材料' : '')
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
    await trace(
      'note',
      '新建笔记 · ' + name.value,
      review?.noteRequest || requests.note,
      'done',
      result.id,
    );
    emit('saved', result.id);
    if (bindTopic.value && props.thread && !meeting) {
      try {
        const updated = await api<AiThread>('/api/ai/conversations/' + props.thread.id, 'PUT', {
          topicNote: result.id,
          revision: props.thread.revision ?? 0,
        });
        emit('topic', updated);
        message.value = '已新建笔记并关联学习专题。';
      } catch {
        throw Error('笔记已保存。会话关联未确认，请刷新历史并在会话设置中核对。');
      }
    }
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
    await trace('blog', '已添加博客草稿 · ' + name.value, requests.blog);
    message.value = '已加入博客草稿，公开发布请在博客中核对。';
  });
}
function apply() {
  void run(async () => {
    if (
      !props.capture ||
      !accepted.value.length ||
      !merged.value.trim() ||
      !(await props.capture.replace(merged.value))
    )
      throw Error('选区、笔记或编辑模式已变化。请重新选取后生成。');
    applied.value = true;
    mode.value = '';
    message.value = '已替换到草稿，仍需手动保存。';
    await trace('edit', '采纳写作改动，等待手动保存');
    emit('applied');
  });
}
const splitting = ref<number>(),
  subtasks = ref('');
function splitTask(parent: Proposal) {
  const titles = subtasks.value
    .split(/\r?\n/)
    .map((v) => v.trim())
    .filter(Boolean);
  const first = Math.max(...proposed.value.map((v) => v.slot)) + 1;
  if (!titles.length || first + titles.length > 30 || titles.some((t) => t.length > 256)) {
    error.value = '请输入每行不超过 256 字的子任务，本轮总计最多 30 项。';
    return;
  }
  if (new Set(titles).size !== titles.length) {
    error.value = '子任务名称重复，请先核对。';
    return;
  }
  error.value = '';
  parent.checked = true;
  for (const [offset, title] of titles.entries()) {
    const slot = first + offset;
    proposed.value.push({
      slot,
      title,
      source: parent.source,
      priority: 'none',
      listId: parent.listId,
      parentSlot: parent.slot,
      checked: true,
      created: false,
      requestId: 'ai-' + props.turn.id + '-' + slot,
      match: {},
    });
  }
  splitting.value = undefined;
  subtasks.value = '';
}
function parentOf(item: Proposal) {
  return proposed.value.find((t) => t.slot === item.parentSlot);
}
function createTasks() {
  void run(async () => {
    const chosen = selected.value.slice();
    if (chosen.some((t) => !t.title.trim())) throw Error('请填写任务名称');
    if (
      chosen.some(
        (item) =>
          item.parentSlot !== undefined &&
          !parentOf(item)?.taskId &&
          !chosen.some((t) => t.slot === item.parentSlot),
      )
    )
      throw Error('请同时勾选尚未创建的父任务。');
    if (meeting) {
      let created = 0,
        duplicates = 0;
      const failures: string[] = [];
      for (const item of chosen) {
        try {
          const result = await meeting.apply(item, saved.value);
          await trace(
            'meeting',
            '会议跟进 · ' + item.title,
            item.requestId,
            result.task ? 'done' : 'skipped',
            result.task?.id,
          );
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
    const sourced = chosen.filter((item) =>
      citations.value.some((c) => c.index === item.source && c.hash && (c.noteId || c.officeId)),
    );
    if (ordinaryReview && sourced.length) {
      await ordinaryReview.review(sourced, '');
      const seen = new Set<string>();
      for (const item of sourced) {
        const source = citations.value.find((c) => c.index === item.source)!;
        const key = JSON.stringify([
          source.noteId || source.officeId,
          item.title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase(),
        ]);
        if (seen.has(key)) item.match.warning = '本轮已包含同一来源的同名待办，请修改名称或跳过。';
        seen.add(key);
      }
    }
    let added = 0;
    const failures: string[] = [];
    for (const item of chosen) {
      if (item.created || item.match.matches?.length || item.match.warning) {
        await trace(
          'task',
          item.title,
          item.requestId,
          item.created ? 'done' : 'skipped',
          item.taskId,
        );
        continue;
      }
      const parent = parentOf(item);
      if (item.parentSlot !== undefined && !parent?.taskId) {
        failures.push(item.title + ' · 父任务未创建，已跳过');
        await trace('task', item.title, item.requestId, 'skipped');
        continue;
      }
      try {
        await trace('task', item.title, item.requestId, 'check');
        const from = citations.value.find((s) => s.index === item.source);
        const result = await api('/api/to-doo/commands', 'POST', {
          action: 'create_task',
          requestId: item.requestId,
          payload: {
            title: item.title.trim(),
            listId: (parent ? parent.listId : item.listId) || null,
            ...(parent?.taskId ? { parentTaskId: parent.taskId } : {}),
            priority: item.priority || 'none',
            estimateMinutes: item.estimate ? Number(item.estimate) : null,
            ...(item.planDate
              ? {
                  plan: {
                    date: item.planDate,
                    time: null,
                    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  },
                }
              : {}),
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
        item.taskId = result.ids[0];
        await trace(
          'task',
          (parent ? '子任务 · ' : '任务 · ') + item.title,
          item.requestId,
          'done',
          item.taskId,
        );
        added++;
        window.dispatchEvent(new Event('dooknow-to-doo-changed'));
      } catch (e) {
        failures.push(item.title + ' · ' + (e instanceof Error ? e.message : '创建失败'));
      }
    }
    const skipped = chosen.length - added - failures.length;
    message.value = [
      added ? '已添加到 To Doo · ' + added + ' 项' : '',
      skipped ? '已跳过 ' + skipped + ' 项，请核对来源和已有任务。' : '',
    ]
      .filter(Boolean)
      .join(' ');
    if (added) emit('tasks');
    if (failures.length) throw Error(failures.join('\n'));
  });
}
defineExpose({
  hasUnsavedChanges: () =>
    busy.value ||
    topicOpen.value ||
    !!subtasks.value.trim() ||
    mode.value === 'save' ||
    mode.value === 'insert' ||
    proposed.value.some((item) => {
      const original = props.turn.tasks[item.slot];
      return (
        !item.created &&
        (!original ||
          item.parentSlot !== original.parentSlot ||
          item.title !== original.title ||
          item.date !== original.date ||
          !!item.estimate ||
          !!item.planDate ||
          !!item.listId ||
          (!!item.priority && item.priority !== 'none'))
      );
    }),
});
</script>
<template>
  <article class="ai-turn">
    <div class="ai-question">{{ turn.question }}</div>
    <div class="ai-line ai-attribution">
      <strong class="ai-id">{{ turn.model }}</strong
      ><span>{{ aiJobs[turn.job] }}</span>
    </div>
    <div v-if="cited.length" class="ai-ref-list" aria-label="本条回答的出处">
      <small class="ai-reference-caption">出处</small>
      <button v-for="s in cited" :key="s.index" type="button" :title="s.path" @click="cite(s)">
        <span class="ai-ref-index">[{{ s.index }}]</span><span>{{ s.title }}</span
        ><small
          >·
          {{
            s.kind === 'material'
              ? s.location ||
                materials?.find((m) => m.hash && m.hash === s.hash)?.location ||
                '临时材料'
              : s.occurrenceId
                ? '打开执行期'
                : s.cell || '第 ' + s.line + ' 行'
          }}</small
        ><Icon name="forward" :size="13" />
      </button>
    </div>
    <template v-for="s of cited.filter((x) => x.kind === 'note')" :key="'excerpt:' + s.index">
      <button type="button" class="ai-link ai-note-excerpt" @click="noteReference = s">
        核对{{ s.exactLine ? '引文' : '相关段落' }} [{{ s.index }}]
      </button>
    </template>
    <NoteCitation
      v-if="noteReference"
      :source="noteReference"
      @close="noteReference = undefined"
      @open="cite(noteReference!)"
    />
    <section v-if="temporaryReference" ref="excerptPanel" class="ai-box ai-quoted-passage">
      <div class="ai-line">
        <strong>{{ temporaryReference.title }}</strong
        ><button type="button" class="ai-link" @click="temporaryReference = undefined">
          收起材料
        </button>
      </div>
      <a
        v-if="readingLink"
        :href="readingLink"
        rel="noopener noreferrer"
        target="_blank"
        class="ai-link"
        >回到来源 · {{ readingLink }}</a
      >
      <small v-else>{{ temporaryReference.location }}</small>
      <template v-if="material">
        <img
          v-if="material.image"
          class="ai-preview-photo"
          :src="'data:image/png;base64,' + material.image"
          alt="引用图片"
        />
        <div class="ai-answer">{{ material.text }}</div>
        <button
          type="button"
          class="ai-link"
          v-if="material.fileId"
          @click="emit('material', material.fileId)"
        >
          回到附件原件
        </button>
      </template>
      <p v-else>
        本轮临时材料已移除或在其他页面打开。会话只保留来源信息，请重新选择原件。
        <button v-if="thread" type="button" class="ai-link" @click="emit('files')">
          查看会话附件
        </button>
      </p>
    </section>
    <AiProse
      v-if="!proposed.length || turn.meeting"
      :text="turn.answer"
      :references="cited"
      @reference="openReference"
    />
    <p
      v-for="source in turn.sources.filter(
        (s) => s.kind === 'project' && turn.citations.includes(s.index),
      )"
      :key="source.index"
      class="ai-meta"
    >
      [{{ source.index }}] {{ source.title }}
    </p>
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
      <button v-if="!meeting" type="button" class="ai-link" :disabled="busy" @click="options">
        {{ advanced ? '收起任务选项' : '设置清单、计划日、优先级和估时' }}
      </button>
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
        <template v-if="!meeting">
          <div v-if="!item.created && item.parentSlot !== undefined">
            <small>子任务 · 父任务为「{{ parentOf(item)?.title }}」，跟随父任务清单</small>
          </div>
          <button
            v-if="item.parentSlot === undefined && proposed.length < 30"
            type="button"
            class="ai-link"
            :disabled="busy"
            @click="
              splitting = splitting === item.slot ? undefined : item.slot;
              subtasks = '';
            "
          >
            拆分子任务
          </button>
          <div class="ai-box" v-if="splitting === item.slot">
            <label
              >每行一个子任务<textarea
                rows="3"
                v-model="subtasks"
                aria-label="子任务清单"
                placeholder="整理原文依据&#10;核对下一步安排"
              />
            </label>
            <button
              type="button"
              class="ai-link"
              :disabled="busy || !subtasks.trim()"
              @click="splitTask(item)"
            >
              加入待确认清单
            </button>
          </div>
          <div v-if="advanced && !item.created" class="ai-grid">
            <label v-if="i > 0 && !proposed.some((t) => t.parentSlot === item.slot)"
              >父任务<select v-model="item.parentSlot" :disabled="busy">
                <option :value="undefined">独立任务</option>
                <option
                  v-for="p in proposed.slice(0, i).filter((t) => t.parentSlot === undefined)"
                  :key="p.slot"
                  :value="p.slot"
                >
                  {{ p.title }}
                </option>
              </select></label
            >
            <label
              >清单<select v-model="item.listId" :disabled="busy || item.parentSlot !== undefined">
                <option :value="undefined">收集箱</option>
                <option v-for="l in lists" :key="l.id" :value="l.id">{{ l.name }}</option>
              </select></label
            >
            <label>计划日期<input v-model="item.planDate" type="date" :disabled="busy" /></label>
            <label
              >优先级<select v-model="item.priority" :disabled="busy">
                <option value="none">无</option>
                <option value="high">高</option>
                <option value="normal">中</option>
                <option value="low">低</option>
              </select></label
            >
            <label
              >估时（分钟）<input
                v-model.number="item.estimate"
                type="number"
                min="1"
                max="525600"
                :disabled="busy"
            /></label>
          </div>
          <p v-if="item.match.warning" class="ai-error">{{ item.match.warning }}</p>
          <small v-for="existing in item.match.matches" :key="existing.id"
            >同源同名，已跳过 · {{ taskLabel(existing) }}</small
          >
          <small v-if="item.match.task">已存在 · {{ taskLabel(item.match.task) }}</small>
        </template>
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
      <small>{{ turn.model }} · {{ aiJobs[turn.job] }}</small>
      <template v-for="s in turn.sources" :key="s.index">
        <button v-if="s.officeId" class="ai-link" @click="cite(s)">
          [{{ s.index }}] {{ s.title }} · {{ s.cell || '第 ' + s.line + ' 行' }}
        </button>
        <button v-else-if="s.noteId" class="ai-link" @click="cite(s)">
          [{{ s.index }}] {{ s.path }} · 第 {{ s.line }} 行
        </button>
        <button type="button" v-else-if="s.occurrenceId" class="ai-link" @click="cite(s)">
          [{{ s.index }}] {{ s.title }} · 打开执行期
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
    <div class="ai-actions ai-response-tools" v-if="!mode">
      <button v-if="summarizable" type="button" :disabled="busy" @click="emit('summarize')">
        预览研究汇总
      </button>
      <button
        v-if="conversation"
        type="button"
        title="记错题与复习"
        aria-label="记错题与复习"
        @click="emit('card')"
      >
        <Icon name="bookmark-plus" :size="16" /><span>记入复习</span>
      </button>
      <button
        v-if="thread && !turn.project"
        type="button"
        title="追加到专题"
        aria-label="追加到专题"
        @click="openTopic"
      >
        <Icon name="book" :size="16" /><span>追加到专题</span>
      </button>
      <button v-if="compare" @click="emit('compare')">换模型对照</button>
      <button v-if="replacements && !applied" @click="openDiff">查看改动</button>
      <button aria-label="复制" title="复制" @click="copy">
        <Icon name="duplicate" :size="17" />
      </button>
      <AnswerSpeech :text="turn.answer" :turn-id="conversation ? turn.id : undefined" />
      <button
        v-if="['plan', 'weekly', 'tasks'].includes(turn.job) && !turn.project"
        @click="emit('plan')"
      >
        安排已有任务
      </button>
      <button v-if="insert && activeNote" @click="beginInsert">插入草稿</button>
      <button v-if="branchable" title="从这里分支" aria-label="从这里分支" @click="emit('branch')">
        <Icon name="git-branch" :size="17" />
      </button>
      <button
        v-if="!saved"
        :disabled="!!meeting && busy"
        title="存为笔记"
        aria-label="存为笔记"
        @click="write"
      >
        <Icon name="write" :size="16" /><span>存为笔记</span>
      </button>
      <button
        v-if="saved"
        @click="emit('cite', { index: 1, noteId: saved, kind: 'note', title: name, line: 1 })"
      >
        打开新笔记
      </button>
      <button v-if="saved && !posted" :disabled="busy" @click="blog">添加为博客草稿</button>
    </div>
    <small v-if="saved && checks.length"
      >发布前请检查{{ checks.join('、') }}。此提示只覆盖常见格式，公开前还需核对原文和出处。</small
    >
    <details v-if="conversation && !mode" class="ai-sources ai-review-details">
      <summary>
        {{ review.pending ? '待核对' : '评价与核对'
        }}{{ review.feedback ? ' · ' + feedbackNames[review.feedback] : ''
        }}{{
          turn.elapsedMs !== undefined ? ' · ' + (turn.elapsedMs / 1000).toFixed(1) + ' 秒' : ''
        }}
      </summary>
      <div class="ai-actions">
        <button
          type="button"
          v-for="(label, key) in feedbackNames"
          :key="key"
          :disabled="busy"
          :aria-pressed="review.feedback === key"
          @click="updateReview(review.pending, review.feedback === key ? undefined : key)"
        >
          {{ label }}
        </button>
        <button
          type="button"
          :disabled="busy"
          @click="updateReview(!review.pending, review.feedback)"
        >
          {{ review.pending ? '标记已核对' : '标记待核对' }}
        </button>
      </div>
      <button type="button" class="ai-link" @click="emit('records')">查看操作记录</button>
      <small>仅记录你的反馈。标记已核对不会执行操作或改变任务状态。</small>
    </details>
    <AppendTopic
      v-if="topicOpen && thread"
      :entries="topicEntries || []"
      :turn="turn"
      :active="activeNote"
      :dirty="dirty"
      :thread="thread"
      @close="topicOpen = false"
      @saved="
        (id, label, request) => {
          topicOpen = false;
          message = '已追加到专题笔记';
          emit('saved', id);
          trace('topic', '追加专题 · ' + label, request, 'done', id);
        }
      "
    />
    <form v-if="mode === 'insert'" class="ai-box" @submit.prevent="insertDraft">
      <label
        >核对要插入的 Markdown<textarea
          v-model="content"
          aria-label="插入内容"
          rows="6"
          :disabled="busy"
        />
      </label>
      <label
        >插入位置<select v-model="destination" :disabled="busy" aria-label="插入位置">
          <option value="cursor">光标或选区之后</option>
          <option value="end">追加到文末</option>
          <option v-for="(item, i) in insertion?.headings" :key="item.line" :value="i">
            第 {{ item.line }} 行 · {{ item.title }} 章节末尾
          </option>
        </select></label
      >
      <small>保留原文。选中章节时，内容放在该章节所有小节之后。仍需手动保存。</small>
      <div class="ai-line">
        <button type="button" class="ai-link" :disabled="busy" @click="mode = ''">取消</button>
        <AButton type="primary" :disabled="busy || !content.trim()" html-type="submit"
          >确认插入草稿</AButton
        >
      </div>
    </form>
    <div v-if="mode === 'diff'" class="ai-box">
      <strong>改动预览 · 已选 {{ accepted.length }} 处</strong>
      <small v-if="!chunks.some((p) => p.number)">与选区内容相同。</small>
      <small v-else>未勾选的地方保留原文。涉及链接、结构或整段删除时请手动核对。</small>
      <div class="ai-answer ai-writing">
        <template v-for="(part, i) in chunks" :key="i">
          <template v-if="part.number">
            <label class="ai-check"
              ><input
                v-model="accepted"
                type="checkbox"
                :value="part.number"
                :disabled="busy"
              />采纳第 {{ part.number }} 处{{ part.guarded ? ' · 请核对格式和原文' : '' }}</label
            >
            <del v-if="part.before">{{ part.before }}</del
            ><ins v-if="part.after">{{ part.after }}</ins>
          </template>
          <template v-else>{{ part.before }}</template>
        </template>
      </div>
      <details v-if="accepted.length">
        <summary>查看采纳后的全文</summary>
        <div class="ai-answer ai-writing">{{ merged }}</div>
      </details>
      <div class="ai-line">
        <AButton size="small" :disabled="busy" @click="mode = ''">取消</AButton
        ><AButton
          size="small"
          type="primary"
          :disabled="!accepted.length || !merged.trim()"
          :loading="busy"
          @click="apply"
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
      <label v-if="thread && !meeting && !thread.topicNote" class="ai-check"
        ><input
          type="checkbox"
          v-model="bindTopic"
          :disabled="busy"
        />将新笔记作为本会话的学习专题</label
      >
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
