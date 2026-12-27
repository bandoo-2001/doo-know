import type {
  ToDooSnapshot,
  ToDooDateTime,
  ToDooEntityMap,
  ToDooScheduleChange,
  ToDooOccurrence,
} from '../../../shared/to-doo-contracts';
import type { Studio } from '../../../shared/studio';
import { getHabitGoalMode, habitStreak, sumHabitAmounts } from '../../../shared/to-doo-habits';
import { buildHabitTrend, habitPeriodPlan } from '../to-doo-habit-insights';
import { toDooDateTimeMillis } from '../to-doo-workbench';

const minute = 60_000;
const rank = { high: 0, normal: 1, low: 2, none: 3 };
type Block = ToDooEntityMap['timeBlock'];
type Event = ToDooEntityMap['calendarEvent'];
type Task = ToDooEntityMap['task'];
type Project = Pick<Studio['projects'][number], 'id' | 'name' | 'tasks'>;
export interface PlanningOptions {
  day: string;
  from: number;
  until: number;
  only?: string;
  taskIds?: ReadonlySet<string>;
  /** Restrict a suggestion to the exact execution periods chosen in the planner. */
  occurrenceIds?: ReadonlySet<string>;
  now?: number;
  includeFollowers?: boolean;
  allowLate?: boolean;
}
export type PlanningProblem = { id: string; title: string; reason: string };
export type PlanSuggestion = { changes: ToDooScheduleChange[]; skipped: PlanningProblem[] };
export function validDay(value: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(value) &&
    value >= '0001-01-02' &&
    value <= '9998-12-31' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}
export function dayOffset(date: string, offset: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
}
export function parseTime(time: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
    ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
    : NaN;
}
export function formatTime(m: number) {
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

function elapsedMinutes(s: ToDooEntityMap['focusSession']) {
  if (s.deletedAt || s.status !== 'finished' || s.mode === 'break') return 0;
  if (s.correctedMinutes != null) return Math.max(0, s.correctedMinutes);
  return s.segments.reduce((total, part) => {
    const delta = part.end ? Date.parse(part.end) - Date.parse(part.start) : 0;
    return total + (Number.isFinite(delta) ? Math.max(0, delta / minute) : 0);
  }, 0);
}
export function focusMinutes(data: ToDooSnapshot, id: string) {
  return (data.focusSessions || []).reduce(
    (sum, s) => sum + (s.occurrenceId === id ? elapsedMinutes(s) : 0),
    0,
  );
}
export function habitTrend(data: ToDooSnapshot, habit: string, day: string) {
  const records = new Set(
    data.habitEntries
      .filter(
        (h) =>
          h.habitId === habit && !h.deletedAt && !h.skipped && h.amount !== 0 && h.localDate <= day,
      )
      .map((h) => h.localDate),
  );
  const days = Array.from({ length: 28 }, (_, i) => {
    const date = dayOffset(day, i - 27);
    return { date, hit: records.has(date) };
  });
  const recent = days.slice(-7).filter((d) => d.hit).length;
  const before = days.slice(-14, -7).filter((d) => d.hit).length;
  let streak = 0;
  while (streak < records.size && records.has(dayOffset(day, -streak))) streak++;
  return {
    days,
    streak,
    recent,
    change: recent - before,
    forecast: Math.round(days.filter((d) => d.hit).length / 4),
  };
}
export function habitInsight(
  habit: ToDooEntityMap['habit'],
  entries: ToDooSnapshot['habitEntries'],
  date: string,
) {
  const actual = entries.filter(
    (e) => e.habitId === habit.id && !e.deletedAt && e.localDate <= date,
  );
  const { summary, remaining, remainingUnit, recordableDates } = habitPeriodPlan(
    habit,
    actual,
    date,
    date,
  );
  const trend = buildHabitTrend(habit, actual, date, 28);
  const streak = habitStreak(habit, actual, date);
  const raw = habitTrend({ habitEntries: actual } as ToDooSnapshot, habit.id, date);
  const sample = trend.days.filter((d) => d.date < date && d.scheduled && !d.paused);
  const checkin = getHabitGoalMode(summary.rule) === 'checkin';
  const total = trend.comparable ? sumHabitAmounts(sample.map((d) => d.amount)) : 0;
  // A quantity habit can be logged repeatedly today. Don't extrapolate another
  // whole day's quantity on top of a day already included in the actual total.
  const opportunities = recordableDates.filter((d) => d !== date || !trend.days.at(-1)?.recorded);
  const forecast =
    sample.length && trend.comparable && summary.status === 'pending'
      ? summary.amount + (total / sample.length) * opportunities.length
      : null;
  const formatted =
    forecast === null ? null : checkin ? Math.floor(forecast) : Number(forecast.toFixed(2));
  return {
    name: habit.name,
    id: habit.id,
    date,
    trend,
    streak,
    summary,
    remaining,
    remainingUnit,
    recordedStreak: raw.streak,
    recent: raw.recent,
    change: raw.change,
    estimate: formatted,
    sampleDays: sample.length,
    unit:
      summary.rule.frequency === 'daily' ? '天' : summary.rule.frequency === 'weekly' ? '周' : '月',
    targetImpossible: checkin && remaining > recordableDates.length,
  };
}

// Cache wall-time resolution within a single calculation. Many tasks share
// midnight deadlines and a window may hold thousands of appointments.
function calendarClock(zone: string) {
  const times = new Map<string, number>(),
    dates = new Map<number, string>();
  const display = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: zone,
  });
  const time = (date: string, time: string, timeZone: string) => {
    const key = [date, time, timeZone].join('/');
    let value = times.get(key);
    if (value === undefined) {
      value = toDooDateTimeMillis({ date, time, timeZone }, zone);
      times.set(key, value);
    }
    return value;
  };
  const wall = (date: string, clock = '00:00') => time(date, clock, zone);
  const instant = (v: ToDooDateTime) =>
    v.time === null
      ? wall(v.date)
      : time(v.date, v.time, v.timeMode === 'floating' ? zone : v.timeZone);
  return {
    wall,
    instant,
    date(epoch: number) {
      let value = dates.get(epoch);
      if (value === undefined) {
        value = display.format(epoch);
        dates.set(epoch, value);
      }
      return value;
    },
    dueAt(v: ToDooDateTime | null) {
      if (!v) return Infinity;
      return v.time === null ? wall(dayOffset(v.date, 1)) : instant(v);
    },
  };
}
type CalendarClock = ReturnType<typeof calendarClock>;
function interval(b: Block | Event, clock: CalendarClock) {
  const start = clock.instant(b.start);
  let end: number;
  if (b.allDay) {
    const finish =
      'durationMinutes' in b
        ? b.dateEndExclusive ||
          dayOffset(b.start.date, Math.max(1, Math.ceil(b.durationMinutes / 1440)))
        : b.end?.date || dayOffset(b.start.date, 1);
    end = clock.wall(finish);
  } else if ('durationMinutes' in b) end = start + b.durationMinutes * minute;
  else end = b.end ? clock.instant(b.end) : start + 30 * minute;
  return { start, end };
}
export function calendarBusy(
  data: ToDooSnapshot,
  day: string,
  clock = calendarClock(data.settings.timeZone),
) {
  const from = clock.wall(day),
    to = clock.wall(dayOffset(day, 1));
  const values = [...data.timeBlocks, ...data.calendarEvents];
  return values
    .flatMap((b) => {
      if (
        b.deletedAt ||
        (!('durationMinutes' in b) && (b.seriesMaster || b.sourceStatus === 'CANCELLED')) ||
        ('durationMinutes' in b && !b.allDay && !b.start.time)
      )
        return [];
      const { start, end } = interval(b, clock);
      if (start >= to || end <= from || end <= start) return [];
      return [
        {
          id: b.id,
          title: b.title || '任务时间块',
          start: Math.max(start, from),
          end: Math.min(end, to),
          allDay: b.allDay,
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
}

function liveTask(task: Task) {
  return !task.deletedAt && !task.archivedAt;
}
function period(o: ToDooOccurrence) {
  return o.cycleKey?.match(/(?:^|:)(\d{4}-\d{2}-\d{2})$/)?.[1] ?? o.scheduledDate;
}
// Select the same occurrence as the service validator for recurring dependencies.
function predecessor(successor: ToDooOccurrence, items: ToDooOccurrence[]) {
  const valid = items.filter((o) => !o.deletedAt && !['cancelled', 'skipped'].includes(o.status));
  const same = valid.filter((o) => o.cycleKey === successor.cycleKey);
  if (same.length) return same.length === 1 ? same[0] : undefined;
  const key = period(successor),
    match = key ? valid.filter((o) => period(o) === key) : [];
  if (match.length) return match.length === 1 ? match[0] : undefined;
  return valid.length === 1 ? valid[0] : undefined;
}

function groupBy<T>(items: T[], key: (value: T) => string | null) {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    if (!id) continue;
    const group = map.get(id);
    if (group) group.push(item);
    else map.set(id, [item]);
  }
  return map;
}
function cycleMembers(tasks: Map<string, Task>) {
  const visiting = new Set<string>(),
    visited = new Set<string>(),
    cyclic = new Set<string>(),
    path: string[] = [];
  function walk(id: string) {
    if (visiting.has(id)) {
      for (const n of path.slice(path.indexOf(id))) cyclic.add(n);
      return;
    }
    if (visited.has(id) || !tasks.has(id)) return;
    visiting.add(id);
    path.push(id);
    for (const d of tasks.get(id)!.dependencies) walk(d.taskId);
    path.pop();
    visiting.delete(id);
    visited.add(id);
  }
  tasks.forEach((t) => walk(t.id));
  return cyclic;
}
export function planningRows(data: ToDooSnapshot, clock = calendarClock(data.settings.timeZone)) {
  const tasks = new Map(data.tasks.filter(liveTask).map((t) => [t.id, t]));
  const occurrences = data.occurrences.filter((o) => !o.deletedAt && tasks.has(o.taskId));
  const byTask = groupBy(occurrences, (o) => o.taskId);
  const byOccurrence = groupBy(
    data.timeBlocks.filter((b) => !b.deletedAt),
    (b) => b.occurrenceId,
  );
  const cyclic = cycleMembers(tasks);
  const successors = new Map<string, Set<string>>();
  for (const t of tasks.values())
    for (const d of t.dependencies) {
      if (!successors.has(d.taskId)) successors.set(d.taskId, new Set());
      successors.get(d.taskId)!.add(t.id);
    }
  const focus = new Map<string, number>();
  for (const s of data.focusSessions || [])
    if (s.occurrenceId) {
      focus.set(s.occurrenceId, (focus.get(s.occurrenceId) || 0) + elapsedMinutes(s));
    }
  return occurrences.map((o) => {
    const task = tasks.get(o.taskId)!;
    const blocks = byOccurrence.get(o.id) || [];
    const periods = blocks.map((b) => interval(b, clock));
    const startAt = periods.length ? Math.min(...periods.map((p) => p.start)) : null;
    const endAt = periods.length ? Math.max(...periods.map((p) => p.end)) : null;
    const due = o.due ? (o.due.time ? clock.date(clock.instant(o.due)) : o.due.date) : null;
    const start = startAt !== null ? clock.date(startAt) : o.scheduledDate || due;
    const plannedEnd = endAt !== null ? clock.date(endAt - 1) : start;
    const end = due && (!plannedEnd || due > plannedEnd) ? due : plannedEnd;
    const predecessors = task.dependencies.map((dep) => {
      const prior = predecessor(o, byTask.get(dep.taskId) || []);
      const title = tasks.get(dep.taskId)?.title || '未载入任务';
      let finish: number | null = null;
      if (prior?.status === 'done' && prior.completedAt) finish = Date.parse(prior.completedAt);
      else if (prior && prior.status !== 'done') {
        const linked = (byOccurrence.get(prior.id) || []).filter((b) => b.allDay || b.start.time);
        if (linked.length) finish = Math.max(...linked.map((b) => interval(b, clock).end));
      }
      return {
        taskId: dep.taskId,
        occurrenceId: prior?.id,
        title,
        finish,
        lag: dep.lagMinutes ?? 0,
        status: prior?.status,
      };
    });
    const after = [...(successors.get(task.id) || [])].map((id) => ({
      id,
      title: tasks.get(id)!.title,
    }));
    const editableBlock =
      blocks.length === 1 && !blocks[0].allDay && !blocks[0].start.time ? blocks[0] : undefined;
    return {
      o,
      task,
      title: o.titleOverride || task.title,
      start,
      end,
      due,
      deadline: clock.dueAt(o.due),
      startAt,
      endAt,
      blocks,
      editableBlock,
      planned: blocks.reduce((sum, b) => sum + b.durationMinutes, 0),
      estimate: o.estimateMinutesOverride ?? task.estimateMinutes ?? null,
      actual: focus.get(o.id) || 0,
      predecessors,
      after,
      cycle: cyclic.has(task.id),
      cycleDate: task.recurrence || task.dependencies.length ? period(o) : null,
      ready: ['todo', 'doing'].includes(o.status) && (!blocks.length || !!editableBlock),
    };
  });
}
export type PlanningRow = ReturnType<typeof planningRows>[number];

export function workload(rows: PlanningRow[]) {
  const eligible = rows.filter((r) => !['cancelled', 'skipped'].includes(r.o.status));
  const completed = eligible.filter((r) => r.o.status === 'done');
  return {
    count: eligible.length,
    completed: completed.length,
    unestimated: eligible.filter((r) => r.estimate === null).length,
    estimate: eligible.reduce((n, r) => n + (r.estimate ?? 0), 0),
    planned: eligible.reduce((n, r) => n + r.planned, 0),
    actual: Math.round(eligible.reduce((n, r) => n + r.actual, 0)),
    variance: Math.round(
      completed.reduce((n, r) => n + (r.estimate === null ? 0 : r.actual - r.estimate), 0),
    ),
    comparable: completed.filter((r) => r.estimate !== null).length,
  };
}
export function projectWorkload(rows: PlanningRow[], projects: Project[]) {
  return projects.map((p) => {
    const ids = new Set(p.tasks);
    const matching = rows.filter((r) => ids.has(r.task.id));
    return { id: p.id, name: p.name, ...workload(matching) };
  });
}

export function schedule(data: ToDooSnapshot, options: PlanningOptions): PlanSuggestion {
  const { day, from, until, only, taskIds } = options;
  const changes: ToDooScheduleChange[] = [],
    skipped: PlanningProblem[] = [];
  if (
    !validDay(day) ||
    !Number.isInteger(from) ||
    !Number.isInteger(until) ||
    from < 0 ||
    until > 1440 ||
    from >= until
  )
    return {
      changes,
      skipped: [{ id: 'range', title: '工作时段', reason: '请选择有效日期和开始、结束时间' }],
    };
  const zone = data.settings.timeZone;
  const clock = calendarClock(zone);
  const reserved = calendarBusy(data, day, clock).map((b) => ({ start: b.start, end: b.end }));
  const rows = planningRows(data, clock).filter(
    (r) =>
      r.ready &&
      (!only || r.o.id === only) &&
      (!taskIds || taskIds.has(r.task.id)) &&
      (!options.occurrenceIds || options.occurrenceIds.has(r.o.id)),
  );
  rows.sort(
    (a, b) =>
      a.deadline - b.deadline ||
      rank[a.task.priority] - rank[b.task.priority] ||
      Number(b.task.pinned) - Number(a.task.pinned) ||
      a.o.id.localeCompare(b.o.id),
  );
  const planned = new Map<string, number>();
  const slots: { start: number; time: string }[] = [];
  const shiftEnd =
    until === 1440 ? clock.wall(dayOffset(day, 1)) : clock.wall(day, formatTime(until));
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  });
  for (let m = from; m < until; m += 15) {
    const time = formatTime(m),
      start = clock.wall(day, time);
    // A DST clock jump may map a nonexistent slot to a different display time.
    if (
      start < (options.now ?? -Infinity) ||
      formatter.format(start) !== time ||
      clock.date(start) !== day
    )
      continue;
    slots.push({ start, time });
  }
  const remaining = [...rows];
  while (remaining.length && changes.length < 96) {
    const index = remaining.findIndex(
      (r) =>
        r.cycle ||
        r.predecessors.every(
          (p) => p.finish !== null || (!!p.occurrenceId && planned.has(p.occurrenceId)),
        ),
    );
    if (index === -1) break;
    const row = remaining.splice(index, 1)[0];
    const skip = (reason: string) => skipped.push({ id: row.o.id, title: row.title, reason });
    if (row.cycle) {
      skip('前置任务存在循环');
      continue;
    }
    if (!only && (row.editableBlock?.start.date || row.o.scheduledDate || '') > day) {
      skip('计划日期较晚');
      continue;
    }
    const duration =
      row.estimate ||
      row.editableBlock?.durationMinutes ||
      data.settings.defaultDurationMinutes ||
      30;
    const readyAt = Math.max(
      -Infinity,
      ...row.predecessors.map((p) => (p.finish ?? planned.get(p.occurrenceId!)!) + p.lag * minute),
    );
    let late = false;
    const slot = slots.find(({ start }) => {
      const end = start + duration * minute;
      if (start < readyAt || end > shiftEnd || reserved.some((b) => b.start < end && b.end > start))
        return false;
      if (!options.allowLate && end > row.deadline) {
        late = true;
        return false;
      }
      return true;
    });
    if (!slot) {
      skip(late ? '截止前没有足够时间' : '工作时段内没有连续空位');
      continue;
    }
    const end = slot.start + duration * minute;
    reserved.push({ start: slot.start, end });
    if (options.includeFollowers) planned.set(row.o.id, end);
    changes.push({
      occurrenceId: row.o.id,
      expectedRevision: row.o.revision,
      start: { date: day, time: slot.time, timeZone: zone },
      durationMinutes: duration,
      allDay: false,
      dateEndExclusive: null,
      ...(row.editableBlock
        ? { blockId: row.editableBlock.id, expectedBlockRevision: row.editableBlock.revision }
        : {}),
    });
  }
  for (const r of remaining)
    skipped.push({
      id: r.o.id,
      title: r.title,
      reason: changes.length >= 96 ? '超过本轮计划上限' : '前置任务未安排、未完成或周期不明确',
    });
  return { changes, skipped };
}

// Compatibility for callers that request only immediately actionable tasks.
export function suggest(data: ToDooSnapshot, day: string, from: number, only?: string) {
  return schedule(data, { day, from, until: 18 * 60, only }).changes;
}
