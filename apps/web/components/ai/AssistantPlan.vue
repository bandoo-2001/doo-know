<script setup lang="ts">
import { computed, ref, shallowRef, onMounted, onBeforeUnmount } from 'vue';
import type { ToDooSnapshot, ToDooPlan } from '../../../../shared/to-doo-contracts';
import type { StudioPlanBatch, StudioPlanPage } from '../../../../shared/to-doo-studio-plans';
import { api, ApiError } from '../../api';
import {
  planningRows,
  parseTime,
  formatTime,
  schedule,
  validDay,
  type PlanningProblem,
} from '../../studio/planning';
import { completeTaskPages } from '../../studio/task-pages';
import { toDooLocalDate } from '../../to-doo-workbench';
const props = defineProps<{ initial?: string[] }>();
const emit = defineEmits<{
  close: [];
  action: [kind: string, label: string, id: string, state: string];
}>();
const dialog = ref<HTMLDialogElement>(),
  snapshot = shallowRef<ToDooSnapshot>(),
  scope = ref('');
const day = ref(''),
  from = ref('09:00'),
  until = ref('18:00'),
  query = ref(''),
  ids = ref<string[]>([]);
const pending = ref(false),
  message = ref(''),
  error = ref(''),
  receiptId = ref(''),
  uncertain = ref(false);
const preview = ref<ToDooPlan>(),
  batch = ref<StudioPlanBatch>(),
  skipped = ref<PlanningProblem[]>([]);
let requestId = '',
  receivedAt = 0,
  alive = true;
const candidates = computed(() =>
  snapshot.value ? planningRows(snapshot.value).filter((r) => r.ready && !r.blocks.length) : [],
);
const visible = computed(() =>
  candidates.value
    .filter(
      (r) =>
        r.title.toLowerCase().includes(query.value.toLowerCase().trim()) ||
        ids.value.includes(r.o.id),
    )
    .sort((a, b) => Number(ids.value.includes(b.o.id)) - Number(ids.value.includes(a.o.id))),
);
const chosen = computed(() => candidates.value.filter((r) => ids.value.includes(r.o.id)));
const missing = computed(() => chosen.value.filter((r) => !r.estimate));
const total = computed(() => chosen.value.reduce((n, r) => n + (r.estimate || 0), 0));
function close() {
  if (pending.value) return;
  if (uncertain.value && !confirm('本次结果还未核实，之后需要在 To Doo 排期批次中核对。继续关闭？'))
    return;
  emit('close');
}
async function run(fn: () => Promise<void>) {
  if (pending.value) return;
  pending.value = true;
  error.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作未完成';
  } finally {
    pending.value = false;
  }
}
function load() {
  void run(async () => {
    const binding = await api<{ scope: string }>('/api/studio/revision');
    const first = await api<ToDooSnapshot>(
      '/api/to-doo/state?kinds=list,task,occurrence,timeBlock,calendarEvent&limit=1000',
    );
    receivedAt = Date.now();
    const data = await completeTaskPages(first, (url) => api<ToDooSnapshot>(url), {
      isCurrent: () => alive,
    });
    if (!alive) return;
    if (data.page.truncated) throw Error('日程未完整读取，请到 To Doo 核对');
    snapshot.value = data;
    scope.value = binding.scope;
    day.value = toDooLocalDate(new Date(data.now), data.settings.timeZone);
    ids.value = candidates.value.filter((r) => props.initial?.includes(r.o.id)).map((r) => r.o.id);
    query.value = '';
    skipped.value = [];
    preview.value = undefined;
    message.value =
      props.initial?.length && props.initial.length !== ids.value.length
        ? '部分执行期已排期、不可用或不满足条件，请重新核对。'
        : '';
  });
}
function identity() {
  return {
    scope: scope.value,
    datasetId: snapshot.value!.datasetId,
    version: snapshot.value!.version,
  };
}
function prepare() {
  void run(async () => {
    const data = snapshot.value!;
    if (!validDay(day.value) || day.value < data.page.from || day.value > data.page.to)
      throw Error('所选日期超出已核对的日历范围');
    if (!chosen.value.length || missing.value.length || ids.value.length > 96)
      throw Error('请勾选已填写预计时长的任务，最多 96 项。');
    const allowed = new Set(ids.value);
    const result = schedule(data, {
      day: day.value,
      from: parseTime(from.value),
      until: parseTime(until.value),
      occurrenceIds: allowed,
      includeFollowers: true,
      allowLate: false,
      now: Date.parse(data.now) + Date.now() - receivedAt,
    });
    skipped.value = result.skipped;
    if (!result.changes.length) throw Error('没有可用安排，请核对时间和任务依赖。');
    const { preview: next } = await api<{ preview: ToDooPlan }>(
      '/api/studio/planning/preview',
      'POST',
      { ...identity(), requestId: crypto.randomUUID(), changes: result.changes },
    );
    if (
      next.changes.length !== result.changes.length ||
      next.changes.some((c) => !allowed.has(c.occurrenceId) || c.blockId)
    )
      throw Error('建议超出选定任务范围，请刷新');
    preview.value = next;
    requestId = crypto.randomUUID();
  });
}
async function lookup() {
  const data = snapshot.value!;
  const params = new URLSearchParams({ scope: scope.value, datasetId: data.datasetId });
  const { batches } = await api<StudioPlanPage>('/api/studio/planning/history?' + params);
  const found = batches.find((b) => b.id === receiptId.value);
  if (!found) throw Error('最近批次里尚未查到这次操作，请先在 To Doo 核对，避免重复写入。');
  batch.value = found;
  emit(
    'action',
    found.undone ? 'undo' : 'plan',
    found.undone ? '已撤销排期' : '已核对新增时间块 · ' + found.entries.length + ' 项',
    found.id,
    'done',
  );
  uncertain.value = false;
  message.value = found.undone ? '本次撤销已核对。' : '已核对排期批次。';
}
function apply() {
  if (
    !preview.value ||
    receiptId.value ||
    preview.value.conflicts.length ||
    !confirm('仅为预览列出的任务新增时间块，确定写入 To Doo？')
  )
    return;
  void run(async () => {
    try {
      const result = await api<{ batchId: string }>('/api/studio/planning/apply', 'POST', {
        ...identity(),
        requestId,
        plan: preview.value,
      });
      if (result.batchId !== requestId) throw Error('回执标识不符');
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && !e.data.retryable) throw e;
      uncertain.value = true;
    }
    receiptId.value = requestId;
    emit(
      'action',
      'plan',
      '排期批次 · ' + (preview.value?.changes.length ?? 0) + ' 项',
      requestId,
      uncertain.value ? 'check' : 'done',
    );
    message.value = uncertain.value ? '写入结果待核实。' : '已写入 To Doo。';
    window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    await lookup();
  });
}
function undo() {
  const target = batch.value;
  if (
    !target ||
    target.undone ||
    uncertain.value ||
    !confirm('撤销此批次中仍可恢复的时间块？已手工修改的记录将保留。')
  )
    return;
  void run(async () => {
    try {
      const result = await api<{ batch: StudioPlanBatch }>('/api/studio/planning/undo', 'POST', {
        scope: scope.value,
        datasetId: snapshot.value!.datasetId,
        batchId: target.id,
        requestId: target.undoRequestId,
      });
      batch.value = result.batch;
      emit(
        'action',
        'undo',
        '撤销排期 · ' + result.batch.entries.filter((i) => i.state === 'undone').length + ' 项',
        target.id,
        'done',
      );
      message.value =
        '已撤销 ' +
        result.batch.entries.filter((i) => i.state === 'undone').length +
        ' 项，其他记录保持原状。';
      window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    } catch (e) {
      uncertain.value = true;
      throw e;
    }
  });
}
onMounted(() => {
  dialog.value?.showModal();
  load();
});
onBeforeUnmount(() => {
  alive = false;
  dialog.value?.close();
});
defineExpose({ busy: pending, uncertain });
</script>
<template>
  <dialog ref="dialog" aria-label="安排已有任务" @cancel.prevent="close" @keydown.esc.stop>
    <header>
      <b>安排已有任务</b><button type="button" :disabled="pending" @click="close">关闭</button>
    </header>
    <small>仅在本地核对忙闲，不发给模型。保留截止日期、已排任务和其他执行期。</small>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="pending" role="status">正在核对…</p>
    <template v-if="snapshot && !preview">
      <fieldset :disabled="pending">
        <div class="plan-range">
          <label
            >计划日期<input
              type="date"
              v-model="day"
              :min="snapshot.page.from"
              :max="snapshot.page.to"
          /></label>
          <label>开始<input type="time" v-model="from" /></label
          ><label>结束<input type="time" v-model="until" /></label>
        </div>
        <input
          type="search"
          v-model="query"
          aria-label="筛选待排任务"
          placeholder="按名称筛选，保留已选项"
        />
        <div class="candidates">
          <label v-for="r in visible.slice(0, 120)" :key="r.o.id"
            ><input type="checkbox" v-model="ids" :value="r.o.id" />
            <span
              >{{ r.title
              }}<small v-if="r.o.scheduledDate || r.o.due?.date">
                · {{ r.o.scheduledDate || r.o.due?.date }}</small
              ></span
            >
            <small>{{ r.estimate ? r.estimate + ' 分钟' : '未估时' }}</small></label
          >
          <p v-if="!visible.length">没有匹配的未排任务。</p>
        </div>
        <small v-if="visible.length > 120">已显示前 120 条，可按任务名称缩小范围。</small>
        <small v-if="missing.length">请先在 To Doo 补齐预计时长，或取消勾选未估时的任务。</small>
        <div class="foot">
          <span>已选 {{ ids.length }} 项 · {{ total }} 分钟</span>
          <button
            type="button"
            class="primary"
            :disabled="!ids.length || !!missing.length"
            @click="prepare"
          >
            预览排期
          </button>
        </div>
      </fieldset>
    </template>
    <template v-if="preview && snapshot">
      <h3>{{ day }} · {{ snapshot.settings.timeZone }}</h3>
      <small
        >按截止时间、优先级与前置任务安排，避开现有日程。新增
        {{ preview.changes.length }} 个时间块，不新建任务。</small
      >
      <p v-for="c in preview.changes" :key="c.occurrenceId">
        <b>{{ c.start.time }}–{{ formatTime(parseTime(c.start.time!) + c.durationMinutes) }}</b>
        {{ chosen.find((r) => r.o.id === c.occurrenceId)?.title }} · {{ c.durationMinutes }} 分钟
      </p>
      <p v-for="problem of preview.conflicts" :key="problem" role="alert">{{ problem }}</p>
      <div class="foot" v-if="!receiptId">
        <button
          type="button"
          :disabled="pending"
          @click="
            preview = undefined;
            skipped = [];
          "
        >
          返回调整
        </button>
        <button
          type="button"
          class="primary"
          :disabled="pending || !!preview.conflicts.length"
          @click="apply"
        >
          确认写入时间块
        </button>
      </div>
      <div v-else class="foot">
        <button type="button" :disabled="pending" @click="run(lookup)">核对本次结果</button>
        <button
          type="button"
          v-if="batch && !batch.undone"
          :disabled="pending || uncertain"
          @click="undo"
        >
          撤销本次排期
        </button>
      </div>
    </template>
    <p v-for="p in skipped" :key="p.id">未安排 · {{ p.title }}（{{ p.reason }}）</p>
    <button v-if="error && !receiptId" type="button" :disabled="pending" @click="load">
      刷新任务与日历
    </button>
  </dialog>
</template>
<style scoped>
dialog {
  width: min(600px, 96vw);
  max-height: 90dvh;
  overflow: auto;
  padding: 20px;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 15px;
  font: inherit;
}
dialog::backdrop {
  background: #10182470;
}
header,
.foot,
.candidates label,
.plan-range {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
header,
.foot {
  padding-block: 9px;
}
fieldset {
  padding: 0;
  margin: 12px 0;
  border: none;
}
.plan-range label {
  flex: 1 1 105px;
}
button,
input:not([type='checkbox']) {
  display: block;
  width: 100%;
  min-height: 36px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  padding: 6px 9px;
  font: inherit;
}
input[type='search'] {
  margin: 10px 0;
}
button {
  width: auto;
}
.primary {
  background: var(--blue);
  color: var(--on-accent, #fff);
}
.candidates {
  overflow: auto;
  max-height: 36dvh;
}
.candidates label {
  padding: 9px 0;
  border-bottom: 1px solid var(--border);
  flex-wrap: nowrap;
}
.candidates span {
  flex: 1;
  overflow-wrap: anywhere;
}
.candidates input {
  width: 17px;
  height: 17px;
  accent-color: var(--blue);
}
dialog p,
dialog h3 {
  margin: 9px 0;
}
[role='alert'] {
  color: var(--ui-danger-text);
}
</style>
