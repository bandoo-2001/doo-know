<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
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

const props = defineProps<{
  todo: ToDooSnapshot;
  today: string;
  projects?: Studio['projects'];
  scope?: string;
}>();
const emit = defineEmits<{ task: [id: string]; refresh: [] }>();
const data = shallowRef(props.todo);
const date = ref(props.today),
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
  group = ref(''),
  query = ref(''),
  rowLimit = ref(50),
  habitLimit = ref(8),
  candidateLimit = ref(30);
const prefs = computed(() => (props.scope ? 'dooknow.planner.v1:' + props.scope : undefined));
const zone = computed(() => data.value.settings.timeZone);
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
    group.value = '';
    changes.value = undefined;
  },
);
function requestLeave() {
  if (busy.value) return false;
  return (
    !uncertain.value || confirm('上次排期结果尚未核对。离开后请刷新日历查看结果，确认后再安排。')
  );
}
defineExpose({ requestLeave, hasUnsavedChanges: () => busy.value || uncertain.value });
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
  candidateLimit.value = 30;
  rowLimit.value = 50;
  selected.value = '';
  dragged.value = '';
});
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
const needed = computed(() =>
  pagingKinds.filter((k) => data.value.collectionPages?.[k]?.truncated),
);
const incomplete = computed(
  () => needed.value.length > 0 || (!data.value.collectionPages && data.value.page.truncated),
);
async function loadRemaining() {
  if (busy.value || uncertain.value) return;
  busy.value = true;
  resetPreview();
  try {
    const current = data.value;
    const next = { ...current, collectionPages: { ...current.collectionPages } };
    for (const kind of needed.value) {
      let page = next.collectionPages[kind];
      const name = TO_DOO_COLLECTIONS[kind];
      const records = [...next[name]];
      const visited = new Set<string>();
      while (page?.nextCursor) {
        if (disposed || data.value !== current) return;
        if (visited.size >= 20 || visited.has(page.nextCursor))
          throw Error('单类记录超过当前处理上限，已保留先前结果');
        visited.add(page.nextCursor);
        const params = new URLSearchParams({
          kind,
          limit: String(page.limit),
          cursor: page.nextCursor,
        });
        const result = await api<ToDooSnapshot>('/api/to-doo/state?' + params);
        if (result.version !== current.version || result.datasetId !== current.datasetId)
          throw Error('数据已在其他页面更新，请刷新后重试');
        records.push(...result[name]);
        page = result.page;
      }
      if (!page || page.truncated || new Set(records.map((r) => r.id)).size !== page.total)
        throw Error('部分记录未核对完，请刷新后重试');
      Object.assign(next, { [name]: records });
      next.collectionPages[kind] = page;
    }
    if (!disposed && data.value === current) {
      data.value = next;
      message.value = '已载入排期和统计所需记录';
    }
  } catch (e) {
    error.value = (e as Error).message;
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
const summary = computed(() => workload(visible.value));
const projects = computed(() => projectWorkload(periods.value, props.projects || []));
const days = computed(() =>
  validDay(date.value) ? Array.from({ length: 14 }, (_, i) => dayOffset(date.value, i)) : [],
);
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
  const result = schedule(data.value, {
    day: date.value,
    from: start,
    until: parseTime(until.value),
    only: id,
    taskIds: scopeTasks.value,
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
      requestId: uuid(),
      datasetId: data.value.datasetId,
      version: data.value.version,
      changes: result.changes,
    });
    if (disposed) return;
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
  busy.value = true;
  error.value = '';
  try {
    await api('/api/studio/planning/apply', 'POST', {
      requestId: applyId.value,
      datasetId: data.value.datasetId,
      version: data.value.version,
      plan: preview.value,
    });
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
  <section class="studio-planning">
    <div class="line">
      <label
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
        >从 <input type="time" aria-label="工作开始" v-model="from" :disabled="busy || uncertain"
      /></label>
      <label
        >至 <input type="time" aria-label="工作结束" v-model="until" :disabled="busy || uncertain"
      /></label>
      <button v-if="scope" :disabled="busy || !validHours" @click="saveHours">记住时段</button>
    </div>
    <div class="line">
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
      <label
        ><input
          type="checkbox"
          v-model="allowLate"
          :disabled="busy || uncertain"
        />允许排在截止后</label
      >
      <button class="accent" :disabled="!canPlan" @click="prepare(parseTime(from))">
        预览智能排期
      </button>
    </div>
    <p>
      工作区时区
      {{
        zone
      }}。智能排期按所选项目或清单、截止时间、优先级和前置关系分配整段时间，保留已有时间块。文字搜索只筛选显示内容。
    </p>
    <p v-if="incomplete" role="status">
      本页统计只包含已载入记录，完整载入后可排期。<button :disabled="busy" @click="loadRemaining">
        载入其余记录
      </button>
    </p>
    <p v-if="!eligibleDays">请选择 {{ todo.page.from }} 至 {{ todo.page.to }} 内的日期。</p>
    <p v-if="!validHours">结束时间需晚于开始时间。</p>
    <p v-if="message" role="status">{{ message }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <div class="line">
      <strong>待排期 · {{ candidates.length }}</strong>
      <button
        v-for="p in candidates.slice(0, candidateLimit)"
        :key="p.o.id"
        :draggable="canPlan"
        :disabled="!canPlan"
        @dragstart="beginDrag($event, p.o.id)"
        @dragend="dragged = ''"
        :aria-pressed="selected === p.o.id"
        @click="selectTask(p.o.id)"
      >
        {{ p.title }} ·
        {{ p.estimate || p.editableBlock?.durationMinutes || data.settings.defaultDurationMinutes }}
        分钟
        <small v-if="p.cycleDate">{{ p.cycleDate }}</small>
        <small v-if="reason(p)">{{ reason(p) }}</small>
      </button>
      <button v-if="candidateLimit < candidates.length" @click="candidateLimit += 30">
        查看更多任务
      </button>
    </div>
    <p>拖动任务至起始时段，或先选任务再点时间。遇到冲突按 15 分钟顺延，核对后写入。</p>
    <div class="line">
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
    <section v-if="preview" class="tile">
      <h3>待确认安排 · {{ preview.changes.length }} 项</h3>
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

    <section class="tile">
      <h3>两周甘特图与工作量</h3>
      <p>
        ◆
        标记截止日，色条显示计划至截止日。下表按任务实例统计，不含已跳过和取消的任务，实际时间取已完成的专注记录。
      </p>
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
      <p v-if="!gantt.length">当前筛选没有可显示的任务。</p>
      <div class="overflow" tabindex="0" aria-label="甘特图，可横向滚动">
        <table class="gantt">
          <thead>
            <tr>
              <th>任务</th>
              <th>前后置关系</th>
              <th>预计 / 实际</th>
              <th v-for="d in days" :key="d">{{ d.slice(5) }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in gantt.slice(0, rowLimit)" :key="p.o.id">
              <td>
                <button @click="emit('task', p.task.id)">{{ p.title }}</button>
                <small v-if="p.o.status === 'done'">已完成</small>
                <small v-else-if="reason(p)">{{ reason(p) }}</small>
                <small v-if="p.cycleDate">本期 {{ p.cycleDate }}</small>
                <small v-if="p.due">截止 {{ p.due }}</small>
              </td>
              <td>
                <button
                  v-for="link in p.predecessors"
                  :key="link.taskId"
                  class="link"
                  :disabled="!link.occurrenceId"
                  @click="emit('task', link.taskId)"
                >
                  前置 · {{ link.title }}{{ link.lag ? ' +' + link.lag + ' 分钟' : '' }}
                </button>
                <button
                  v-for="link in p.after"
                  :key="link.id"
                  class="link"
                  @click="emit('task', link.id)"
                >
                  后置 · {{ link.title }}
                </button>
                <span v-if="!p.after.length && !p.predecessors.length">—</span>
              </td>
              <td>{{ p.estimate ?? '—' }} / {{ Math.round(p.actual) }}</td>
              <td
                v-for="d in days"
                :key="d"
                :class="{
                  occupied: p.start && p.end && p.start <= d && p.end >= d,
                  complete: p.o.status === 'done',
                }"
              >
                {{ p.due === d ? '◆' : '' }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <button v-if="gantt.length > rowLimit" @click="rowLimit += 50">继续显示任务</button>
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
.studio-planning {
  min-width: 0;
}
.studio-planning .gantt :is(td, th):nth-child(n + 4) {
  min-width: 58px;
  text-align: center;
  font-size: 12px;
}
.studio-planning .gantt td:first-child,
.studio-planning .gantt th:first-child {
  position: sticky;
  left: 0;
  background: var(--surface);
  z-index: 1;
  min-width: 136px;
  max-width: 190px;
  box-shadow: 2px 0 0 #8899aa26;
}
.gantt small {
  display: block;
  color: var(--muted);
}
.studio-planning .link {
  text-align: left;
  border: none;
  font-size: 13px;
  padding: 4px;
  display: block;
}
.occupied {
  background: #4566c643;
}
.occupied.complete {
  background: #41998948;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 120px), 1fr));
  gap: 14px;
  margin: 16px 0;
}
.metrics span,
.metrics strong {
  display: block;
}
.metrics span {
  color: var(--muted);
  font-size: 13px;
}
.metrics strong {
  font-size: 18px;
  font-variant-numeric: tabular-nums;
}
.heat {
  display: flex;
  gap: 3px;
}
.heat span {
  width: 16px;
  aspect-ratio: 1;
  background: #899bac18;
  border-radius: 3px;
}
.heat .scheduled {
  background: #8799aa55;
}
.heat .hit {
  background: #388675;
}
.heat .skipped {
  background: #c8884f;
}
.heat .paused {
  background: transparent;
  outline: 1px dotted #899bac77;
}
</style>
