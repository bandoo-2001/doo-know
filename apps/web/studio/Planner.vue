<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import {
  TO_DOO_COLLECTIONS,
  type ToDooSnapshot,
  type ToDooPlan,
  type ToDooDateTime,
  type ToDooScheduleChange,
} from '../../../shared/to-doo-contracts';
import type { Studio } from '../../../shared/studio';
import { toDooDateTimeMillis, toDooLocalDate } from '../to-doo-workbench';
import {
  calendarBusy,
  dayOffset,
  formatTime,
  habitInsight,
  parseTime,
  planningRows,
  projectWorkload,
  schedule,
  validDay,
  workload,
  type PlanningProblem,
  type PlanningRow,
} from './planning';
import { api, ApiError } from '../api';
import { uuid } from './mini';
import { completeTaskPages, missingTaskPages } from './task-pages';
import PlanHistory from './PlanHistory.vue';
import { pageMemory } from './page-memory';

const props = defineProps<{
  todo: ToDooSnapshot;
  today: string;
  initialDate?: string;
  initialList?: string;
  projects?: Studio['projects'];
  scope?: string;
}>();
const emit = defineEmits<{ task: [id: string]; refresh: [] }>();
const data = shallowRef(props.todo);
const initialDay =
  props.initialDate && validDay(props.initialDate) ? props.initialDate : props.today;
const planningScopes = { matched: '当前匹配', checked: '已勾选', group: '整个清单' };
const planScope = ref<keyof typeof planningScopes>('matched');
const checked = ref<string[]>([]);
const previewLabel = ref('');
const date = ref(initialDay),
  selected = ref(''),
  dragged = ref(''),
  error = ref(''),
  message = ref(''),
  busy = ref(false),
  preview = ref<ToDooPlan>(),
  applyId = ref(''),
  issues = ref<PlanningProblem[]>([]),
  uncertain = ref(false),
  from = ref('09:00'),
  until = ref('18:00'),
  allowLate = ref(false),
  group = ref(props.initialList ? 'list:' + props.initialList : ''),
  query = ref(''),
  rowLimit = ref(50),
  habitLimit = ref(8),
  candidateLimit = ref(30);
const prefs = computed(() => (props.scope ? 'dooknow.planner.v1:' + props.scope : undefined));
const zone = computed(() => data.value.settings.timeZone);
const historyOpen = ref(false);
const historyChanged = ref(false);
const undoBusy = ref(false);
const undoUncertain = ref(false);
const lastBatch = pageMemory(props.scope, 'last-plan', props.todo.datasetId);
const written = ref(Number(lastBatch.read()) || 0);
lastBatch.write();
function toggleHistory() {
  if (busy.value || undoBusy.value || uncertain.value) return;
  if (undoUncertain.value && !confirm('撤销结果尚未核对。先刷新日历，随后返回批次核对结果？'))
    return;
  if (historyOpen.value && (historyChanged.value || undoUncertain.value)) {
    emit('refresh');
    return;
  }
  historyOpen.value = !historyOpen.value;
  written.value = 0;
}
let disposed = false;
let receivedAt = Date.now();
function serverNow() {
  const server = Date.parse(data.value.now);
  return Number.isFinite(server) ? server + Math.max(0, Date.now() - receivedAt) : Date.now();
}
onBeforeUnmount(() => {
  disposed = true;
});
watch(
  () => props.todo,
  (current) => {
    data.value = current;
    receivedAt = Date.now();
    uncertain.value = false;
    resetPreview();
    selected.value = '';
    checked.value = [];
    planScope.value = 'matched';
    if (
      group.value.startsWith('list:') &&
      group.value !== 'list:inbox' &&
      !current.lists.some((l) => group.value === 'list:' + l.id) &&
      !current.collectionPages?.list?.truncated
    )
      group.value = '';
    changes.value = undefined;
  },
);
function requestLeave() {
  if (busy.value || undoBusy.value) return false;
  if (undoUncertain.value)
    return confirm('排期撤销结果尚未确认。下次打开排期批次可继续核对，仍然离开吗？');
  return (
    !uncertain.value || confirm('上次排期结果尚未核对。离开后请刷新日历查看结果，确认后再安排。')
  );
}
defineExpose({
  requestLeave,
  hasUnsavedChanges: () => busy.value || uncertain.value || undoBusy.value || undoUncertain.value,
});
watch(
  prefs,
  (key) => {
    from.value = '09:00';
    until.value = '18:00';
    if (!key) return;
    try {
      const settings = JSON.parse(localStorage.getItem(key) || 'null');
      if (settings && parseTime(settings.from) < parseTime(settings.until)) {
        from.value = settings.from;
        until.value = settings.until;
      }
    } catch {
      /* Retain the default hours when device storage is unavailable. */
    }
  },
  { immediate: true },
);
function saveHours() {
  if (!prefs.value || !(parseTime(from.value) < parseTime(until.value))) return;
  try {
    localStorage.setItem(prefs.value, JSON.stringify({ from: from.value, until: until.value }));
    message.value = '此设备已记住工作时段';
  } catch {
    error.value = '无法保存工作时段，本次更改仍可使用';
  }
}
function resetPreview() {
  if (uncertain.value) return;
  preview.value = undefined;
  applyId.value = '';
  issues.value = [];
  message.value = '';
  error.value = '';
}
watch([date, from, until, allowLate, group], () => {
  resetPreview();
  selected.value = '';
  rowLimit.value = 50;
});
watch([query, group], () => {
  resetPreview();
  candidateLimit.value = 30;
  rowLimit.value = 50;
  selected.value = '';
  dragged.value = '';
});
watch(group, () => {
  checked.value = [];
  planScope.value = 'matched';
});
watch([planScope, checked], () => resetPreview(), { deep: true });
const pagingKinds: (keyof typeof TO_DOO_COLLECTIONS)[] = [
  'task',
  'occurrence',
  'timeBlock',
  'calendarEvent',
  'focusSession',
  'habit',
  'habitEntry',
  'list',
];
const incomplete = computed(
  () =>
    missingTaskPages(data.value, pagingKinds).length > 0 ||
    (!data.value.collectionPages && data.value.page.truncated),
);
async function loadRemaining() {
  if (busy.value || uncertain.value) return;
  busy.value = true;
  resetPreview();
  const current = data.value;
  const isCurrent = () => !disposed && data.value === current;
  try {
    const next = await completeTaskPages(current, (url) => api<ToDooSnapshot>(url), {
      kinds: pagingKinds,
      isCurrent,
      progress: (loaded, total) => {
        message.value = '正在补全统计所需记录 ' + loaded + ' / ' + total;
      },
    });
    if (isCurrent()) {
      data.value = next;
      message.value = '已载入排期和统计所需记录';
    }
  } catch (e) {
    if (isCurrent()) {
      message.value = '';
      error.value = (e as Error).message;
    }
  } finally {
    busy.value = false;
  }
}
const eligibleDays = computed(
  () =>
    validDay(date.value) && date.value >= data.value.page.from && date.value <= data.value.page.to,
);
const validHours = computed(() => parseTime(from.value) < parseTime(until.value));
const canPlan = computed(
  () =>
    !incomplete.value && eligibleDays.value && validHours.value && !busy.value && !uncertain.value,
);
const periods = computed(() => planningRows(data.value));
const byId = computed(() => new Map(periods.value.map((p) => [p.o.id, p])));
const scopeTasks = computed(() => {
  const [kind, id] = group.value.split(':');
  if (kind === 'project') return new Set(props.projects?.find((p) => p.id === id)?.tasks || []);
  if (kind === 'list')
    return new Set(data.value.tasks.filter((t) => (t.listId || 'inbox') === id).map((t) => t.id));
  return undefined;
});
const visible = computed(() =>
  periods.value.filter((p) => !scopeTasks.value || scopeTasks.value.has(p.task.id)),
);
const filtered = computed(() =>
  visible.value.filter((p) => p.title.toLowerCase().includes(query.value.trim().toLowerCase())),
);
const candidates = computed(() => filtered.value.filter((p) => p.ready));
const groupCandidates = computed(() => visible.value.filter((p) => p.ready));
const selection = computed(() => {
  const ids = new Set(checked.value);
  return groupCandidates.value.filter((p) => ids.has(p.o.id));
});
const selectionHidden = computed(() => {
  const matches = new Set(candidates.value.map((p) => p.o.id));
  return selection.value.filter((p) => !matches.has(p.o.id));
});
const forPreview = computed(() =>
  planScope.value === 'checked'
    ? selection.value
    : planScope.value === 'group'
      ? groupCandidates.value
      : candidates.value,
);
function keepVisible() {
  const hidden = new Set(selectionHidden.value.map((p) => p.o.id));
  checked.value = checked.value.filter((id) => !hidden.has(id));
}
const linkedChanges = computed(() => {
  const arranged = new Set(preview.value?.changes.map((c) => c.occurrenceId));
  return (preview.value?.changes || []).flatMap((c) => {
    const row = byId.value.get(c.occurrenceId);
    return (row?.predecessors || [])
      .filter((p) => p.occurrenceId && arranged.has(p.occurrenceId))
      .map((p) => p.title + ' → ' + row?.title);
  });
});
const summary = computed(() => workload(visible.value));
const projects = computed(() => projectWorkload(periods.value, props.projects || []));
// Browsing the chart should not change the date of an unconfirmed plan.
const chartStart = ref(initialDay);
const scale = ref<'day' | 'week'>('day');
const ganttBox = ref<HTMLElement>();
const expanded = ref('');
const columns = computed(() => {
  if (!validDay(chartStart.value)) return [];
  const span = scale.value === 'week' ? 7 : 1;
  return Array.from({ length: 14 / span }, (_, i) => ({
    first: dayOffset(chartStart.value, i * span),
    last: dayOffset(chartStart.value, (i + 1) * span - 1),
  }));
});
const chartEnd = computed(() => columns.value.at(-1)?.last);
const canShift = (offset: number) => {
  if (!validDay(chartStart.value)) return false;
  const target = dayOffset(chartStart.value, offset);
  return validDay(target) && target >= data.value.page.from && target <= data.value.page.to;
};
function browse(start: string) {
  if (!validDay(start)) return;
  chartStart.value = start;
  void nextTick(() => {
    if (ganttBox.value) ganttBox.value.scrollLeft = 0;
  });
}
watch(date, browse);
watch(scale, () => browse(chartStart.value));
watch([query, group], () => {
  expanded.value = '';
});
function related(p: PlanningRow) {
  return [
    ...p.predecessors.map((link) => ({
      id: link.taskId,
      key: 'before:' + link.taskId,
      disabled: !link.occurrenceId,
      text: '前置 · ' + link.title + (link.lag ? ' +' + link.lag + ' 分钟' : ''),
    })),
    ...p.after.map((link) => ({
      id: link.id,
      key: 'after:' + link.id,
      disabled: false,
      text: '后置 · ' + link.title,
    })),
  ];
}
const gantt = computed(() =>
  filtered.value.filter((p) => !['skipped', 'cancelled'].includes(p.o.status)),
);
const reserved = computed(() => (eligibleDays.value ? calendarBusy(data.value, date.value) : []));
const clock = computed(
  () =>
    new Intl.DateTimeFormat('en-GB', {
      timeZone: zone.value,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
);
const hours = computed(() => {
  const times = [];
  for (let t = parseTime(from.value); t < parseTime(until.value); t += 60) times.push(t);
  return times;
});
const habits = computed(() =>
  data.value.habits.slice(0, habitLimit.value).map((h) => {
    const day = toDooLocalDate(new Date(data.value.now), h.timeZone);
    return habitInsight(h, data.value.habitEntries, day);
  }),
);
function reason(r: PlanningRow) {
  if (r.cycle) return '依赖循环';
  if (r.o.status === 'blocked') return r.o.blockedReason || '受阻';
  if (!r.ready) return '';
  if (r.predecessors.some((p) => !p.occurrenceId)) return '前置周期待核对';
  if (r.predecessors.some((p) => p.finish === null)) return '等待前置任务';
  return '';
}
function selectTask(id: string) {
  resetPreview();
  selected.value = selected.value === id ? '' : id;
}
function beginDrag(event: DragEvent, id: string) {
  if (!canPlan.value) {
    event.preventDefault();
    return;
  }
  dragged.value = id;
  selected.value = id;
  resetPreview();
  event.dataTransfer?.setData('text/plain', id);
}
function drop(time: number) {
  if (!dragged.value || !candidates.value.some((r) => r.o.id === dragged.value)) return;
  const id = dragged.value;
  dragged.value = '';
  void prepare(time, id);
}
function details(c: ToDooScheduleChange) {
  const row = byId.value.get(c.occurrenceId);
  const late =
    row && row.deadline < toDooDateTimeMillis(c.start, zone.value) + c.durationMinutes * 60000;
  return {
    title: row?.title || '任务',
    late,
    previous: row?.editableBlock?.start.date,
    end: clock.value.format(toDooDateTimeMillis(c.start, zone.value) + c.durationMinutes * 60000),
  };
}
async function prepare(start: number, id?: string) {
  if (!canPlan.value) return;
  resetPreview();
  const snapshot = data.value;
  const ids = new Set(id ? [id] : forPreview.value.map((p) => p.o.id));
  if (!ids.size || (id && !candidates.value.some((p) => p.o.id === id))) return;
  previewLabel.value = id
    ? '手动安排 · 1 项'
    : planningScopes[planScope.value] + ' · ' + ids.size + ' 项';
  const result = schedule(snapshot, {
    day: date.value,
    from: start,
    until: parseTime(until.value),
    only: id,
    taskIds: scopeTasks.value,
    occurrenceIds: ids,
    includeFollowers: !id,
    allowLate: allowLate.value,
    now: serverNow(),
  });
  issues.value = result.skipped;
  if (!result.changes.length) {
    error.value = '未找到可用安排，请检查前置任务、截止时间和工作时段。';
    return;
  }
  busy.value = true;
  try {
    const response = await api<{ preview: ToDooPlan }>('/api/studio/planning/preview', 'POST', {
      scope: props.scope,
      requestId: uuid(),
      datasetId: data.value.datasetId,
      version: data.value.version,
      changes: result.changes,
    });
    if (disposed || data.value !== snapshot) return;
    if (response.preview.changes.some((c) => !ids.has(c.occurrenceId)))
      throw Error('预览包含范围外的任务，请重新核对。');
    preview.value = response.preview;
    applyId.value = uuid();
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
function reviewUnknown() {
  if (busy.value || !uncertain.value || !confirm('将刷新日历核对上次排期，不会再次写入。')) return;
  uncertain.value = false;
  resetPreview();
  emit('refresh');
}
async function apply() {
  if (!preview.value || busy.value || preview.value.conflicts.length) return;
  const accepted = preview.value;
  busy.value = true;
  error.value = '';
  try {
    await api('/api/studio/planning/apply', 'POST', {
      scope: props.scope,
      requestId: applyId.value,
      datasetId: data.value.datasetId,
      version: data.value.version,
      plan: accepted,
    });
    lastBatch.write(String(accepted.changes.length));
    uncertain.value = false;
    preview.value = undefined;
    if (!disposed) {
      window.dispatchEvent(new Event('dooknow-to-doo-changed'));
      emit('refresh');
    }
  } catch (e) {
    uncertain.value = !(
      e instanceof ApiError &&
      e.status >= 400 &&
      e.status < 500 &&
      !e.data.retryable
    );
    error.value = uncertain.value
      ? '结果待核对。请重试同一请求，或刷新查看日历。'
      : (e as Error).message;
  } finally {
    busy.value = false;
  }
}

type Change = {
  title: string;
  direction: 'pull' | 'push' | 'review' | 'link';
  reason: string;
  token: string;
  local?: ToDooDateTime;
  remote?: ToDooDateTime;
  localTitle?: string;
  remoteTitle?: string;
  localEnd?: ToDooDateTime | null;
  remoteEnd?: ToDooDateTime | null;
  localDescription?: string;
  remoteDescription?: string;
  destination: string;
  rebind?: boolean;
};
const changes = ref<Change[]>(),
  calendarError = ref(''),
  provider = ref<'caldav' | 'google'>('caldav');
watch(provider, () => {
  changes.value = undefined;
  calendarError.value = '';
});
function calendarTime(value?: ToDooDateTime | null) {
  return value
    ? [
        value.date,
        value.time || '全天',
        value.timeMode === 'floating' ? '浮动时间' : value.timeZone,
      ].join(' ')
    : '—';
}
async function sync(item?: Change) {
  if (busy.value || uncertain.value) return;
  if (item) {
    const action =
      item.direction === 'link'
        ? '仅登记同步关系，不修改日程正文。'
        : item.direction === 'pull'
          ? '将所选远端日程写入本地。'
          : '将标题、时间和说明写入这个日历。';
    if (
      !confirm(
        [
          item.rebind ? '授权账户可能已变更。请先确认重新绑定的日历。' : '',
          item.destination,
          '「' + item.title + '」',
          action,
        ]
          .filter(Boolean)
          .join('\n'),
      )
    )
      return;
  }
  calendarError.value = '';
  busy.value = true;
  try {
    if (item) {
      await api(
        '/api/studio/calendar/apply',
        'POST',
        { token: item.token, source: provider.value },
        { timeoutMs: 30000 },
      );
      if (!disposed) {
        changes.value = changes.value?.filter((entry) => entry.token !== item.token);
        emit('refresh');
      }
      return;
    }
    changes.value = undefined;
    changes.value = await api<Change[]>(
      '/api/studio/calendar/preview',
      'POST',
      { source: provider.value },
      { timeoutMs: 20000 },
    );
  } catch (e) {
    if (item) changes.value = undefined;
    calendarError.value = (e as Error).message;
  } finally {
    busy.value = false;
  }
}
</script>
<template>
  <div class="ui-toolbar batch-navigation">
    <span v-if="written" role="status"
      >已写入 {{ written }} 项安排，可在排期批次中核对或撤销。</span
    >
    <button
      type="button"
      :disabled="busy || undoBusy || uncertain"
      :aria-expanded="historyOpen"
      @click="toggleHistory"
    >
      {{ historyOpen ? '返回排期' : '排期批次' }}
    </button>
  </div>
  <PlanHistory
    v-if="historyOpen"
    :dataset-id="data.datasetId"
    :scope="scope"
    :zone="zone"
    @task="(id) => emit('task', id)"
    @changed="historyChanged = true"
    @progress="
      (writing, pending) => {
        undoBusy = writing;
        undoUncertain = pending;
      }
    "
  />
  <section class="studio-planning" v-show="!historyOpen">
    <div class="plan-setup">
      <section class="ui-panel">
        <div class="ui-section-heading">
          <h3>工作时段</h3>
          <span class="hint">{{ zone }}</span>
        </div>
        <div class="plan-period">
          <label class="plan-date"
            >计划日期
            <input
              type="date"
              aria-label="计划日期"
              v-model="date"
              :disabled="busy || uncertain"
              :min="todo.page.from"
              :max="todo.page.to"
          /></label>
          <label
            >开始
            <input type="time" aria-label="工作开始" v-model="from" :disabled="busy || uncertain"
          /></label>
          <label
            >结束
            <input type="time" aria-label="工作结束" v-model="until" :disabled="busy || uncertain"
          /></label>
        </div>
        <button
          class="quiet remember"
          v-if="scope"
          :disabled="busy || !validHours"
          @click="saveHours"
        >
          记住时段
        </button>
        <p v-if="!eligibleDays" role="alert">
          请选择 {{ todo.page.from }} 至 {{ todo.page.to }} 内的日期。
        </p>
        <p v-if="!validHours" role="alert">结束时间需晚于开始时间。</p>
      </section>
      <section class="ui-panel">
        <h3>排期建议</h3>
        <div class="plan-choices">
          <select aria-label="排期与统计范围" v-model="group" :disabled="busy || uncertain">
            <option value="">全部已载入任务</option>
            <option v-for="p in projects" :key="p.id" :value="'project:' + p.id">
              项目 · {{ p.name }}
            </option>
            <option value="list:inbox">收集箱</option>
            <option
              v-for="l in data.lists.filter((l) => l.id !== 'inbox')"
              :key="l.id"
              :value="'list:' + l.id"
            >
              清单 · {{ l.name }}
            </option>
          </select>
          <input
            type="search"
            v-model="query"
            aria-label="筛选显示的任务"
            placeholder="筛选显示的任务"
            :disabled="busy || uncertain"
          />
          <div class="plan-target" role="group" aria-label="智能排期范围">
            <button
              v-for="(label, key) in planningScopes"
              :key="key"
              :aria-pressed="planScope === key"
              :disabled="busy || uncertain"
              @click="planScope = key"
            >
              {{ label }}
              <span>{{
                key === 'matched'
                  ? candidates.length
                  : key === 'checked'
                    ? selection.length
                    : groupCandidates.length
              }}</span>
            </button>
          </div>
          <label
            ><input
              type="checkbox"
              v-model="allowLate"
              :disabled="busy || uncertain"
            />允许排在截止后</label
          >
          <button
            class="accent"
            :disabled="!canPlan || !forPreview.length"
            @click="prepare(parseTime(from))"
          >
            预览智能排期
          </button>
        </div>
        <p class="hint" role="status">
          本次排期 · {{ planningScopes[planScope] }} {{ forPreview.length }} 项。
          {{
            planScope === 'group'
              ? '包含搜索未匹配的任务。'
              : planScope === 'checked'
                ? '在下方勾选任务。'
                : '按搜索结果排期。'
          }}
          未排入的前置任务不会自动加入。
        </p>
        <details v-if="planScope === 'checked' && selectionHidden.length">
          <summary>含 {{ selectionHidden.length }} 项当前未显示的勾选任务</summary>
          <p v-for="item in selectionHidden" :key="item.o.id">
            {{ item.title }} {{ item.cycleDate }}
          </p>
          <button :disabled="busy || uncertain" @click="keepVisible">只保留当前匹配项</button>
        </details>
      </section>
    </div>
    <p v-if="incomplete" role="status">
      本页统计只包含已载入记录，完整载入后可排期。<button :disabled="busy" @click="loadRemaining">
        载入其余记录
      </button>
    </p>

    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <section class="ui-panel plan-manual">
      <div class="ui-section-heading">
        <h3>待排期 · {{ candidates.length }}</h3>
        <span v-if="selected" class="hint">手动安排 · {{ byId.get(selected)?.title }}</span>
      </div>
      <div v-if="candidates.length" class="ui-toolbar plan-candidates">
        <div class="plan-candidate" v-for="p in candidates.slice(0, candidateLimit)" :key="p.o.id">
          <label>
            <input
              type="checkbox"
              v-model="checked"
              :value="p.o.id"
              :disabled="busy || uncertain"
              :aria-label="'勾选 ' + p.title + (p.cycleDate ? ' ' + p.cycleDate : '')"
              @change="planScope = 'checked'"
            />
          </label>
          <button
            :draggable="canPlan"
            :disabled="!canPlan"
            @dragstart="beginDrag($event, p.o.id)"
            @dragend="dragged = ''"
            :aria-pressed="selected === p.o.id"
            @click="selectTask(p.o.id)"
          >
            {{ p.title }} ·
            {{
              p.estimate || p.editableBlock?.durationMinutes || data.settings.defaultDurationMinutes
            }}
            分钟
            <small v-if="p.cycleDate">{{ p.cycleDate }}</small>
            <small v-if="reason(p)">{{ reason(p) }}</small>
          </button>
        </div>
        <button v-if="candidateLimit < candidates.length" @click="candidateLimit += 30">
          查看更多任务
        </button>
      </div>
      <p v-if="candidates.length" class="hint">
        勾选后可批量预览。点任务名再选时间，或拖到时段，仅安排这一项。冲突时按 15 分钟顺延。
      </p>
      <p v-else class="hint">当前范围暂无待排期任务。</p>
      <div v-if="candidates.length" class="plan-slots" role="group" aria-label="选择起始时间">
        <button
          v-for="t in hours"
          :key="t"
          :disabled="!canPlan || !selected"
          @dragover.prevent
          @drop.prevent="drop(t)"
          @click="prepare(t, selected)"
        >
          {{ formatTime(t) }}
        </button>
      </div>
      <details v-if="reserved.length">
        <summary>当日占用 · {{ reserved.length }} 段</summary>
        <p v-for="item in reserved" :key="item.id">
          {{ item.allDay ? '全天' : clock.format(item.start) + ' – ' + clock.format(item.end) }} ·
          {{ item.title }}
        </p>
      </details>
    </section>
    <section v-if="preview" class="tile plan-preview">
      <h3>待确认安排 · {{ preview.changes.length }} 项</h3>
      <p class="hint">排期范围 · {{ previewLabel }}</p>
      <div v-if="linkedChanges.length" class="plan-links">
        <strong>按前置关系联动安排</strong>
        <p v-for="(link, i) in linkedChanges" :key="i">{{ link }}</p>
      </div>
      <p v-for="change in preview.changes" :key="change.occurrenceId">
        {{ change.start.date }} {{ change.start.time }} · {{ details(change).title }} ·
        {{ change.durationMinutes }} 分钟，至 {{ details(change).end }}
        <small v-if="details(change).previous"
          >原计划 {{ details(change).previous }}（未定时）</small
        >
        <span v-if="details(change).late">超过截止时间</span>
      </p>
      <p v-for="issue in preview.conflicts" :key="issue" role="alert">{{ issue }}</p>
      <div class="line">
        <button class="accent" :disabled="busy || !!preview.conflicts.length" @click="apply">
          {{ uncertain ? '核对原请求' : '确认写入' }}
        </button>
        <button v-if="uncertain" :disabled="busy" @click="reviewUnknown">刷新核对日历</button>
        <button v-else :disabled="busy" @click="resetPreview">取消</button>
      </div>
    </section>
    <details v-if="issues.length">
      <summary>本次未排入 · {{ issues.length }} 项</summary>
      <p v-for="issue in issues" :key="issue.id">{{ issue.title }} · {{ issue.reason }}</p>
    </details>

    <section class="ui-panel plan-report">
      <div class="ui-section-heading">
        <h3>两周甘特图与工作量</h3>
        <div class="ui-toolbar chart-toggle" role="group" aria-label="甘特图时间刻度">
          <button :aria-pressed="scale === 'day'" @click="scale = 'day'">按日</button>
          <button :aria-pressed="scale === 'week'" @click="scale = 'week'">按周</button>
        </div>
      </div>
      <div class="metrics">
        <div>
          <span>已完成</span><strong>{{ summary.completed }} / {{ summary.count }}</strong>
        </div>
        <div>
          <span>预计用时</span><strong>{{ summary.estimate }} 分钟</strong>
        </div>
        <div>
          <span>已排时间</span><strong>{{ summary.planned }} 分钟</strong>
        </div>
        <div>
          <span>实际用时</span><strong>{{ summary.actual }} 分钟</strong>
        </div>
      </div>
      <div class="ui-section-heading chart-controls">
        <strong>{{ chartStart }} 至 {{ chartEnd }}</strong>
        <div class="ui-toolbar" role="group" aria-label="浏览甘特图">
          <button
            aria-label="甘特图前一周"
            title="前一周"
            :disabled="!canShift(-7)"
            @click="browse(dayOffset(chartStart, -7))"
          >
            ‹
          </button>
          <button @click="browse(today)">回到今天</button>
          <button
            aria-label="甘特图后一周"
            title="后一周"
            :disabled="!canShift(7)"
            @click="browse(dayOffset(chartStart, 7))"
          >
            ›
          </button>
        </div>
      </div>
      <p class="hint chart-key">
        <span>◆ 截止日</span><span class="key-plan">计划</span><span class="key-done">已完成</span>
        <span class="chart-swipe" v-if="scale === 'day'">横滑查看日期</span>
      </p>
      <p v-if="!gantt.length">当前筛选没有可显示的任务。</p>
      <div
        class="overflow chart-scroll"
        ref="ganttBox"
        tabindex="0"
        role="region"
        aria-label="甘特图，可横向滚动"
      >
        <table class="gantt" :class="{ weekly: scale === 'week' }">
          <thead>
            <tr>
              <th scope="col" class="task-cell">任务</th>
              <th scope="col" class="rel-cell">前后置关系</th>
              <th scope="col" class="time-cell">预计 / 实际</th>
              <th
                v-for="d in columns"
                :key="d.first"
                class="date-cell"
                :class="{ current: d.first <= today && d.last >= today }"
                scope="col"
                :title="d.first === d.last ? d.first : d.first + ' 至 ' + d.last"
              >
                {{ d.first.slice(5)
                }}<span v-if="d.last !== d.first">至 {{ d.last.slice(5) }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <template v-for="p in gantt.slice(0, rowLimit)" :key="p.o.id">
              <tr>
                <td class="task-cell">
                  <button class="task-title" @click="emit('task', p.task.id)">{{ p.title }}</button>
                  <small v-if="p.o.status === 'done'">已完成</small>
                  <small v-else-if="reason(p)">{{ reason(p) }}</small>
                  <small v-if="p.cycleDate">本期 {{ p.cycleDate }}</small>
                  <small v-if="p.due">截止 {{ p.due }}</small>
                  <button
                    class="row-toggle"
                    :aria-expanded="expanded === p.o.id"
                    :aria-label="'任务详情 · ' + p.title"
                    @click="expanded = expanded === p.o.id ? '' : p.o.id"
                  >
                    {{ expanded === p.o.id ? '收起' : '详情' }}
                    <span aria-hidden="true">{{ expanded === p.o.id ? '⌃' : '⌄' }}</span>
                  </button>
                </td>
                <td class="rel-cell">
                  <button
                    v-for="link in related(p)"
                    :key="link.key"
                    class="link"
                    :disabled="link.disabled"
                    @click="emit('task', link.id)"
                  >
                    {{ link.text }}
                  </button>
                  <span v-if="!p.after.length && !p.predecessors.length">—</span>
                </td>
                <td class="time-cell">{{ p.estimate ?? '—' }} / {{ Math.round(p.actual) }}</td>
                <td
                  v-for="d in columns"
                  :key="d.first"
                  class="date-cell"
                  :class="{
                    occupied: p.start && p.end && p.start <= d.last && p.end >= d.first,
                    complete: p.o.status === 'done',
                    current: d.first <= today && d.last >= today,
                  }"
                >
                  <span v-if="p.due && p.due >= d.first && p.due <= d.last" :title="'截止 ' + p.due"
                    >◆</span
                  >
                </td>
              </tr>
              <tr v-if="expanded === p.o.id" class="extra-row">
                <td :colspan="columns.length + 3">
                  <div class="extra-content">
                    <strong>{{ p.title }}</strong>
                    <p>
                      预计 {{ p.estimate == null ? '未设置' : p.estimate + ' 分钟' }} · 实际
                      {{ Math.round(p.actual) }} 分钟 · 已排 {{ p.planned }} 分钟
                    </p>
                    <button
                      v-for="link in related(p)"
                      :key="link.key"
                      class="link"
                      :disabled="link.disabled"
                      @click="emit('task', link.id)"
                    >
                      {{ link.text }}
                    </button>
                    <p v-if="!p.after.length && !p.predecessors.length">没有前后置关系</p>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <button v-if="gantt.length > rowLimit" @click="rowLimit += 50">继续显示任务</button>
      <p class="hint">
        统计所选范围的任务实例，不含已跳过和取消的任务。色条表示计划至截止日，实际时间取已完成的专注记录。
      </p>
      <p>
        {{ summary.unestimated }} 项未估时。已完成且有估时的 {{ summary.comparable }} 项合计偏差
        {{ summary.variance > 0 ? '+' : '' }}{{ summary.variance }} 分钟。
      </p>
      <details v-if="projects.length">
        <summary>各项目工作量</summary>
        <p>同一项任务可出现在多个关联项目中。</p>
        <div class="overflow">
          <table>
            <thead>
              <tr>
                <th>项目</th>
                <th>已完成</th>
                <th>预计分钟</th>
                <th>实际分钟</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="p in projects" :key="p.id">
                <td>{{ p.name }}</td>
                <td>{{ p.completed }} / {{ p.count }}</td>
                <td>{{ p.estimate }}</td>
                <td>{{ p.actual }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </section>

    <details>
      <summary>外部日历 · CalDAV 与 Google Calendar</summary>
      <div class="line">
        <label
          >同步服务
          <select v-model="provider" :disabled="busy || uncertain">
            <option value="caldav">CalDAV</option>
            <option value="google">Google Calendar</option>
          </select></label
        >
      </div>
      <p>
        核对每项标题、说明和时间后单独确认。重复日程、订阅、删除和双端冲突保留在原日历，不会自动覆盖。
      </p>
      <button :disabled="busy || uncertain" @click="sync()">检查远端变化</button>
      <p v-if="calendarError" role="alert">{{ calendarError }}</p>
      <p v-if="changes?.[0]">{{ changes[0].destination }}</p>
      <p v-if="changes?.[0]?.rebind" role="alert">
        授权已更新，请核对目标后重新绑定。相同内容仅登记关系，双端差异需人工核对。
      </p>
      <p v-if="changes && !changes.length">没有待处理的日程</p>
      <details v-for="c in changes" :key="c.token">
        <summary>{{ c.title }} · {{ c.reason }}</summary>
        <p v-if="c.local">
          本地 · {{ c.localTitle }} · {{ calendarTime(c.local) }} – {{ calendarTime(c.localEnd) }}
        </p>
        <p v-if="c.localDescription">{{ c.localDescription }}</p>
        <p v-if="c.remote">
          远端 · {{ c.remoteTitle }} · {{ calendarTime(c.remote) }} –
          {{ calendarTime(c.remoteEnd) }}
        </p>
        <p v-if="c.remoteDescription">{{ c.remoteDescription }}</p>
        <button v-if="c.direction !== 'review'" :disabled="busy || uncertain" @click="sync(c)">
          {{
            c.direction === 'link'
              ? '登记同步关系'
              : c.direction === 'pull'
                ? '接收日程'
                : '发送日程'
          }}
        </button>
      </details>
    </details>
    <section v-for="h in habits" :key="h.id" class="tile">
      <h3>{{ h.name }} · 近 28 天</h3>
      <div class="heat" :aria-label="h.name + ' 打卡热力图'">
        <span
          v-for="day in h.trend.days"
          :key="day.date"
          :title="
            day.date +
            ' · ' +
            (day.paused ? '暂停' : day.skipped ? '已跳过' : day.amount + day.unit)
          "
          :class="{
            hit: day.recorded,
            scheduled: day.scheduled,
            skipped: day.skipped,
            paused: day.paused,
          }"
        />
      </div>
      <p>
        截至 {{ h.date }} 连续记录 {{ h.recordedStreak }} 天，近一周 {{ h.recent }} 天，比上周变化
        {{ h.change }} 天。
      </p>
      <p>
        本期完成 {{ h.summary.amount }} / {{ h.summary.target }} {{ h.remainingUnit }}。
        <span v-if="!h.streak.truncated">连续达标 {{ h.streak.current }} {{ h.unit }}。</span>
        <span v-else>记录跨度较长，连续达标周期待核对。</span>
      </p>
      <p v-if="h.targetImpossible">本期剩余可打卡天数不足，建议调整计划。</p>
      <p v-else-if="h.estimate !== null">
        按过去 {{ h.sampleDays }} 个计划日的平均值，本期预计完成 {{ h.estimate }}
        {{ h.remainingUnit }}，{{ h.estimate >= h.summary.target ? '有望达标' : '低于目标' }}。
      </p>
      <p v-else-if="h.summary.status === 'pending'">缺少可比较的计划日记录，暂不预测。</p>
      <p v-if="h.streak.estimated || h.trend.estimated">部分历史按现有规则估算。</p>
    </section>
    <button v-if="data.habits.length > habitLimit" @click="habitLimit += 8">显示更多习惯</button>
  </section>
</template>
<style scoped>
.batch-navigation {
  margin-bottom: var(--ui-gap);
  justify-content: flex-end;
  color: var(--ui-success-text);
  font-size: 14px;
}
.batch-navigation span {
  flex: 1 1 210px;
}
.studio-planning {
  container: planning / inline-size;
  min-width: 0;
}
.studio-planning h3 {
  margin: 0;
}
.plan-setup {
  display: grid;
  grid-template-columns: minmax(355px, 0.9fr) minmax(0, 1.2fr);
  gap: var(--ui-gap);
}
.plan-setup .ui-panel:first-child {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.plan-setup .ui-section-heading {
  width: 100%;
}
.plan-period,
.plan-choices {
  display: grid;
  grid-template-columns: 1.12fr 1fr 1fr;
  gap: 8px;
  margin-top: var(--ui-gap);
  width: 100%;
  align-items: end;
}
.plan-period label {
  font-size: var(--ui-caption);
  color: var(--muted);
}
.plan-period label input:not([type='checkbox']) {
  margin-top: 4px;
  display: block;
  width: 100%;
  font-size: 14px;
  padding-inline: 6px;
  color: var(--text);
}
.studio-planning .remember {
  align-self: flex-end;
  margin-top: auto;
  padding-block: 3px;
}
.plan-choices {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: center;
}
.plan-choices .accent {
  justify-self: end;
}
.plan-target {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
}
.plan-target button {
  font-size: 14px;
  padding-inline: 3px;
}
.plan-target span {
  font-variant-numeric: tabular-nums;
  display: inline-block;
}
.plan-candidate {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
}
.plan-candidate label {
  display: grid;
  place-items: center;
  min-height: var(--ui-control);
  min-width: 36px;
  cursor: pointer;
}
.plan-links {
  border-left: 3px solid var(--blue);
  background: var(--blue-soft);
  padding: var(--ui-gap);
}
.studio-planning .plan-choices input,
.studio-planning .plan-choices select {
  min-width: 0;
}
.plan-manual,
.plan-report {
  margin-top: var(--ui-gap);
}
.plan-candidates {
  max-height: 200px;
  overflow-y: auto;
  margin-block: var(--ui-gap);
}
.plan-candidates button {
  max-width: min(100%, 340px);
  text-align: left;
  overflow-wrap: anywhere;
}
.plan-slots {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(65px, 100%), 1fr));
  gap: 6px;
  margin-top: 8px;
}
.studio-planning .plan-slots button {
  padding-inline: 4px;
  font-variant-numeric: tabular-nums;
}
.studio-planning .plan-slots button:disabled {
  opacity: 1;
  color: var(--muted);
  background: var(--surface);
}
.studio-planning .plan-manual details {
  border: 0;
  background: transparent;
  padding: 0;
  margin: 10px 0 0;
}
.plan-manual summary {
  font-size: var(--ui-body);
  color: var(--blue);
}
.studio-planning .plan-preview {
  border-color: var(--blue);
}
.studio-planning .plan-preview p {
  color: var(--text);
}
.studio-planning .plan-preview p[role='alert'] {
  color: var(--ui-danger-text);
}
.chart-toggle {
  gap: 0;
}
.chart-toggle button:first-child {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.chart-toggle button:last-child {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
}
.plan-report .chart-key {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--ui-caption);
  margin-block: 8px;
}
.chart-key span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.chart-key .chart-swipe {
  display: none;
  margin-left: auto;
  color: var(--blue);
}
.key-plan::before,
.key-done::before {
  content: '';
  width: 14px;
  height: 8px;
  border-radius: 4px;
  background: var(--blue);
}
.key-done::before {
  background: var(--ui-success-text);
}
.chart-controls {
  font-variant-numeric: tabular-nums;
  gap: 6px;
}
.chart-controls .ui-toolbar button {
  min-width: var(--ui-control);
}
.chart-scroll {
  border: 1px solid var(--border);
  border-radius: var(--ui-radius);
  scrollbar-width: thin;
  scroll-padding-left: 150px;
}
.chart-scroll:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}
.studio-planning .gantt {
  border-spacing: 0;
  border-collapse: separate;
  isolation: isolate;
}
.studio-planning .gantt .date-cell {
  min-width: 46px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-size: 12px;
  padding-inline: 4px;
}
.studio-planning .gantt.weekly .date-cell {
  min-width: 60px;
}
.weekly thead .date-cell span {
  display: block;
}
.studio-planning .gantt .task-cell {
  position: sticky;
  left: 0;
  width: 182px;
  min-width: 156px;
  max-width: 220px;
  z-index: 1;
  padding: 5px 8px;
  box-shadow: 1px 0 var(--border);
}
.gantt tbody .task-cell {
  background: var(--panel);
}
.gantt .task-cell .task-title,
.studio-planning .link,
.gantt .task-cell .row-toggle {
  text-align: left;
  display: block;
  padding: 2px 0;
  color: var(--blue);
  border: none;
  background: none;
  overflow-wrap: anywhere;
}
.gantt .task-cell .task-title {
  min-height: 30px;
  font-size: 14px;
}
.gantt .task-cell .row-toggle {
  display: none;
  min-height: 32px;
  font-size: 13px;
  color: var(--muted);
}
.gantt small {
  display: block;
  color: var(--muted);
}
.gantt .time-cell {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.gantt .rel-cell {
  width: 135px;
  max-width: 170px;
}
.studio-planning .link {
  font-size: 13px;
}
.studio-planning .gantt th.current {
  color: var(--blue);
  background: var(--blue-soft);
}
.gantt td.date-cell {
  position: relative;
  border-left: 1px solid color-mix(in srgb, var(--border) 65%, transparent);
}
.gantt td.current {
  background: color-mix(in srgb, var(--blue) 4%, var(--panel));
}
.gantt td.occupied::before {
  content: '';
  position: absolute;
  inset: calc(50% - 6px) 0 auto;
  height: 12px;
  background: color-mix(in srgb, var(--blue) 42%, var(--panel));
}
.gantt td.occupied.complete::before {
  background: color-mix(in srgb, var(--ui-success-text) 50%, var(--panel));
}
.gantt .date-cell > span {
  position: relative;
}
.gantt .extra-row {
  display: none;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--ui-gap);
  margin-block: var(--ui-pad);
}
.metrics > div {
  border-left: 2px solid var(--border);
  padding-inline: 12px;
  overflow-wrap: anywhere;
  min-width: 0;
}
.metrics > div:first-child {
  border-color: var(--blue);
}
.metrics span,
.metrics strong {
  display: block;
}
.metrics span {
  color: var(--muted);
  font-size: var(--ui-caption);
}
.metrics strong {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}
@container planning (max-width:1040px) {
  .gantt .rel-cell,
  .gantt .time-cell {
    display: none;
  }
  .gantt .task-cell .row-toggle {
    display: block;
  }
  .gantt .extra-row {
    display: table-row;
  }
  .studio-planning .gantt .extra-row td {
    max-width: none;
    padding: 0;
    background: var(--surface);
  }
  .gantt .extra-content {
    position: sticky;
    left: 0;
    box-sizing: border-box;
    max-width: calc(100cqi - var(--ui-pad) * 2 - 4px);
    padding: var(--ui-pad);
    overflow-wrap: anywhere;
  }
  .chart-key .chart-swipe {
    display: inline-flex;
  }
}
@container planning (max-width:810px) {
  .plan-setup {
    grid-template-columns: minmax(0, 1fr);
  }
  .plan-setup .ui-panel:first-child {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    align-items: end;
  }
  .plan-setup .ui-section-heading,
  .plan-setup [role='alert'] {
    grid-column: 1/-1;
  }
  .plan-period {
    margin-top: 0;
  }
  .plan-setup .remember {
    grid-column: 2;
  }
}
@container planning (max-width:540px) {
  .plan-setup .ui-panel:first-child {
    display: flex;
    align-items: stretch;
    position: relative;
    gap: 0;
  }
  .plan-setup .ui-panel:first-child .hint {
    margin-right: 98px;
  }
  .plan-period {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .plan-period .plan-date {
    grid-column: 1/-1;
  }
  .plan-period label {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 6px;
    align-items: center;
  }
  .plan-period label input:not([type='checkbox']) {
    min-height: var(--ui-control);
    font-size: 16px;
  }
  .plan-setup .remember {
    position: absolute;
    top: 4px;
    right: 4px;
  }
  .plan-choices {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .plan-choices :is(select, input[type='search']) {
    grid-column: 1/-1;
    width: 100%;
  }
  .plan-manual .plan-candidates button {
    font-size: 14px;
  }
  .plan-candidates {
    max-height: 160px;
  }
  .plan-slots {
    grid-template-columns: repeat(auto-fit, minmax(56px, 1fr));
  }
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .metrics strong {
    font-size: 16px;
  }
  .chart-scroll {
    scroll-padding-left: 130px;
  }
  .studio-planning .gantt .task-cell {
    min-width: 118px;
    width: 128px;
    max-width: 145px;
  }
  .studio-planning .gantt.weekly .task-cell {
    min-width: 120px;
    width: 44%;
  }
  .gantt .task-cell .task-title {
    min-height: 36px;
  }
}
@container planning (max-width:335px) {
  .plan-period label:not(.plan-date) {
    display: block;
  }
  .plan-setup .ui-panel:first-child .hint {
    display: none;
  }
  .studio-planning .gantt .task-cell {
    min-width: 108px;
    max-width: 116px;
    padding-inline: 6px;
  }
  .plan-choices .accent {
    padding-inline: 6px;
  }
}
.heat {
  display: flex;
  gap: 3px;
}
.heat span {
  width: 16px;
  aspect-ratio: 1;
  background: var(--surface);
  border-radius: 3px;
}
.heat .scheduled {
  background: var(--ui-field-line);
}
.heat .hit {
  background: var(--ui-success-text);
}
.heat .skipped {
  background: var(--ui-warning-text);
}
.heat .paused {
  background: transparent;
  outline: 1px dotted var(--muted);
}
</style>
