<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { StudyCard, Activity, SessionFile } from '../../../../shared/assistant-records';
import type { AiTurn } from '../../../../shared/ai-contracts';
import type { TreeEntry } from '../../../../shared/contracts';
import { api } from '../../api';
import type { LocalAttachment } from './attachment-reader';

const props = defineProps<{
  thread?: string;
  turn?: AiTurn;
  entries: TreeEntry[];
  files: LocalAttachment[];
  start: 'files' | 'cards' | 'activity';
  project?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  file: [file: File, page: number, remote: string];
  locate: [thread: string, seq: number, turn: string];
  practice: [question: string];
  remove: [id: string];
}>();
const dialog = ref<HTMLDialogElement>(),
  page = ref(props.start);
const error = ref(''),
  message = ref(''),
  busy = ref(false);
const cards = ref<StudyCard[]>([]),
  day = ref(''),
  filter = ref<'due' | 'all' | 'done'>('all'),
  topic = ref('');
const activities = ref<Activity[]>([]),
  more = ref(false),
  all = ref(!props.thread);
const edit = ref<StudyCard>();
const retained = ref<SessionFile[]>([]);
const url = '/api/ai/conversations/' + props.thread + '/files';
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = message.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : '请求失败';
  } finally {
    busy.value = false;
  }
}
type List = { items: StudyCard[]; day: string };
function apply(result: List) {
  cards.value = result.items;
  day.value = result.day;
}
const visible = computed(() =>
  cards.value.filter(
    (v) =>
      (!topic.value || v.topic === topic.value) &&
      (filter.value === 'all' ||
        (filter.value === 'done' ? v.mastered : !v.mastered && v.due <= day.value)),
  ),
);
const topicEntries = computed(() =>
  props.entries.filter((e) => e.id && cards.value.some((c) => c.topic === e.id)),
);
async function loadActivity(append = false) {
  const params = new URLSearchParams({ offset: String(append ? activities.value.length : 0) });
  if (!all.value && props.thread) params.set('thread', props.thread);
  const result = await api<{ items: Activity[]; more: boolean }>('/api/ai/activity?' + params);
  activities.value = append ? [...activities.value, ...result.items] : result.items;
  more.value = result.more;
}
async function load(to: typeof page.value, create = false) {
  if (busy.value) return;
  page.value = to;
  edit.value = undefined;
  await run(async () => {
    if (to === 'files') {
      retained.value = await api(url);
      return;
    }
    if (to === 'activity') {
      await loadActivity();
      return;
    }
    apply(await api<List>('/api/ai/cards'));
    if (create && props.turn && props.thread) {
      const found = cards.value.find(
        (c) => c.turnId === props.turn!.id && c.thread === props.thread,
      );
      edit.value = found
        ? { ...found }
        : {
            thread: props.thread,
            turnId: props.turn.id,
            seq: 0,
            question: props.turn.question,
            detail: '',
            revision: 0,
            mastered: false,
            due: day.value,
          };
    }
  });
}
function save(v: StudyCard, remove = false) {
  if (remove && !confirm('移除这条复习记录？保留原回答。')) return;
  void run(async () => {
    const { thread, turnId, revision, question, detail, due, mastered } = v;
    apply(
      await api<List>(
        '/api/ai/cards',
        remove ? 'DELETE' : 'POST',
        remove
          ? { thread, turnId, revision }
          : { thread, turnId, revision, question, detail, due, mastered },
      ),
    );
    edit.value = undefined;
    filter.value = 'all';
    message.value = remove ? '复习记录已移除。' : '复习记录已保存。';
  });
}
function later(v: StudyCard, days: number) {
  const date = new Date(day.value + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  save({ ...v, mastered: false, due: date.toISOString().slice(0, 10) });
}

function keep(f: LocalAttachment) {
  if (
    !confirm(
      '将完整原文件「' + f.file.name + '」暂存到当前会话 24 小时？其中可能有选区以外的内容。',
    )
  )
    return;
  void run(async () => {
    const data = new FormData();
    data.append('file', f.file);
    const item = await api<SessionFile>(url + '?page=' + f.page, 'POST', data, {
      timeoutMs: 120000,
    });
    f.remote = item.id;
    retained.value = await api(url);
    message.value = '已暂存。重复文件沿用原到期时间。';
  });
}
function restore(item: SessionFile) {
  void run(async () => {
    const file = await api<File>(url + '/' + item.id, 'GET', undefined, {
      timeoutMs: 120000,
      readStream: async (stream) => new File([await new Response(stream).blob()], item.name),
    });
    if (file.size !== item.size) throw Error('文件传输不完整，请重新读取');
    emit('file', file, item.page, item.id);
  });
}
function removeFile(item: SessionFile) {
  if (
    !confirm('清除实例暂存的原件和当前页面关联的副本？已生成的回答、其他设备已打开的副本不受影响。')
  )
    return;
  void run(async () => {
    await api(url + '/' + item.id, 'DELETE');
    retained.value = retained.value.filter((v) => v.id !== item.id);
    emit('remove', item.id);
  });
}
function close() {
  if (!busy.value && (!edit.value || confirm('放弃本次编辑？'))) emit('close');
}
onMounted(() => {
  dialog.value?.showModal();
  void load(page.value, true);
});
</script>
<template>
  <dialog ref="dialog" aria-label="学习记录" @cancel.prevent="close" @keydown.esc.stop>
    <header>
      <b>学习记录</b><button type="button" aria-label="关闭学习记录" @click="close">关闭</button>
    </header>
    <nav v-if="!edit">
      <button :disabled="busy" :aria-pressed="page === 'cards'" @click="load('cards')">
        错题与复习
      </button>
      <button
        v-if="thread && !project"
        :disabled="busy"
        :aria-pressed="page === 'files'"
        @click="load('files')"
      >
        会话附件
      </button>
      <button :disabled="busy" :aria-pressed="page === 'activity'" @click="load('activity')">
        操作记录
      </button>
    </nav>
    <main>
      <p v-if="error" class="ai-error" role="alert">
        {{ error }} <button v-if="!edit" @click="load(page)">刷新</button>
      </p>
      <small v-if="busy || message" role="status">{{ busy ? '正在处理…' : message }}</small>
      <template v-if="page === 'files'">
        <p>
          只在你确认后暂存原件，同一知识库的其他设备能在本会话打开。不会加入检索、会话归档或自动发送给模型。
        </p>
        <h4>当前页面</h4>
        <div class="row" v-for="f in files" :key="f.id">
          <span>{{ f.file.name }} · {{ Math.ceil(f.file.size / 1024) }} KB</span>
          <button :disabled="busy || retained.some((r) => r.id === f.remote)" @click="keep(f)">
            暂存 24 小时
          </button>
        </div>
        <small v-if="!files.length">可先从「图片和文件」选择原件。</small>
        <h4>实例暂存 · {{ retained.length }} / 8</h4>
        <article v-for="item in retained" :key="item.id">
          <b>{{ item.name }}</b
          ><small>
            · {{ Math.ceil(item.size / 1024) }} KB ·
            {{ new Date(item.expires).toLocaleString() }} 到期</small
          >
          <div class="row">
            <button :disabled="busy" @click="restore(item)">打开暂存文件</button
            ><button :disabled="busy" @click="removeFile(item)">提前清除</button>
          </div>
        </article>
        <p v-if="!retained.length">还没有暂存文件，已过期的文件请重新选择。</p>
      </template>
      <template v-if="page === 'cards'">
        <form v-if="edit" @submit.prevent="save(edit)">
          <label
            >复习问题<textarea rows="3" v-model.trim="edit.question" required maxlength="4000" />
          </label>
          <label
            >错因、理解和复习建议<textarea rows="5" v-model.trim="edit.detail" maxlength="6000" />
          </label>
          <label>下次复习<input type="date" v-model="edit.due" required /></label>
          <label><input type="checkbox" v-model="edit.mastered" /> 已掌握</label>
          <small
            >到期在通知中心提醒，点击可回到原会话。不创建 To Doo 任务，不修改原课程进度。</small
          >
          <div class="row">
            <button type="button" :disabled="busy" @click="edit = undefined">取消</button
            ><button :disabled="busy || !edit.question" class="primary">保存复习记录</button>
          </div>
        </form>
        <template v-else>
          <div class="row">
            <select aria-label="复习状态" v-model="filter">
              <option value="all">全部复习</option>
              <option value="due">今天待复习</option>
              <option value="done">已掌握</option>
            </select>
            <select aria-label="复习专题" v-model="topic">
              <option value="">全部专题</option>
              <option v-for="e in topicEntries" :value="e.id" :key="e.id">{{ e.path }}</option>
            </select>
          </div>
          <p v-if="!visible.length && !busy">这里还没有记录。点回答下方「记错题与复习」添加。</p>
          <article v-for="v in visible" :key="v.turnId">
            <small>{{
              v.mastered ? '已掌握' : v.due + (v.due <= day ? ' · 到期' : ' 复习')
            }}</small>
            <h4>{{ v.question }}</h4>
            <details v-if="v.detail">
              <summary>查看错因和思路</summary>
              <p>{{ v.detail }}</p>
            </details>
            <div class="row">
              <button @click="emit('locate', v.thread, v.seq, v.turnId)">回到原回答</button
              ><button @click="emit('practice', v.question)">重新自测</button>
              <button @click="edit = { ...v }">编辑</button
              ><button v-if="!v.mastered" :disabled="busy" @click="save({ ...v, mastered: true })">
                已掌握
              </button>
              <button :disabled="busy" @click="later(v, 1)">明天复习</button
              ><button :disabled="busy" @click="later(v, 7)">一周后</button
              ><button :disabled="busy" @click="save(v, true)">移除</button>
            </div>
          </article>
        </template>
      </template>
      <template v-if="page === 'activity'">
        <label v-if="thread"
          ><input type="checkbox" v-model="all" @change="run(() => loadActivity())" />
          查看本库所有会话</label
        >
        <p>记录来自回答的操作和回执。草稿仍需手动保存，任务和排期以 To Doo 的最新状态为准。</p>
        <article v-for="v in activities" :key="v.thread + v.kind + v.requestId">
          <small
            >{{ new Date(v.at).toLocaleString() }} ·
            {{
              { done: '已处理', check: '待核对', skipped: '已跳过', failed: '未完成' }[v.state]
            }}</small
          >
          <h4>{{ v.label }}</h4>
          <div class="row">
            <button @click="emit('locate', v.thread, v.seq, v.turnId)">定位操作来源</button
            ><small>请求编号 {{ v.requestId }}</small>
          </div>
        </article>
        <p v-if="!activities.length && !busy">暂时没有操作记录。</p>
        <button v-if="more" :disabled="busy" @click="run(() => loadActivity(true))">
          更多记录
        </button>
      </template>
    </main>
  </dialog>
</template>
<style scoped>
dialog {
  width: min(580px, 94vw);
  max-height: 88dvh;
  overflow: hidden;
  padding: 0;
  color: var(--text);
  background: var(--panel);
  border-radius: 16px;
  border: 1px solid var(--border);
  font: inherit;
  font-size: 14px;
}
dialog[open] {
  display: flex;
  flex-direction: column;
}
dialog::backdrop {
  background: #17203866;
}
header,
nav,
.row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
header,
nav,
main {
  padding: 12px 16px;
}
header {
  justify-content: space-between;
  font-size: 16px;
}
nav {
  border-bottom: 1px solid var(--border);
  padding-top: 0;
}
main {
  overflow: auto;
  min-height: 0;
  overflow-wrap: anywhere;
}
h4,
p,
.row {
  margin: 8px 0;
}
p {
  white-space: pre-wrap;
  line-height: 1.65;
}
article {
  padding: 12px 0;
  border-bottom: 1px solid var(--border);
}
button,
select,
input[type='date'] {
  background: var(--panel);
  border: 1px solid var(--border);
  color: inherit;
  min-height: 34px;
  border-radius: 8px;
  padding: 4px 9px;
  font: inherit;
  font-size: 13px;
  max-width: 100%;
}
button[aria-pressed='true'],
button:hover {
  color: var(--blue);
  background: var(--blue-soft);
  border-color: var(--blue);
}
.primary {
  color: white;
  background: var(--blue);
}
button:disabled {
  opacity: 0.55;
}
small {
  color: var(--muted);
}
form {
  display: grid;
  gap: 10px;
}
label {
  font-size: 13px;
}
textarea {
  width: 100%;
  resize: vertical;
  box-sizing: border-box;
}
</style>
