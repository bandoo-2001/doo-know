<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import {
  Alert as AAlert,
  Button as AButton,
  Checkbox as ACheckbox,
  Empty as AEmpty,
  Modal as AModal,
  Popover as APopover,
  Dropdown as ADropdown,
  Menu as AMenu,
  MenuItem as AMenuItem,
  Segmented as ASegmented,
} from 'ant-design-vue';
import ToDooDaySchedule from './ToDooDaySchedule.vue';
import ToDooDateField from './ToDooDateField.vue';
import ToDooSelect from './ToDooSelect.vue';
import ToDooIcon from './ToDooIcon.vue';
import ToDooPageToolbar from './ToDooPageToolbar.vue';
import ToDooCalendarTaskPicker from './ToDooCalendarTaskPicker.vue';
import { groupTaskItems } from '../../to-doo-task-groups';
import { useToDooClock } from '../../to-doo-time';
import { createToDooPopupEscapeBoundary, useToDooConfirm } from '../../to-doo-controls';
import { guardToDooTaskAction } from '../../to-doo-action-guard';
import {
  toDooBlockSegment,
  toDooConflictLanes,
  toDooInstantTime,
  toDooTimeInstant,
} from '../../to-doo-calendar-layout';
import { toDooCalendarRange } from '../../to-doo-presentation';
import { toDooAnniversaryDate } from '../../../../shared/to-doo-anniversaries';
import {
  shiftToDooDate,
  toDooLocalDate,
  toDooDisplayTime,
  toDooMoveBlock,
  type ToDooItem,
  type ToDooSelection,
  type ToDooWorkbench,
  type ToDooCreateSeed,
} from '../../to-doo-workbench';
import type { ToDooEntityKind, ToDooEntityMap } from '../../../../shared/to-doo-contracts';
const props = defineProps<{
  model: ToDooWorkbench;
  date?: string;
  view?: 'week' | 'month';
  timeline?: boolean;
  contextualNavigation?: boolean;
  toolbarTarget?: HTMLElement;
}>();
const emit = defineEmits<{
  open: [item: ToDooItem];
  'create-task': [seed?: ToDooCreateSeed];
  navigate: [selection: ToDooSelection];
  edit: [kind: ToDooEntityKind, entity?: Record<string, any>, seed?: Record<string, any>];
  'task-view': [section: 'tasks' | 'board' | 'matrix' | 'timeline'];
  habits: [];
}>();
const state = props.model.state,
  taskPicker = ref(false),
  taskPickerAnchor = ref(''),
  displayOpen = ref(false),
  planOpen = ref(false),
  mobilePresentation = ref('agenda'),
  showEmptyDates = ref(false),
  showExternal = ref(true),
  showHabits = ref(false),
  showAnniversaries = ref(true),
  planTime = ref('09:00'),
  includeDependents = ref(false);
const confirmAction = useToDooConfirm();
const applyingPlan = ref(false);
const displayTrigger = ref<any>();
const shortScreen = ref(false);
let displayMedia: MediaQueryList | undefined;
function measureDisplay() {
  shortScreen.value = !!displayMedia?.matches;
}
onMounted(() => {
  if (typeof window === 'undefined') return;
  displayMedia = window.matchMedia?.('(max-height: 460px)');
  measureDisplay();
  displayMedia?.addEventListener?.('change', measureDisplay);
});
onBeforeUnmount(() => displayMedia?.removeEventListener?.('change', measureDisplay));
function reserveTime() {
  displayOpen.value = false;
  emit('edit', 'timeBlock', undefined, { start: { date: anchor.value, time: '09:00', timeZone: state.snapshot?.settings.timeZone || 'UTC' } });
}
const timelineOptions = [
  { value: 'tasks', label: '列表' },
  { value: 'board', label: '看板' },
  { value: 'matrix', label: '四象限' },
  { value: 'timeline', label: '时间线' },
];
const displayEscape = createToDooPopupEscapeBoundary();
const planEscape = createToDooPopupEscapeBoundary();
function displayKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  displayEscape.bubble(event);
  if (event.cancelBubble) return;
  event.preventDefault();
  event.stopPropagation();
  closeDisplay();
}
function closeDisplay() {
  displayOpen.value = false;
  nextTick(() => displayTrigger.value?.$el?.focus?.());
}
const { now } = useToDooClock();
const today = computed(() =>
  toDooLocalDate(new Date(now.value), state.snapshot?.settings.timeZone),
);
const anchor = computed(() => props.date || today.value),
  weekStart = computed(
    () => toDooCalendarRange(anchor.value, 'week', state.snapshot?.settings.weekStartsOn ?? 1).from,
  );
const start = computed(
  () => toDooCalendarRange(anchor.value, 'month', state.snapshot?.settings.weekStartsOn ?? 1).from,
);
// The route can remain unchanged while an unpinned calendar crosses midnight.
// Reload the effective interval through the workbench so pagination and late responses stay guarded.
watch(today, async () => {
  if (props.date) return;
  const view = props.timeline ? 'timeline' : 'calendar';
  if (state.query.view !== view) return;
  const range = toDooCalendarRange(
    anchor.value,
    props.timeline ? 'timeline' : props.view || 'month',
    state.snapshot?.settings.weekStartsOn ?? 1,
  );
  if (range.from === state.query.from && range.to === state.query.to) return;
  await props.model.load({
    ...state.query,
    ...range,
    filter: { ...state.filter, ...(!props.timeline ? range : {}) },
    cursor: undefined,
  });
});
const days = computed(() =>
  Array.from({ length: props.view === 'week' ? 7 : 42 }, (_, i) =>
    shiftToDooDate(props.view === 'week' ? weekStart.value : start.value, i),
  ),
);
const weekDays = computed(() =>
  Array.from({ length: 7 }, (_, i) => shiftToDooDate(weekStart.value, i)),
);
const items = computed(() => props.model.items());
const taskGroups = computed(() =>
  groupTaskItems(
    items.value,
    props.model.taskDefinitions(),
    state.snapshot?.sections ?? [],
    state.filter.listIds?.length === 1 ? state.filter.listIds[0] : undefined,
  ),
);
function toggleGroup(id: string) {
  state.collapsedTaskGroups = state.collapsedTaskGroups.includes(id)
    ? state.collapsedTaskGroups.filter((value) => value !== id)
    : [...state.collapsedTaskGroups, id];
}
const hours = Array.from({ length: 24 }, (_, i) => i);
const selectedExternal = ref<ToDooEntityMap['calendarEvent']>();
const selectedExternalDisplay = computed(() => {
  const event = selectedExternal.value;
  if (!event) return;
  const zone = state.snapshot?.settings.timeZone || event.start.timeZone;
  const display = (value: ToDooEntityMap['calendarEvent']['start']) =>
    event.allDay || !value.time
      ? { ...value, time: null }
      : toDooDisplayTime(value, zone);
  return {
    start: display(event.start),
    end: event.end ? display(event.end) : null,
    timeZone: !event.allDay && (event.start.time || event.end?.time) ? zone : null,
  };
});
const label = (date: string) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    timeZone: 'UTC',
  });
function move(delta: number) {
  if (props.view === 'week' || props.timeline) {
    emit('navigate', {
      date: shiftToDooDate(anchor.value, delta * (props.timeline ? timelineLength.value : 7)),
      calendarView: props.view,
    });
    return;
  }
  const d = new Date(anchor.value + 'T12:00:00Z');
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + delta);
  emit('navigate', { date: d.toISOString().slice(0, 10), calendarView: props.view });
}
function calendarViewChanged(value: string | number) {
  if (value === 'week' || value === 'month')
    emit('navigate', { date: anchor.value, calendarView: value });
}
function calendarDateChanged(date: string) {
  if (date) emit('navigate', { date, calendarView: props.view });
}
function blockSegment(block: ToDooEntityMap['timeBlock'], date: string) {
  return toDooBlockSegment(block, date, state.snapshot!.settings.timeZone);
}
function blocks(date: string) {
  return (
    state.snapshot?.timeBlocks?.filter((block) => !block.deletedAt && blockSegment(block, date)) ||
    []
  );
}
function deadline(item: ToDooItem) {
  const value = item.occurrence?.due;
  return value ? toDooDisplayTime(value, state.snapshot!.settings.timeZone) : null;
}
function deadlineLabel(item: ToDooItem) {
  const value = deadline(item);
  return value ? value.date + ' ' + (value.time || '全天') : '';
}
function monthBlockLabel(block: ToDooEntityMap['timeBlock']) {
  const item = itemFor(block.occurrenceId);
  const title = item?.title || block.title || '时间安排';
  const zone = state.snapshot!.settings.timeZone;
  const start = block.allDay || !block.start.time ? block.start : toDooDisplayTime(block.start, zone);
  let timing = start.date + ' ' + (block.allDay ? '全天' : start.time || '未指定时刻');
  if (block.allDay) {
    const end = block.dateEndExclusive || shiftToDooDate(start.date, Math.max(1, Math.ceil(block.durationMinutes / 1440)));
    timing += ' 至 ' + end + '（结束日期不含）';
  } else if (start.time) {
    const end = new Date(toDooTimeInstant(block.start, zone) + block.durationMinutes * 60000);
    timing += '—' + toDooLocalDate(end, zone) + ' ' + toDooInstantTime(end.getTime(), zone) + ' · ' + zone;
  }
  return title + ' · ' + timing + (item?.status === 'done' ? ' · 已完成' : '');
}
function monthDeadlineLabel(item: ToDooItem) {
  const value = deadline(item);
  return item.title + (value ? ' · 截止 ' + value.date + ' ' + (value.time || '未指定时刻') : '') + (item.status === 'done' ? ' · 已完成' : '');
}
function monthExternalLabel(event: ToDooEntityMap['calendarEvent']) {
  const zone = state.snapshot!.settings.timeZone;
  const display = (value: ToDooEntityMap['calendarEvent']['start']) => {
    const local = event.allDay || !value.time ? value : toDooDisplayTime(value, zone);
    return local.date + ' ' + (event.allDay ? '全天' : local.time || '未指定时刻');
  };
  return event.title + ' · ' + display(event.start) + (event.end ? '—' + display(event.end) : '') +
    (!event.allDay && (event.start.time || event.end?.time) ? ' · ' + zone : '') +
    (event.readOnly ? ' · 只读' : ' · 外部');
}
function timelineBlocks(item: ToDooItem) {
  return item.blocks.flatMap((value) => {
    const block = state.snapshot?.timeBlocks?.find((b) => b.id === value.id) || value;
    const occupied = timelineDays.value
      .map((day, index) => (blockSegment(block, day) ? index : -1))
      .filter((index) => index >= 0);
    if (!occupied.length) return [];
    return [
      {
        block,
        column: occupied[0]! + 1 + ' / span ' + (occupied[occupied.length - 1]! - occupied[0]! + 1),
        shortLabel: block.allDay
          ? '全天'
          : !block.start.time
            ? '未定时\n' + block.durationMinutes + '分'
            : toDooDisplayTime(block.start, state.snapshot!.settings.timeZone).time +
              '\n' +
              block.durationMinutes +
              '分',
        label: (() => {
          if (block.allDay)
            return (
              block.start.date +
              ' 全天' +
              (block.dateEndExclusive ? ' 至 ' + block.dateEndExclusive + '（结束日期不含）' : '')
            );
          if (!block.start.time)
            return block.start.date + ' 未指定时刻 · ' + block.durationMinutes + ' 分钟';
          const zone = state.snapshot!.settings.timeZone;
          const display = toDooDisplayTime(block.start, zone);
          const end = new Date(toDooTimeInstant(block.start, zone) + block.durationMinutes * 60000);
          return (
            display.date +
            ' ' +
            display.time +
            '—' +
            toDooLocalDate(end, zone) +
            ' ' +
            toDooInstantTime(end.getTime(), zone) +
            ' · ' +
            block.durationMinutes +
            ' 分钟'
          );
        })(),
      },
    ];
  });
}
function timelineSummary(item: ToDooItem) {
  const parts: string[] = [];
  if (!timelineBlocks(item).length)
    parts.push(
      item.blocks.length ? '计划在当前区间外' : '当前区间无计划，其他日期请查看任务详情',
    );
  const due = deadline(item);
  if (due && (offset(due.date) < 0 || offset(due.date) >= timelineLength.value))
    parts.push('截止在当前区间外：' + deadlineLabel(item));
  return parts.join(' · ');
}
const itemByOccurrence = computed(() => {
  const index = new Map<string, ToDooItem>();
  for (const item of items.value) if (item.occurrence) index.set(item.occurrence.id, item);
  return index;
});
function itemFor(id: string | null) {
  return id ? itemByOccurrence.value.get(id) : undefined;
}
let blockOpen = 0;
const calendarActive = ref(true);
onActivated(() => {
  calendarActive.value = true;
});
onDeactivated(() => {
  calendarActive.value = false;
  displayOpen.value = false;
  scheduleDay.value = '';
  blockOpen++;
});
function showTaskPicker() {
  taskPickerAnchor.value = anchor.value;
  taskPicker.value = true;
}
function scheduledTask(date: string) {
  taskPicker.value = false;
  if (
    !calendarActive.value ||
    state.query.view !== 'calendar' ||
    anchor.value !== taskPickerAnchor.value
  ) {
    void props.model.load();
    return;
  }
  if (props.date === date) void props.model.load();
  else emit('navigate', { date, calendarView: props.view });
}
async function openBlock(block: ToDooEntityMap['timeBlock']) {
  if (!block.occurrenceId) {
    emit('edit', 'timeBlock', block);
    return;
  }
  const ticket = ++blockOpen;
  const view = state.query.view,
    date = anchor.value,
    dataset = state.snapshot?.datasetId;
  let item = itemFor(block.occurrenceId);
  if (!item) {
    try {
      const data = await props.model.request(
        '/api/to-doo/state?kinds=occurrence&ids=' +
          encodeURIComponent(block.occurrenceId) +
          '&limit=1',
      );
      const occurrence = data.occurrences.find(
        (row: ToDooEntityMap['occurrence']) => row.id === block.occurrenceId,
      );
      if (occurrence) await props.model.ensureTask(occurrence.taskId);
      if (
        ticket !== blockOpen ||
        state.query.view !== view ||
        anchor.value !== date ||
        state.snapshot?.datasetId !== dataset
      )
        return;
      item = itemFor(block.occurrenceId);
    } catch (cause) {
      state.error = cause instanceof Error ? cause.message : '关联任务暂时无法读取，请重试';
      return;
    }
  }
  if (item) emit('open', item);
  else state.error = '关联任务暂不可用，请刷新日历后重试';
}
function due(date: string) {
  return items.value.filter(
    (i) =>
      i.occurrence?.due &&
      toDooDisplayTime(i.occurrence.due, state.snapshot!.settings.timeZone).date === date,
  );
}
function external(date: string) {
  return showExternal.value
    ? state.snapshot?.calendarEvents?.filter(
        (e) =>
          !e.deletedAt &&
          !e.seriesMaster &&
          e.sourceStatus !== 'CANCELLED' &&
          !!externalSegment(e, date),
      ) || []
    : [];
}
function externalSegment(event: ToDooEntityMap['calendarEvent'], date: string) {
  const zone = state.snapshot!.settings.timeZone;
  const start = event.allDay ? event.start : toDooDisplayTime(event.start, zone);
  const end = event.end ? (event.allDay ? event.end : toDooDisplayTime(event.end, zone)) : null;
  if (event.allDay || !start.time) {
    const endDate = end?.date || shiftToDooDate(start.date, 1);
    return start.date <= date && date < endDate ? { time: null, duration: 1440 } : null;
  }
  const instant = (value: ToDooEntityMap['calendarEvent']['start']) => toDooTimeInstant(value, zone);
  const startsAt = instant(event.start);
  const endsAt = event.end ? instant(event.end) : startsAt + 30 * 60000;
  const dayStart = instant({ date, time: '00:00', timeZone: zone });
  const dayEnd = instant({ date: shiftToDooDate(date, 1), time: '00:00', timeZone: zone });
  const from = Math.max(startsAt, dayStart);
  const to = Math.min(endsAt, dayEnd);
  if (to <= from) return null;
  return {
    time: new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(from)),
    duration: (to - from) / 60000,
    endTime: toDooInstantTime(to, zone),
    from,
    to,
  };
}
const anniversaryOccurrences = computed(() => {
  const grouped = new Map<string, ToDooEntityMap['anniversary'][]>();
  if (!showAnniversaries.value || props.timeline) return grouped;
  const range = toDooCalendarRange(
    anchor.value,
    props.view || 'month',
    state.snapshot?.settings.weekStartsOn ?? 1,
  );
  for (const anniversary of state.snapshot?.anniversaries ?? []) {
    if (anniversary.deletedAt) continue;
    const date = toDooAnniversaryDate(anniversary, range.from);
    if (date && date >= range.from && date <= range.to)
      grouped.set(date, [...(grouped.get(date) ?? []), anniversary]);
  }
  return grouped;
});
const anniversaries = (date: string) => anniversaryOccurrences.value.get(date) ?? [];
type MonthEntry = { key: string } & (
  | { kind: 'block'; block: ToDooEntityMap['timeBlock'] }
  | { kind: 'deadline'; item: ToDooItem }
  | { kind: 'external'; event: ToDooEntityMap['calendarEvent'] }
  | { kind: 'anniversary'; anniversary: ToDooEntityMap['anniversary'] }
);
function monthEntries(date: string): MonthEntry[] {
  const entries: (MonthEntry & { timeOrder: number; sourceOrder: number })[] = [];
  const append = (entry: MonthEntry, allDay: boolean, time?: string | null) => entries.push({
    ...entry,
    timeOrder: allDay ? -1 : time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : 1440,
    sourceOrder: entries.length,
  });
  for (const block of blocks(date))
    append({ kind: 'block', key: 'block:' + block.id, block }, block.allDay, blockSegment(block, date)?.time);
  for (const item of due(date))
    append({ kind: 'deadline', key: 'deadline:' + item.key, item }, false, deadline(item)?.time);
  for (const event of external(date))
    append({ kind: 'external', key: 'external:' + event.id, event }, event.allDay, externalSegment(event, date)?.time);
  for (const anniversary of anniversaries(date))
    append({ kind: 'anniversary', key: 'anniversary:' + anniversary.id, anniversary }, true);
  return entries.sort((left, right) => left.timeOrder - right.timeOrder || left.sourceOrder - right.sourceOrder);
}
// Calendar cells, the expanded day and the phone agenda share sorting and date boundaries.
const scheduleDay = ref('');
const agenda = ref<HTMLElement>();
const scheduleList = ref<HTMLElement>();
watch(scheduleList, panel => panel?.focus({ preventScroll: true }), { flush: 'post' });
const entriesByDay = computed(() => new Map(days.value.map(day => [day, monthEntries(day)])));
const agendaDays = computed(() => days.value.filter(day =>
  (props.view === 'week' || day.slice(0, 7) === anchor.value.slice(0, 7)) &&
  (showEmptyDates.value || day === anchor.value || day === today.value || entriesByDay.value.get(day)?.length),
));
const schedules = computed(() => new Map(days.value.map(day => [
  day, (entriesByDay.value.get(day) || []).map(entry => scheduleRow(entry, day)),
])));
function scheduleRow(entry: MonthEntry, day: string) {
  const { key, kind } = entry;
  switch (entry.kind) {
    case 'block': {
      const item = itemFor(entry.block.occurrenceId);
      const segment = blockSegment(entry.block, day);
      return { key, kind, title: item?.title || entry.block.title || '时间安排',
        time: segment?.time || (entry.block.allDay ? '全天' : '待定'),
        description: entry.block.allDay ? '全天安排' :
          (segment?.time ? '计划' : '未指定时刻') + ' · ' + (segment?.duration ?? entry.block.durationMinutes) + ' 分钟',
        done: item?.status === 'done' };
    }
    case 'deadline':
      return { key, kind, title: entry.item.title, time: deadline(entry.item)?.time || '当天',
        description: '截止 · ' + day, done: entry.item.status === 'done' };
    case 'external': {
      const segment = externalSegment(entry.event, day);
      const period = segment?.time
        ? segment.time + '—' + segment.endTime + ' · ' + segment.duration + ' 分钟'
        : '全天';
      return { key, kind, title: entry.event.title, time: segment?.time || '全天',
        description: (entry.event.readOnly ? '只读事件' : '日历事件') + ' · ' + period };
    }
    case 'anniversary':
      return { key, kind, title: entry.anniversary.name, anniversaryId: entry.anniversary.id,
        time: '全天', description: '纪念日' };
  }
}
function openScheduleEntry(day: string, key: string) {
  const entry = entriesByDay.value.get(day)?.find(value => value.key === key);
  if (!entry) return;
  scheduleDay.value = '';
  switch (entry.kind) {
    case 'block': return openBlock(entry.block);
    case 'deadline': return emit('open', entry.item);
    case 'external': return inspectExternal(entry.event);
    case 'anniversary': return emit('edit', 'anniversary', entry.anniversary);
  }
}
function createOnDay(date: string) {
  scheduleDay.value = '';
  emit('create-task', { planDate: date });
}
function scrollToAnchor() {
  const panel = agenda.value;
  if (!panel?.clientHeight) return;
  const target = panel.querySelector<HTMLElement>('.todo-agenda-day[data-date="' + anchor.value + '"]');
  if (target) {
    const inset = panel.querySelector<HTMLElement>('.todo-agenda-toolbar')?.offsetHeight ?? 0;
    panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - inset;
  }
}
// Only reposition on entry or a date change. Background refreshes must not undo scrolling.
let pendingAgendaScroll = true;
watch([anchor, () => props.view, () => props.timeline, mobilePresentation], () => {
  scheduleDay.value = '';
  pendingAgendaScroll = true;
});
watch([agenda, anchor, () => props.view, () => state.loading, mobilePresentation], () => {
  if (!pendingAgendaScroll || !agenda.value || state.loading || props.timeline) return;
  pendingAgendaScroll = false;
  scrollToAnchor();
}, { flush: 'post' });
function goToToday() {
  if (props.timeline && timelineScroll.value) timelineScroll.value.scrollLeft = 0;
  if (anchor.value === today.value && !props.timeline) scrollToAnchor();
  emit('navigate', { date: today.value, calendarView: props.view });
}
function drag(event: DragEvent, id: string) {
  event.dataTransfer?.setData('application/x-to-doo-block', id);
}
async function drop(event: DragEvent, date: string, time?: string) {
  event.preventDefault();
  const id = event.dataTransfer?.getData('application/x-to-doo-block'),
    b = state.snapshot?.timeBlocks?.find((b) => b.id === id);
  if (!b) return;
  const moved = {
    ...(b.allDay ? b.start : toDooDisplayTime(b.start, state.snapshot!.settings.timeZone)),
    date,
    ...(time ? { time } : {}),
  };
  const start =
    !moved.time || b.start.timeMode === 'floating'
      ? { ...moved, timeZone: b.start.timeZone }
      : {
          ...toDooDisplayTime(moved, b.start.timeZone),
          ...(b.start.timeMode ? { timeMode: b.start.timeMode } : {}),
        };
  const occurrence = state.snapshot?.occurrences.find((o) => o.id === b.occurrenceId);
  if (b.occurrenceId && !occurrence) {
    state.error = '请先继续载入执行实例，再调整这项安排';
    return;
  }
  if (occurrence) {
    await props.model.execute(
      {
        action: 'preview_plan',
        payload: {
          name: '移动安排预览',
          changes: [toDooMoveBlock(b, occurrence, start)],
          includeDependents: includeDependents.value,
          reason: includeDependents.value
            ? '显式联动后续安排，确认后应用'
            : '移动原时间块，应用前核对重叠与依赖',
        },
      },
      '移动预览已生成，确认后更新日历',
    );
  } else await props.model.saveEntity('timeBlock', { ...b, start }, b.revision, '计划时间已更新');
}
async function preview() {
  // Unscheduled work is not part of the visible month/week. Only fetch
  // those candidates when the user explicitly requests a planning preview.
  if (!props.timeline && state.snapshot?.workspace && state.query.filter?.from) {
    const date = anchor.value, dataset = state.snapshot.datasetId;
    const loaded = await props.model.load({ ...state.query, filter: { ...state.filter }, cursor: undefined });
    if (!loaded || !calendarActive.value || !planOpen.value || state.query.view !== 'calendar' ||
        date !== anchor.value || dataset !== state.snapshot?.datasetId) return;
  }
  const chosen = items.value
    .filter(
      (i) =>
        i.occurrence &&
        (!state.selectedIds.length || state.selectedIds.includes(i.task.id)) &&
        !['done', 'cancelled', 'skipped'].includes(i.status),
    )
    .slice(0, 20);
  let minutes = Number(planTime.value.slice(0, 2)) * 60 + Number(planTime.value.slice(3));
  const changes = chosen.map((i) => {
    const start = {
      date: shiftToDooDate(anchor.value, Math.floor(minutes / 1440)),
      time:
        String(Math.floor(minutes / 60) % 24).padStart(2, '0') +
        ':' +
        String(minutes % 60).padStart(2, '0'),
      timeZone: state.snapshot!.settings.timeZone,
    };
    const durationMinutes =
      i.task.estimateMinutes || state.snapshot!.settings.defaultDurationMinutes;
    minutes += durationMinutes;
    return {
      occurrenceId: i.occurrence!.id,
      expectedRevision: i.occurrence!.revision,
      start,
      durationMinutes,
      ...(i.blocks[0]
        ? {
            blockId: i.blocks[0].id,
            expectedBlockRevision: i.blocks[0].revision,
            allDay: false,
            dateEndExclusive: null,
          }
        : {}),
    };
  });
  if (!changes.length) {
    state.error = '当前没有可安排的未完成任务';
    return;
  }
  const result = await props.model.execute(
    {
      action: 'preview_plan',
      payload: {
        name: anchor.value + ' 行动安排',
        includeDependents: includeDependents.value,
        changes,
        reason: '按当前任务顺序连续安排，应用前核对重叠与依赖',
      },
    },
    '安排预览已生成，尚未修改日历',
  );
  if (result?.preview || state.pendingMutation) planOpen.value = false;
}
async function applyPlan() {
  const source = state.preview;
  if (!source || applyingPlan.value || state.busy || state.pendingMutation || source.conflicts.length) return;
  const plan = JSON.parse(JSON.stringify(source)) as typeof source;
  const fingerprint = JSON.stringify(source), datasetId = state.snapshot?.datasetId,
    originalAnchor = anchor.value, originalView = props.view, originalTimeline = props.timeline;
  const current = () => calendarActive.value && state.snapshot?.datasetId === datasetId &&
    anchor.value === originalAnchor && props.view === originalView && props.timeline === originalTimeline &&
    state.preview === source && JSON.stringify(state.preview) === fingerprint;
  // The server's preview includes the task baselines for the entire verified
  // dependency/conflict graph, including linked tasks outside this calendar page.
  const taskIds = [...new Set([
    ...Object.keys(plan.expectedRevisions).filter(key => key.startsWith('task:')).map(key => key.slice(5)),
    ...plan.changes.flatMap(change => {
      const occurrence = state.snapshot?.occurrences.find(value => value.id === change.occurrenceId);
      return occurrence ? [occurrence.taskId] : [];
    }),
  ])];
  if (!taskIds.length) {
    state.error = '安排预览的任务范围不完整，请重新预览后再应用';
    return;
  }
  applyingPlan.value = true;
  let savedDraft = false;
  try {
    const allowed = await guardToDooTaskAction(props.model, taskIds, confirmAction, {
      includeDescendants: false, current,
      save: async () => {
        const result = await props.model.saveTask();
        savedDraft = !!result;
        return result;
      },
    });
    // Saving may change plan blocks, recurrence and the verified graph. Never
    // reuse the old expected revisions, even when only one draft needed saving.
    if (savedDraft) {
      if (state.snapshot?.datasetId === datasetId && calendarActive.value) {
        if (state.preview === source) state.preview = null;
        state.notice = '任务草稿已保存，请重新生成并确认安排预览';
      }
      return;
    }
    if (!allowed || !current()) return;
    const result = await props.model.execute({ action: 'apply_plan', payload: { plan } }, '安排已应用');
    if (result && state.preview === source) state.preview = null;
  } finally {
    applyingPlan.value = false;
  }
}
const timelineScroll = ref<HTMLElement>();
const timelineWidth = ref(0);
const chosenLength = ref<7 | 28>();
const timelineLength = computed(() => chosenLength.value ?? (timelineWidth.value && timelineWidth.value < 1100 ? 7 : 28));
const timelineDays = computed(() =>
  Array.from({ length: timelineLength.value }, (_, i) => shiftToDooDate(anchor.value, i)),
);
const timelineOverflow = ref(false);
function measureTimeline() {
  const scroller = timelineScroll.value;
  if (!scroller?.clientWidth) return;
  timelineWidth.value = scroller.clientWidth;
  timelineOverflow.value = scroller.scrollWidth > scroller.clientWidth + 1;
}
watch(timelineScroll, (scroller, _, cleanup) => {
  if (!scroller) return;
  measureTimeline();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(measureTimeline);
  observer.observe(scroller);
  cleanup(() => observer.disconnect());
});
watch([anchor, timelineLength], () => {
  if (timelineScroll.value) timelineScroll.value.scrollLeft = 0;
  measureTimeline();
}, { flush: 'post' });
function timelineDate(item: ToDooItem) {
  const due = deadline(item);
  if (due) return '截止 ' + due.date.slice(5) + (due.time ? ' ' + due.time : '');
  const block = item.blocks[0];
  if (!block) return '';
  const start = block.allDay || !block.start.time ? block.start : toDooDisplayTime(block.start, state.snapshot!.settings.timeZone);
  return '计划 ' + start.date.slice(5) + (start.time ? ' ' + start.time : '');
}
function offset(date: string) {
  return Math.round(
    (Date.parse(date + 'T12:00:00Z') - Date.parse(anchor.value + 'T12:00:00Z')) / 86400000,
  );
}
function inspectExternal(event: ToDooEntityMap['calendarEvent']) {
  if (event.readOnly) selectedExternal.value = event;
  else emit('edit', 'calendarEvent', event);
}
function weekEvents(day: string) {
  type Entry = {
    id: string;
    title: string;
    time: string;
    endTime: string;
    duration: number;
    from: number;
    to: number;
    block?: ToDooEntityMap['timeBlock'];
    event?: ToDooEntityMap['calendarEvent'];
  };
  const entries: Entry[] = [];
  for (const block of blocks(day)) {
    const segment = blockSegment(block, day);
    if (!segment?.time) continue;
    entries.push({
      ...segment,
      time: segment.time,
      endTime: segment.endTime!,
      id: block.id,
      title: itemFor(block.occurrenceId)?.title || block.title || '时间安排',
      block,
    });
  }
  for (const event of external(day)) {
    const segment = externalSegment(event, day);
    if (!segment?.time || !('from' in segment)) continue;
    entries.push({ ...segment, id: event.id, title: event.title, event });
  }
  const actual = toDooConflictLanes(entries);
  // Pack painted rectangles independently: minimum readable height is not a time conflict.
  return toDooConflictLanes(
    actual.map((entry) => {
      const drawing = eventDrawing(entry);
      return { entry, from: drawing.top, to: drawing.top + drawing.height };
    }),
  ).map(({ entry, lane, lanes }) => ({ ...entry, displayLane: lane, displayLanes: lanes }));
}
function eventDrawing(event: { time: string; duration: number }) {
  const minute = Number(event.time.slice(0, 2)) * 60 + Number(event.time.slice(3));
  return {
    top: (minute / 60) * 46,
    height: Math.max(72, (Math.min(1440 - minute, Math.max(30, event.duration)) / 60) * 46),
  };
}
function slotStyle(event: ReturnType<typeof weekEvents>[number]) {
  const drawing = eventDrawing(event);
  return {
    top: drawing.top + 'px',
    height: drawing.height + 'px',
    left: 'calc(' + (event.displayLane / event.displayLanes) * 100 + '% + 2px)',
    right: 'auto',
    width: 'calc(' + 100 / event.displayLanes + '% - 4px)',
  };
}
const readableEventIdentity = ref<{ id: string; day: string; external: boolean }>();
const readableEvent = computed(() => {
  const identity = readableEventIdentity.value;
  if (
    !identity ||
    props.timeline ||
    props.view !== 'week' ||
    !weekDays.value.includes(identity.day)
  )
    return undefined;
  return weekEvents(identity.day).find(
    (event) => event.id === identity.id && !!event.event === identity.external,
  );
});
function inspectWeekEvent(event: ReturnType<typeof weekEvents>[number], day: string) {
  readableEventIdentity.value = { id: event.id, day, external: !!event.event };
}
watch([anchor, () => props.view, () => props.timeline], () => {
  readableEventIdentity.value = undefined;
});
const gridScroll = ref<HTMLElement>();
const gridWidth = ref(0);
const weekMode = ref<'auto'|'three'|'wide'>('auto');
const gridOverflow=ref(false);
const compactWeek = computed(() => weekMode.value!=='wide' && gridWidth.value>0 && gridWidth.value<980);
const weekLaneCounts=computed(()=>weekDays.value.map(day=>
  Math.max(1,...weekEvents(day).map(event=>event.displayLanes))));
const compactMinimums=computed(()=>weekLaneCounts.value.map(count=>Math.max(68,count*54)));
const threeDays=computed(()=>weekMode.value==='three'||(
  compactWeek.value && gridWidth.value>=540 && compactMinimums.value.reduce((a,b)=>a+b,60)>gridWidth.value
));
const visibleWeekDays=computed(()=>{
  if(!threeDays.value)return weekDays.value;
  const n=Math.min(4,Math.max(0,weekDays.value.indexOf(anchor.value)-1));
  return weekDays.value.slice(n,n+3);
});
const weekLayout = computed(() => {
  // A regular tablet week fits all seven columns. Under heavy overlap keep
  // each event legible by focusing three days instead of shrinking hit areas.
  const compact=compactWeek.value && gridWidth.value>=540;
  const minimums = visibleWeekDays.value.map(day=>{
    const index=weekDays.value.indexOf(day);
    const count=weekLaneCounts.value[index];
    if(threeDays.value)return Math.max(74,count*72);
    return compact?compactMinimums.value[index]:Math.max(110,count*90);
  });
  return {
    minimumWidth: Math.max(threeDays.value||compact?0:980, 60 + minimums.reduce((total,width)=>total+width,0)),
    gridTemplateColumns: '42px '+minimums.map(width=>'minmax('+width+'px, 1fr)').join(' '),
  };
});
function alignWeek() {
  const element=gridScroll.value;
  if(!element?.clientWidth || props.view!=='week' || props.timeline)return;
  gridOverflow.value=element.scrollWidth>element.clientWidth+1;
  if(!gridOverflow.value)return;
  const target=element.querySelector<HTMLElement>('.todo-week-labels > [data-date="'+anchor.value+'"]');
  if(!target)return;
  const col=target.getBoundingClientRect(),box=element.getBoundingClientRect();
  element.scrollLeft+=col.left+col.width/2-box.left-box.width/2;
}
watch(gridScroll,(element,_,cleanup)=>{
  if(!element)return;
  const measure=()=>{
    if(!element.clientWidth)return;
    gridWidth.value=element.clientWidth;
    void nextTick(alignWeek);
  };
  measure();
  if(typeof ResizeObserver==='undefined')return;
  const observer=new ResizeObserver(measure);
  observer.observe(element);
  cleanup(()=>observer.disconnect());
});
// Do not project a full week for a plan preview, a timeline or an unmounted grid.
watch(
  [
    anchor,
    weekMode,
    () => props.view,
    mobilePresentation,
    () => gridScroll.value && props.view === 'week' && !props.timeline
      ? weekLayout.value.minimumWidth
      : undefined,
  ],
  alignWeek,
  { flush: 'post' },
);
const weekViewport = ref<HTMLElement>();
const hasWeekAllDay = computed(() =>
  weekDays.value.some(
    (day) =>
      blocks(day).some((block) => block.allDay || block.start.time === null) ||
      external(day).some((event) => event.allDay || event.start.time === null) ||
      anniversaries(day).length > 0 ||
      due(day).length > 0,
  ),
);
let scrollRange = '',
  pendingWeekPosition = false,
  scrollRevision = 0;
function cancelWeekPosition() {
  pendingWeekPosition = false;
  scrollRevision += 1;
}
watch(
  [
    () => props.view,
    () => props.timeline,
    weekStart,
    () => state.loading,
    () => state.snapshot,
    () => state.query?.from,
    () => state.query?.to,
  ],
  async () => {
    const range = props.timeline || props.view !== 'week' ? '' : weekStart.value;
    if (scrollRange !== range) {
      scrollRange = range;
      pendingWeekPosition = !!range;
      scrollRevision += 1;
    }
    const revision = scrollRevision;
    await nextTick();
    if (
      !pendingWeekPosition ||
      revision !== scrollRevision ||
      state.loading ||
      state.error ||
      !state.snapshot ||
      !weekViewport.value ||
      (state.query?.from && state.query.from !== range) ||
      (state.query?.to && state.query.to !== shiftToDooDate(range, 6))
    )
      return;
    const eventHours = visibleWeekDays.value.flatMap((day) =>
      weekEvents(day).map((event) => Number(event.time.slice(0, 2))),
    );
    const hour = eventHours.length ? Math.max(0, Math.min(...eventHours) - 1) : 8;
    pendingWeekPosition = false;
    weekViewport.value.scrollTop = hour * 46;
  },
  { immediate: true, flush: 'post' },
);
</script>
<template>
  <Teleport v-if="calendarActive" :to="toolbarTarget" :disabled="!toolbarTarget">
    <ToDooPageToolbar class="todo-calendar-toolbar" aria-label="日期与日历显示">
      <div class="todo-actions">
        <AButton
          class="todo-icon-button"
          html-type="button"
          aria-label="上一周期"
          @click="move(-1)"
          type="text"
        >
          <ToDooIcon name="back" :size="16" />
        </AButton>
        <h2 v-if="timeline" :aria-label="anchor + ' 起的 ' + timelineLength / 7 + ' 周'">
          <span class="todo-timeline-period-wide">{{ anchor }} 起的 {{ timelineLength / 7 }} 周</span>
          <span class="todo-timeline-period-short">{{ anchor.slice(5).replace('-', '/') }} 起</span>
        </h2>
        <h2 v-else-if="view === 'week'" :title="label(weekStart) + ' — ' + label(shiftToDooDate(weekStart, 6))">
          {{ weekStart.slice(5).replace('-', '/') }} – {{ shiftToDooDate(weekStart, 6).slice(5).replace('-', '/') }}
        </h2>
        <h2 v-else>{{ anchor.slice(0, 4) }} 年 {{ Number(anchor.slice(5, 7)) }} 月</h2>
        <AButton
          class="todo-icon-button"
          html-type="button"
          aria-label="下一周期"
          @click="move(1)"
          type="text"
        >
          <ToDooIcon name="chevron" :size="16" /></AButton
        ><AButton
          class="todo-button"
          html-type="button"
          @click="goToToday"
          type="default"
        >
          今天
        </AButton>
      </div>
      <div v-if="!timeline" class="todo-mobile-calendar-choice">
        <ASegmented
          aria-label="手机日历展示"
          v-model:value="mobilePresentation"
          :options="[
            { label: '议程', value: 'agenda' },
            { label: '网格', value: 'grid' },
          ]"
        />
      </div>
      <div class="todo-actions todo-calendar-tools">
        <ASegmented
          v-if="!timeline && !contextualNavigation"
          aria-label="日历视图"
          :value="view === 'week' ? 'week' : 'month'"
          :options="[
            { label: '周', value: 'week' },
            { label: '月', value: 'month' },
          ]"
          @change="calendarViewChanged"
        />
        <APopover v-model:open="displayOpen" trigger="click" placement="bottomRight" overlay-class-name="todo-ant-popup todo-calendar-display-popup">
          <AButton ref="displayTrigger" html-type="button" @keydown.esc.stop.prevent="closeDisplay" type="default" class="todo-button" aria-label="显示内容" title="显示内容" :aria-expanded="displayOpen"><span>显示<span class="todo-calendar-long-label">内容</span></span></AButton>
          <template #content>  <div class="todo-calendar-options todo-calendar-display-panel"
            @keydown.capture="displayEscape.capture" @keydown="displayKeydown">
      <label class="todo-calendar-jump"
        >跳转日期<ToDooDateField
          type="date"
          aria-label="跳转日期"
          :value="anchor"
          :allow-clear="false"
          @change="calendarDateChanged"
      /></label>
      <div class="todo-week-presentation" v-if="!timeline && view==='week'">
        <span>周历网格</span>
        <ASegmented aria-label="周历列数" v-model:value="weekMode" :options="[
          {label:'自适应',value:'auto'},{label:'三日',value:'three'},{label:'宽列',value:'wide'}
        ]"/>
      </div>
      <div class="todo-calendar-layers">
        <ACheckbox v-if="!timeline" v-model:checked="showExternal" class="todo-checkbox"
          >外部日历</ACheckbox
        >
        <ACheckbox v-if="timeline" v-model:checked="showHabits" class="todo-checkbox">习惯</ACheckbox>
        <ACheckbox v-if="!timeline" v-model:checked="showAnniversaries" class="todo-checkbox"
          >纪念日</ACheckbox
        >
        <ACheckbox v-if="shortScreen && !timeline && agenda?.clientWidth"
          v-model:checked="showEmptyDates" class="todo-checkbox">空白日期</ACheckbox>
      </div>
      <template v-if="shortScreen">
        <ToDooSelect
          v-if="timeline && !contextualNavigation" aria-label="任务展示方式" value="timeline"
          :show-search="false" :options="timelineOptions"
          @change="emit('task-view', $event as 'tasks' | 'board' | 'matrix' | 'timeline')"
        />
        <div class="todo-actions">
          <AButton v-if="timeline" @click="reserveTime">＋ 预留时间</AButton>
          <AButton @click="displayOpen=false; planOpen=true">连续安排</AButton>
        </div>
      </template>
      <span>显示时区：{{ state.snapshot?.settings.timeZone }}</span>
      <AButton type="text" @click="closeDisplay">关闭</AButton></div></template>
        </APopover>
        <AButton
          v-if="!timeline"
          class="todo-button"
          html-type="button"
          type="default"
          aria-label="安排已有任务"
          title="安排已有任务"
          @click="showTaskPicker"
          ><span>安排<span class="todo-calendar-long-label">已有任务</span></span></AButton
        >
        <ASegmented
          v-if="shortScreen && timeline"
          aria-label="时间线跨度"
          :value="timelineLength"
          :options="[{ label: '一周', value: 7 }, { label: '四周', value: 28 }]"
          @change="chosenLength = $event === 7 ? 7 : 28"
        />
        <AButton v-if="!shortScreen || !timeline" class="todo-button" html-type="button" type="default" aria-label="＋ 预留时间" title="预留时间" @click="reserveTime"><span><span class="todo-calendar-long-label">＋ </span>预留<span class="todo-calendar-long-label">时间</span></span></AButton>
        <ADropdown v-if="!shortScreen" :trigger="['click']" placement="bottomRight" overlay-class-name="todo-ant-popup">
          <AButton html-type="button" type="text" aria-label="日历工具" title="更多日历工具"><ToDooIcon name="more" :size="18" /></AButton>
          <template #overlay><AMenu :selectable="false">
            <AMenuItem key="continuous" @click="planOpen = true">连续安排</AMenuItem>
          </AMenu></template>
        </ADropdown>
      </div>
    </ToDooPageToolbar>
  </Teleport>

  <div v-if="state.preview" class="todo-plan-preview todo-panel">
    <div class="todo-panel-header">
      <h2>{{ state.preview.name }}</h2>
      <span class="todo-badge">{{ state.preview.changes.length }} 项安排待确认</span>
    </div>
    <div class="todo-pad">
      <AAlert
        v-for="conflict in state.preview.conflicts"
        :key="conflict"
        type="warning"
        :message="conflict"
        show-icon
      />
      <div
        v-for="change in state.preview.changes"
        :key="change.occurrenceId"
        class="todo-saved-row"
      >
        <span
          >{{
            itemFor(change.occurrenceId)?.title ||
            state.snapshot?.tasks.find(
              (t) =>
                t.id ===
                state.snapshot?.occurrences.find((o) => o.id === change.occurrenceId)?.taskId,
            )?.title ||
            '关联行动'
          }}<small
            >{{ change.start.date }} {{ change.start.time }} ·
            {{ change.durationMinutes }} 分钟</small
          ></span
        >
      </div>
      <div class="todo-actions">
        <AButton
          class="todo-button todo-primary"
          html-type="button"
          :disabled="state.busy || applyingPlan || !!state.pendingMutation || !!state.preview.conflicts.length"
          :loading="state.busy || applyingPlan"
          @click="applyPlan"
          type="primary"
        >
          确认应用安排</AButton
        ><AButton
          class="todo-button"
          html-type="button"
          @click="state.preview = null"
          type="default"
          >取消</AButton
        >
      </div>
    </div>
  </div>
  <template v-if="timeline">
    <ToDooPageToolbar
      v-if="!shortScreen"
      class="todo-task-toolbar todo-timeline-toolbar"
      :aria-label="contextualNavigation ? '时间线跨度设置' : '任务展示方式'"
    >
      <ToDooSelect
        v-if="!contextualNavigation"
        class="todo-view-picker"
        aria-label="任务展示方式"
        value="timeline"
        :show-search="false"
        :options="timelineOptions"
        @change="emit('task-view', $event as 'tasks' | 'board' | 'matrix' | 'timeline')"
      />
      <ASegmented
        aria-label="时间线跨度"
        :value="timelineLength"
        :options="[{ label: '一周', value: 7 }, { label: '四周', value: 28 }]"
        @change="chosenLength = $event === 7 ? 7 : 28"
      />
      <small v-if="timelineOverflow" class="todo-timeline-hint">左右滑动查看日期</small>
    </ToDooPageToolbar>
    <div
      ref="timelineScroll"
      class="todo-timeline-scroll"
      role="region"
      aria-label="任务时间线，可横向滚动"
      tabindex="0"
    >
      <div class="todo-timeline todo-panel" :style="{ '--timeline-days': timelineLength }">
        <div class="todo-timeline-row todo-timeline-header">
          <span>任务 / 计划与截止</span>
          <div class="todo-timeline-track">
            <span v-for="day in timelineDays" :key="day" :title="day" :aria-current="day === today ? 'date' : undefined">{{ day.slice(5) }}</span>
          </div>
        </div>
        <template v-for="group in taskGroups" :key="group.id">
          <div v-if="group.showHeader" class="todo-timeline-group-heading">
            <AButton
              type="text"
              :aria-label="
                (state.collapsedTaskGroups.includes(group.id) ? '展开分组 ' : '折叠分组 ') +
                group.name
              "
              :aria-expanded="!state.collapsedTaskGroups.includes(group.id)"
              @click="toggleGroup(group.id)"
              ><ToDooIcon name="chevron" class="todo-timeline-chevron"
                :class="{ 'is-expanded': !state.collapsedTaskGroups.includes(group.id) }" :size="14" /><span>{{ group.name }}</span>
              <small>{{ group.items.length }}</small></AButton
            >
          </div>
          <template v-if="!state.collapsedTaskGroups.includes(group.id)">
            <div v-for="item in group.items" :key="item.key" class="todo-timeline-row">
              <AButton
                class="todo-task-body"
                :aria-label="item.title"
                :title="item.title"
                html-type="button"
                @click="emit('open', item)"
                type="text"
              >
                <span class="todo-timeline-title">{{ item.title }}</span>
                <small v-if="timelineDate(item)" class="todo-timeline-date">{{ timelineDate(item) }}</small>
                <small v-if="!state.filter.listIds?.length">{{
                  item.list?.name || '收集箱'
                }}</small>
              </AButton>
              <div class="todo-timeline-track">
                <button
                  v-for="entry in timelineBlocks(item)"
                  :key="entry.block.id"
                  type="button"
                  class="todo-timeline-bar"
                  :style="{ gridColumn: entry.column }"
                  :aria-label="entry.label + ' ' + item.title"
                  :title="entry.label + ' · ' + item.title"
                  @click="emit('edit', 'timeBlock', entry.block)"
                >
                  {{ entry.shortLabel }}</button
                ><button
                  v-if="
                    deadline(item) &&
                    offset(deadline(item)!.date) >= 0 &&
                    offset(deadline(item)!.date) < timelineLength
                  "
                  class="todo-deadline"
                  type="button"
                  :style="{ gridColumn: offset(deadline(item)!.date) + 1 }"
                  :aria-label="'截止 ' + deadlineLabel(item) + ' ' + item.title"
                  :title="'截止 ' + deadlineLabel(item) + ' · ' + item.title"
                  @click="emit('open', item)"
                >
                  ◆ {{ deadline(item)?.date.slice(5)
                  }}<small>{{ deadline(item)?.time || '全天' }}</small></button
                ><span v-if="timelineSummary(item)" class="todo-unscheduled">{{
                  timelineSummary(item)
                }}</span>
              </div>
            </div>
          </template>
        </template>
        <AEmpty
          v-if="!items.length"
          class="todo-empty"
          description="为行动安排第一段时间，时间线会在这里展开。"
          :image="AEmpty.PRESENTED_IMAGE_SIMPLE"
        />
      </div>
    </div>
  </template>
  <template v-else>
    <div v-if="view==='week' && threeDays" class="todo-week-pick" :class="{ 'is-mobile-grid': mobilePresentation==='grid' }" role="group" aria-label="三日视图 · 定位日期">
      <button v-for="day in weekDays" :key="day" type="button" :aria-pressed="day===anchor"
         :class="{'is-shown':visibleWeekDays.includes(day)}" :aria-label="'定位到 '+label(day)"
         @click="calendarDateChanged(day)">{{Number(day.slice(8))}}</button>
    </div>
    <div
      ref="gridScroll"
      class="todo-calendar-grid-scroll"
      :class="{ 'is-mobile-grid': mobilePresentation === 'grid', 'is-compact-week':compactWeek }"
      role="region"
      aria-label="日历网格，可横向滚动"
      tabindex="0"
    >
      <div v-if="view !== 'week'" class="todo-month">
        <div v-for="d in days.slice(0, 7)" :key="d" class="todo-weekday">
          {{
            new Date(d + 'T12:00:00Z').toLocaleDateString('zh-CN', {
              weekday: 'short',
              timeZone: 'UTC',
            })
          }}
        </div>
        <div
          v-for="day in days"
          :key="day"
          class="todo-month-day"
          role="group"
          :aria-label="day + ' 日程'"
          :class="{ 'is-today': day === today, outside: day.slice(0, 7) !== anchor.slice(0, 7) }"
          @dragover.prevent
          @drop="drop($event, day)"
        >
          <button
            type="button"
            class="todo-day-number"
            :aria-label="'在 ' + day + ' 添加任务'"
            @click="emit('create-task', { planDate: day })"
          >
            {{ day.slice(0, 7) !== anchor.slice(0, 7) ? Number(day.slice(5, 7)) + '/' : ''
            }}{{ Number(day.slice(-2)) }}</button
          >
          <button
            v-if="entriesByDay.get(day)?.length"
            class="todo-day-count"
            type="button"
            aria-haspopup="dialog"
            :aria-label="'查看 ' + day + ' 的 ' + entriesByDay.get(day)?.length + ' 项日程'"
            title="展开当天日程"
            @click="scheduleDay = day"
            @keydown.esc.stop.prevent="scheduleDay = ''"
          >{{ entriesByDay.get(day)?.length }} 项</button>
          <div class="todo-month-day-events"><template v-for="entry in entriesByDay.get(day)" :key="entry.key"><button
            v-if="entry.kind === 'block'"
            type="button"
            draggable="true"
            class="todo-calendar-event"
            :class="{ 'is-done': itemFor(entry.block.occurrenceId)?.status === 'done' }"
            :title="monthBlockLabel(entry.block)"
            :aria-label="monthBlockLabel(entry.block)"
            @dragstart="drag($event, entry.block.id)"
            @click="openBlock(entry.block)"
          >
            {{ itemFor(entry.block.occurrenceId)?.status === 'done' ? '✓ ' : ''
            }}{{ itemFor(entry.block.occurrenceId)?.title || entry.block.title || '时间安排' }}</button
          ><button
            v-else-if="entry.kind === 'deadline'"
            class="todo-calendar-event deadline"
            :class="{ 'is-done': entry.item.status === 'done' }"
            :title="monthDeadlineLabel(entry.item)"
            :aria-label="monthDeadlineLabel(entry.item)"
            type="button"
            @click="emit('open', entry.item)"
          >
            ◆ {{ entry.item.title }}</button
          ><button
            v-else-if="entry.kind === 'external'"
            type="button"
            class="todo-calendar-event external"
            :title="monthExternalLabel(entry.event)"
            :aria-label="monthExternalLabel(entry.event)"
            @click="inspectExternal(entry.event)"
          >
            {{ entry.event.title }}</button
          ><span
            v-else
            class="todo-calendar-event anniversary"
            :data-anniversary-id="entry.anniversary.id"
            :data-date="day"
            >◇ {{ entry.anniversary.name }}</span
          ></template>
          </div>
        </div>
      </div>
      <div v-else class="todo-week" :style="{ minWidth: weekLayout.minimumWidth + 'px' }">
        <div
          ref="weekViewport"
          class="todo-week-viewport"
          role="region"
          aria-label="每周时间安排，包含全部 24 小时"
          tabindex="0"
          @wheel.passive="cancelWeekPosition"
          @touchstart.passive="cancelWeekPosition"
          @pointerdown="cancelWeekPosition"
          @keydown="cancelWeekPosition"
          @scroll.passive="cancelWeekPosition"
        >
          <div class="todo-week-head">
            <div
              class="todo-week-labels"
              :style="{ gridTemplateColumns: weekLayout.gridTemplateColumns }"
            >
              <span class="todo-week-slide-hint" v-if="gridOverflow" title="左右滑动查看其余日期" aria-label="左右滑动查看其余日期">↔</span><span v-else></span>
              <div v-for="day in visibleWeekDays" :key="day" :data-date="day" :class="{ 'is-today': day === today }">
                <button type="button" class="todo-week-day-button" :aria-label="label(day)+'，'+(entriesByDay.get(day)?.length||0)+' 项，查看日程'" :aria-current="day===anchor?'date':undefined"
                  @click="scheduleDay=day">{{ label(day) }}<small v-if="entriesByDay.get(day)?.length">{{entriesByDay.get(day)?.length}}</small></button>
              </div>
            </div>
            <div
              v-if="hasWeekAllDay"
              class="todo-week-allday"
              role="region"
              aria-label="全天安排与截止"
              tabindex="0"
            >
              <div
                class="todo-week-all-day-grid"
                :style="{ gridTemplateColumns: weekLayout.gridTemplateColumns }"
              >
                <span></span>
                <div v-for="day in visibleWeekDays" :key="day" :class="{ 'is-today': day === today }">
                  <button
                    v-for="block in blocks(day).filter((b) => b.allDay || b.start.time === null)"
                    :key="block.id"
                    type="button"
                    class="todo-calendar-event"
                    :class="{ 'is-done': itemFor(block.occurrenceId)?.status === 'done' }"
                    @click="openBlock(block)"
                  >
                    {{ itemFor(block.occurrenceId)?.status === 'done' ? '✓ ' : ''
                    }}{{ block.allDay ? '全天' : '未指定时刻' }} ·
                    {{ itemFor(block.occurrenceId)?.title || block.title || '时间安排' }}</button
                  ><button
                    v-for="event in external(day).filter((e) => e.allDay || e.start.time === null)"
                    :key="event.id"
                    type="button"
                    class="todo-calendar-event external"
                    @click="inspectExternal(event)"
                  >
                    全天 · {{ event.title }}
                  </button>
                  <span
                    v-for="a in anniversaries(day)"
                    :key="a.id"
                    class="todo-calendar-event anniversary"
                    :data-anniversary-id="a.id"
                    :data-date="day"
                    >◇ {{ a.name }}</span
                  >
                  <div v-for="item in due(day)" :key="item.key">
                    <button
                      type="button"
                      class="todo-calendar-event deadline"
                      :class="{ 'is-done': item.status === 'done' }"
                      @click="emit('open', item)"
                    >
                      ◆ {{ deadlineLabel(item) }} · {{ item.title }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div
            class="todo-week-body"
            :style="{ gridTemplateColumns: weekLayout.gridTemplateColumns }"
          >
            <div class="todo-hour-labels">
              <span v-for="hour in hours" :key="hour">{{ String(hour).padStart(2, '0') }}:00</span>
            </div>
            <div v-for="day in visibleWeekDays" :key="day" class="todo-week-lane">
              <div
                v-for="hour in hours"
                :key="hour"
                class="todo-week-slot"
                @dragover.prevent
                @drop="drop($event, day, String(hour).padStart(2, '0') + ':00')"
              ></div>
              <button
                v-for="event in weekEvents(day)"
                :key="event.id"
                type="button"
                class="todo-week-event"
                :class="{
                  'is-done': event.block && itemFor(event.block.occurrenceId)?.status === 'done',
                  external: !!event.event,
                }"
                :draggable="!!event.block"
                :style="slotStyle(event)"
                :aria-label="event.title + ' ' + event.time + ' ' + event.duration + '分钟'"
                :title="
                  event.title +
                  ' · ' +
                  event.time +
                  '—' +
                  event.endTime +
                  ' · ' +
                  event.duration +
                  ' 分钟'
                "
                @focus="inspectWeekEvent(event, day)"
                @mouseenter="inspectWeekEvent(event, day)"
                @dragstart="event.block && drag($event, event.block.id)"
                @click="
                  event.block ? openBlock(event.block) : event.event && inspectExternal(event.event)
                "
              >
                <span
                  class="todo-week-event-occupied"
                  aria-hidden="true"
                  :style="{
                    height:
                      (Math.min(
                        event.duration,
                        1440 - (Number(event.time.slice(0, 2)) * 60 + Number(event.time.slice(3))),
                      ) /
                        60) *
                        46 +
                      'px',
                  }"
                ></span>
                <span class="todo-week-event-label"
                  ><span class="todo-week-event-title">{{ event.title }}</span
                  ><small
                    >{{ event.time }}—{{ event.endTime }} · {{ event.duration }} 分钟</small
                  ></span
                >
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <p v-if="readableEvent" class="todo-calendar-event-detail" role="status">
      {{ readableEvent.title }} · {{ readableEvent.time }}—{{ readableEvent.endTime }} ·
      {{ readableEvent.duration }} 分钟
    </p>
    <div ref="agenda" class="todo-mobile-agenda" :class="{ 'is-mobile-grid': mobilePresentation === 'grid' }">
      <div v-if="!shortScreen" class="todo-agenda-toolbar">
        <AButton
          html-type="button"
          type="text"
          :aria-label="showEmptyDates ? '隐藏空白日期' : '显示空白日期'"
          :aria-pressed="showEmptyDates"
          @click="showEmptyDates = !showEmptyDates"
          >{{ showEmptyDates ? '隐藏空白日期' : '显示空白日期' }}</AButton
        >
      </div>
      <section
        v-for="day in agendaDays"
        :key="day"
        class="todo-panel todo-agenda-day"
        :class="{ 'is-today': day === today }"
        :data-date="day"
      >
        <h3 class="todo-panel-header">
          <span>{{ label(day) }}{{ day === today ? ' · 今天' : '' }}</span>
          <small v-if="entriesByDay.get(day)?.length">{{ entriesByDay.get(day)?.length }} 项</small>
        </h3>
        <ToDooDaySchedule
          :date="day"
          :entries="schedules.get(day) || []"
          @select="openScheduleEntry(day, $event)"
        />
        <AButton
          html-type="button"
          class="todo-link todo-pad"
          @click="emit('create-task', { planDate: day })"
          type="link"
        >
          ＋ 添加任务
        </AButton>
      </section>
    </div>
    <AModal
      :open="!!scheduleDay"
      :title="scheduleDay ? label(scheduleDay) + ' · 当天日程' : ''"
      :width="480"
      :destroy-on-close="true"
      wrap-class-name="todo-ant-modal todo-day-schedule-modal"
      @cancel="scheduleDay = ''"
    >
      <div
        v-if="scheduleDay"
        ref="scheduleList"
        class="todo-day-schedule"
        tabindex="-1"
        @keydown.esc.stop.prevent="scheduleDay = ''"
      >
        <ToDooDaySchedule
          :date="scheduleDay"
          :entries="schedules.get(scheduleDay) || []"
          @select="openScheduleEntry(scheduleDay, $event)"
        />
      </div>
      <template #footer>
        <AButton @click="scheduleDay = ''">关闭</AButton>
        <AButton type="primary" @click="createOnDay(scheduleDay)">添加当天任务</AButton>
      </template>
    </AModal>
  </template>
  <div
    v-if="timeline && showHabits && state.snapshot?.habits?.some((h) => !h.deletedAt)"
    class="todo-calendar-habits todo-panel"
  >
    <div class="todo-between">
      <h3>习惯</h3>
      <AButton type="link" @click="emit('habits')">今天打卡</AButton>
    </div>
    <span
      v-for="h in state.snapshot.habits.filter((h) => !h.deletedAt)"
      :key="h.id"
      class="todo-badge"
      >↻ {{ h.name }} · {{ h.target }} {{ h.unit }}/{{
        { daily: '日', weekly: '周', monthly: '月' }[h.frequency]
      }}</span
    >
  </div>
  <ToDooCalendarTaskPicker
    v-if="taskPicker"
    :model="model"
    :date="anchor"
    @close="taskPicker = false"
    @scheduled="scheduledTask"
    @create="
      (date) => {
        taskPicker = false;
        emit('create-task', { planDate: date });
      }
    "
  />
  <AModal
    :open="!!selectedExternal"
    title="外部日历事件"
    :mask-closable="true"
    :focus-trigger-after-close="true"
    wrap-class-name="todo-ant-modal todo-external-event-modal"
    @cancel="selectedExternal = undefined"
  >
    <div v-if="selectedExternal && selectedExternalDisplay" class="todo-external-event-details">
      <h2>{{ selectedExternal.title }}</h2>
      <p>
        开始：{{ selectedExternalDisplay.start.date }} {{ selectedExternalDisplay.start.time || (selectedExternal.allDay ? '全天' : '') }}
      </p>
      <p v-if="selectedExternalDisplay.end">
        结束：{{ selectedExternalDisplay.end.date }} {{ selectedExternalDisplay.end.time || (selectedExternal.allDay ? '全天' : '') }}
      </p>
      <p v-if="selectedExternalDisplay.timeZone" class="todo-muted todo-small">
        显示时区：{{ selectedExternalDisplay.timeZone }}
      </p>
      <p class="todo-external-event-description">{{ selectedExternal.description || '来源未提供说明' }}</p>
      <AAlert type="info" message="外部只读来源，变更需在原日历完成" show-icon />
    </div>
    <template #footer>
      <AButton html-type="button" @click="selectedExternal = undefined">关闭</AButton>
    </template>
  </AModal>
  <AModal v-model:open="planOpen" title="连续安排" :width="480" :footer="null" :mask-closable="!state.busy && !state.pendingMutation" :keyboard="!state.busy && !state.pendingMutation" :closable="!state.busy && !state.pendingMutation" wrap-class-name="todo-ant-modal">
    <div class="todo-plan-tools" @keydown.capture="planEscape.capture" @keydown="planEscape.bubble">
      <AAlert v-if="state.error" type="error" :message="state.error" show-icon />
      <ACheckbox v-model:checked="includeDependents" class="todo-checkbox"
        >联动调整后续安排</ACheckbox
      ><span class="todo-muted todo-small"
        >拖动先预览，确认后更新。按当前任务顺序安排至 {{ anchor }}，最多 20 项</span
      ><ToDooDateField v-model="planTime" type="time" aria-label="连续安排开始时间" />
      <div class="todo-ant-modal-actions">
        <AButton
          class="todo-button"
          html-type="button"
          :disabled="state.busy || state.loading || !planTime"
          :loading="state.busy"
          @click="preview"
          type="default"
        >
          预览连续安排
        </AButton>
        <AButton :disabled="state.busy || !!state.pendingMutation" @click="planOpen = false">取消</AButton>
      </div>
    </div>
  </AModal>
</template>
<style scoped>
.todo-external-event-details {
  min-width: 0;
  overflow-wrap: anywhere;
}
.todo-external-event-description {
  white-space: pre-wrap;
}
.todo-timeline-group-heading .ant-btn { display: inline-flex; align-items: center; gap: 6px; }
.todo-timeline-group-heading .ant-btn small { margin-inline-start: 0; }
.todo-timeline-chevron { flex: 0 0 auto; transition: transform var(--todo-motion-fast) ease; }
.todo-timeline-chevron.is-expanded { transform: rotate(90deg); }
.todo-calendar-display-panel {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  max-height: min(72dvh, 520px);
  overflow: auto;
  overscroll-behavior: contain;
  width: min(320px, calc(100vw - 48px));
  gap: var(--todo-space-12);
  margin: 0;
  color: var(--todo-ink);
  font-size: var(--todo-font-size);
}
.todo-calendar-jump {
  display: flex;
  align-items: center;
  gap: 8px;
}
.todo-calendar-jump :deep(.ant-picker) {
  width: 145px;
}
.todo-calendar-layers {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.todo-week-viewport {
  height: 100%;
  max-height: none;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}
.todo-week-viewport:focus-visible {
  outline: 2px solid var(--todo-accent);
  outline-offset: -2px;
}
.todo-week-lane {
  padding-bottom: 72px;
}
.todo-week-event:hover,
.todo-week-event:focus-visible {
  z-index: 3;
}
.todo-week-event-title {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.todo-week-head {
  display: block;
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--todo-paper);
}
.todo-week-head > div {
  padding: 0;
  border: 0;
}
.todo-week-labels,
.todo-week-all-day-grid {
  display: grid;
  grid-template-columns: 42px repeat(7, minmax(0, 1fr));
}
.todo-week-labels > div,
.todo-week-all-day-grid > div {
  padding: 0 3px;
  min-width: 0;
  text-align: center;
  color: var(--todo-muted);
  font-size: 11px;
  border-left: 1px solid var(--todo-line);
  border-bottom: 1px solid var(--todo-line);
}
.todo-week-labels > span,
.todo-week-all-day-grid > span {
  border-bottom: 1px solid var(--todo-line);
}
.todo-week-labels > div.is-today,
.todo-week-all-day-grid > div.is-today {
  color: var(--todo-accent);
  background: var(--todo-tint);
}
.todo-week-allday {
  max-height: min(22dvh, 180px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.todo-week-allday:focus-visible {
  outline: 2px solid var(--todo-accent);
  outline-offset: -2px;
}
.todo-agenda-toolbar {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--todo-paper);
  display: flex;
  justify-content: flex-end;
}
.todo-agenda-toolbar .ant-btn {
  font-size: var(--todo-caption-size);
  color: var(--todo-muted);
}
@container (max-width: 650px) {
  .todo-calendar-toolbar > .todo-actions {
    gap: var(--todo-space-4);
  }
  .todo-calendar-display-panel {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
}
.todo-week-presentation { display:flex; gap:8px; align-items:center;flex-wrap:wrap }
.todo-week-slide-hint {display:grid;place-items:center;color:var(--todo-muted);font-size:16px}
.todo-week-pick {display:flex;gap:4px;margin-bottom:6px;flex:none}
.todo-week-pick button,.todo-week-day-button {
  padding:2px;min-height:36px;min-width:0;color:inherit;font:inherit;background:transparent;border:0;cursor:pointer
}
.todo-week-pick button {flex:1;border-radius:var(--todo-control-radius);background:var(--todo-soft)}
.todo-week-pick button.is-shown {background:var(--todo-tint);color:var(--todo-accent)}
.todo-week-pick button[aria-pressed='true']{background:var(--todo-accent);color:var(--todo-on-accent)}
.todo-week-day-button { width:100%; overflow-wrap:anywhere; line-height:1.4 }
.todo-week-day-button small {margin-inline-start:3px;font:inherit;color:var(--todo-accent);font-weight:600}
.todo-week-day-button[aria-current='date']{box-shadow:inset 0 -2px var(--todo-accent);font-weight:600}
.todo-week-day-button:hover,.todo-week-day-button:focus-visible {background:var(--todo-tint);color:var(--todo-accent)}
.todo-week-all-day-grid > div {padding-block:3px}
@container (max-width:650px) {
  .todo-week-pick:not(.is-mobile-grid){display:none}
}
@media (pointer:coarse) { .todo-week-day-button,.todo-week-pick button {min-height:42px} }
@media (max-height:460px) {
  .todo-week-head .todo-week-allday { display:none }
  .todo-week-day-button {min-height:32px}
  .todo-week-pick button {min-height:30px}
}
</style>
