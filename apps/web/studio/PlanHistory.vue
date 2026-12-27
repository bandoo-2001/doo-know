<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import type {
  StudioPlanBatch,
  StudioPlanPage,
  StudioPlanEntry,
  StudioPlanTiming,
} from '../../../shared/to-doo-studio-plans';
import { api, ApiError } from '../api';

const props = defineProps<{ scope?: string; datasetId: string; zone: string }>();
const emit = defineEmits<{
  task: [id: string];
  changed: [];
  progress: [writing: boolean, uncertain: boolean];
}>();
const batches = ref<StudioPlanBatch[]>([]);
const loading = ref(false);
const pending = ref('');
const uncertain = ref('');
const confirmBatch = ref('');
const error = ref('');
const result = ref('');
const before = ref<number>();
const active = ref('');
const busy = computed(() => !!pending.value || loading.value);
const labels: Record<StudioPlanEntry['state'], string> = {
  ready: '可撤销',
  changed: '已修改，跳过',
  deleted: '已删除，跳过',
  unavailable: '关联任务不可用，跳过',
  undone: '已撤销',
  skipped: '已跳过',
};
const clock = computed(
  () =>
    new Intl.DateTimeFormat('zh-CN', {
      timeZone: props.zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }),
);
const timing = (item: StudioPlanTiming) =>
  item.start.date + ' ' + (item.start.time || '未定时') + ' · ' + item.durationMinutes + ' 分钟';
function counts(batch: StudioPlanBatch) {
  const ready = batch.entries.filter((e) => e.state === 'ready').length;
  const undone = batch.entries.filter((e) => e.state === 'undone').length;
  return { ready, undone, skipped: batch.entries.length - ready - undone };
}
function summary(batch: StudioPlanBatch) {
  const stats = counts(batch);
  return (
    (batch.undone ? '已撤销 ' + stats.undone : '可撤销 ' + stats.ready) +
    ' 项' +
    (stats.skipped ? ' · 跳过 ' + stats.skipped + ' 项' : '')
  );
}
let seq = 0;
onBeforeUnmount(() => {
  seq++;
});
watch(
  [() => props.scope, () => props.datasetId],
  () => {
    batches.value = [];
    result.value = uncertain.value = confirmBatch.value = active.value = '';
    before.value = undefined;
    void load();
  },
  { immediate: true },
);
async function load(more = false) {
  if (pending.value) return;
  const current = ++seq;
  loading.value = true;
  error.value = '';
  confirmBatch.value = '';
  try {
    const params = new URLSearchParams({ datasetId: props.datasetId });
    if (props.scope) params.set('scope', props.scope);
    if (more && before.value) params.set('before', String(before.value));
    const page = await api<StudioPlanPage>('/api/studio/planning/history?' + params);
    if (current !== seq) return;
    batches.value = more ? [...batches.value, ...page.batches] : page.batches;
    before.value = page.before;
    if (!batches.value.some((b) => b.id === active.value))
      active.value = batches.value[0]?.id || '';
  } catch (e) {
    if (current === seq) error.value = (e as Error).message;
  } finally {
    if (current === seq) loading.value = false;
  }
}
async function undo(batch: StudioPlanBatch) {
  if (busy.value || batch.undone || (uncertain.value && uncertain.value !== batch.id)) return;
  const current = seq;
  pending.value = batch.id;
  emit('progress', true, !!uncertain.value);
  result.value = error.value = '';
  try {
    const response = await api<{ batch: StudioPlanBatch; replayed: boolean }>(
      '/api/studio/planning/undo',
      'POST',
      {
        scope: props.scope,
        datasetId: props.datasetId,
        batchId: batch.id,
        requestId: batch.undoRequestId,
      },
    );
    if (current !== seq) return;
    const index = batches.value.findIndex((b) => b.id === batch.id);
    if (index >= 0) batches.value[index] = response.batch;
    result.value = (response.replayed ? '已核对原撤销结果 · ' : '') + summary(response.batch);
    confirmBatch.value = uncertain.value = '';
    window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    emit('changed');
  } catch (e) {
    if (current !== seq) return;
    if (!(e instanceof ApiError && e.status >= 400 && e.status < 500 && !e.data.retryable)) {
      uncertain.value = batch.id;
      error.value = '撤销结果尚未确认。请使用同一请求核对，已处理时间块不会再次写入。';
    } else {
      uncertain.value = confirmBatch.value = '';
      error.value = (e as Error).message;
    }
  } finally {
    pending.value = '';
    emit('progress', false, !!uncertain.value);
  }
}
</script>
<template>
  <section class="plan-history" aria-label="排期批次">
    <div class="ui-section-heading">
      <h3>排期批次</h3>
      <button type="button" class="quiet" :disabled="busy || !!uncertain" @click="load()">
        刷新批次
      </button>
    </div>
    <p class="hint">
      仅显示本次升级后通过排期与统计写入的记录。撤销时移除新增时间块，恢复原有时间块，跳过之后改动过的内容。
    </p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="result" role="status">{{ result }}</p>
    <p v-if="loading" role="status">正在核对时间块…</p>
    <p v-else-if="!batches.length && !error">暂无排期批次。确认写入后，可在这里查看变更。</p>
    <article v-for="batch in batches" :key="batch.id" class="ui-panel history-group">
      <button
        class="batch-head"
        :aria-expanded="active === batch.id"
        :disabled="!!pending || !!uncertain"
        @click="
          active = active === batch.id ? '' : batch.id;
          confirmBatch = '';
        "
      >
        <span
          ><strong>{{ clock.format(new Date(batch.appliedAt)) }}</strong> ·
          {{ batch.entries.length }} 项</span
        >
        <span>{{ summary(batch) }} {{ active === batch.id ? '▴' : '▾' }}</span>
      </button>
      <template v-if="active === batch.id">
        <div class="batch-entry" v-for="entry in batch.entries" :key="entry.blockId">
          <div>
            <button
              class="quiet"
              :disabled="busy || !!uncertain || entry.state === 'unavailable'"
              @click="emit('task', entry.taskId)"
            >
              {{ entry.title }}
            </button>
            <small
              >{{ entry.previous ? '原计划 ' + timing(entry.previous) : '新增时间块' }} →
              {{ timing(entry) }} · {{ entry.start.timeZone }}</small
            >
          </div>
          <span :class="{ skipped: !['ready', 'undone'].includes(entry.state) }">{{
            labels[entry.state]
          }}</span>
        </div>
        <div v-if="!batch.undone && counts(batch).ready" class="batch-footer">
          <div
            v-if="confirmBatch === batch.id"
            role="group"
            aria-label="确认撤销排期"
            class="ui-toolbar"
          >
            <p>
              将核对并撤销 {{ counts(batch).ready }} 项。已改动的
              {{ counts(batch).skipped }} 项及提交前发生变化的时间块将保留。
            </p>
            <button v-if="!uncertain" :disabled="busy" @click="confirmBatch = ''">取消</button>
            <button class="accent" :disabled="busy" @click="undo(batch)">
              {{ pending ? '核对中…' : uncertain ? '核对原撤销请求' : '确认撤销' }}
            </button>
          </div>
          <button
            v-else
            class="danger"
            :disabled="busy || !!uncertain"
            @click="confirmBatch = batch.id"
          >
            撤销此批
          </button>
        </div>
      </template>
    </article>
    <button v-if="before" :disabled="busy || !!uncertain" @click="load(true)">更早的排期</button>
  </section>
</template>
<style scoped>
.plan-history .ui-section-heading h3 {
  margin: 0;
}
.history-group {
  margin: 10px 0;
}
.history-group .batch-head,
.batch-entry {
  display: flex;
  justify-content: space-between;
  gap: 6px 12px;
  flex-wrap: wrap;
  align-items: center;
  text-align: left;
}
.history-group .batch-head {
  width: 100%;
  background: var(--surface);
  border: 0;
}
.history-group .batch-head span:last-child {
  color: var(--blue);
}
.batch-entry {
  padding: 10px 0;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
}
.batch-entry > div {
  min-width: 0;
  flex: 1 1 240px;
}
.batch-entry button.quiet {
  padding: 2px 0;
  min-height: 30px;
  white-space: normal;
  overflow-wrap: anywhere;
  text-align: left;
}
.batch-entry small {
  display: block;
  color: var(--muted);
  font-size: var(--ui-caption);
}
.batch-entry .skipped {
  color: var(--ui-warning-text);
}
.batch-footer {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
}
.batch-footer .ui-toolbar {
  justify-content: flex-end;
}
.batch-footer p {
  flex: 1 0 100%;
  margin: 0;
}
@media (max-width: 640px) {
  .batch-entry button.quiet {
    min-height: 42px;
  }
  .batch-footer > button {
    width: 100%;
  }
  .batch-footer .ui-toolbar {
    width: 100%;
  }
  .batch-footer .ui-toolbar button {
    flex: 1;
  }
}
</style>
