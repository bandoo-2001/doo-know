import { reactive, toRaw, watch } from 'vue';
import type { ToDooRouteSelection, ToDooTaskFilter } from './navigation';
import {
  TO_DOO_COLLECTIONS,
  toDooCompletedOnly,
  toDooCommandSchema,
  toDooEntitySchemas,
  resolveToDooStatusSelection,
  type ToDooCommand,
  type ToDooCommandResult,
  type ToDooEntity,
  type ToDooEntityKind,
  type ToDooEntityMap,
  type ToDooFilter,
  type ToDooFilterGroup,
  type ToDooFilterCondition,
  type ToDooOccurrence,
  type ToDooQuery,
  type ToDooWindowSizes,
  type ToDooSnapshot,
  type ToDooTask,
} from '../../shared/to-doo-contracts';
import { toDooTaskDay, toDooTaskDayIds } from '../../shared/to-doo-task-day';
import { mergeToDooTaskDraft, sameToDooDraftValue, type ToDooDraftConflict } from './to-doo-draft-merge';
import { checkedToDooQueryUrl, toDooIdQueryBatches, toDooQueryCursorReserve } from './to-doo-query-batches';
export type { ToDooDraftConflict } from './to-doo-draft-merge';
export type ToDooRequest = (url: string, method?: string, body?: unknown, options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<any>;
export type ToDooSelection = ToDooRouteSelection;
export type ToDooInput = ToDooCommand extends infer C
  ? C extends { requestId: string }
    ? Omit<C, 'requestId'>
    : never
  : never;
export type ToDooTaskDraft = {
  task: ToDooTask;
  occurrence: ToDooOccurrence | null;
  blocks: ToDooEntityMap['timeBlock'][];
};
export type ToDooActionDraft = {
  key: string;
  taskId: string;
  occurrenceId: string;
  title: string;
  kind: 'task' | 'new';
};
export type ToDooCompletionFeedback = {
  title: string;
  taskId: string;
  occurrenceId: string;
  undoable: boolean;
};
export type ToDooCreateSeed = {
  title?: string;
  description?: string;
  listId?: string | null;
  sectionId?: string | null;
  initialStatus?: ToDooOccurrence['status'];
  priority?: ToDooTask['priority'];
  tagIds?: string[];
  planDate?: string;
};
export type ToDooNewTaskDraft = {
  literalTitle?: boolean;
  initialStatus: ToDooOccurrence['status'];
  priority: ToDooTask['priority'];
  reminders: ToDooTask['reminders'];
  title: string;
  description: string;
  criteria: string;
  listId: string | null;
  parentTaskId: string | null;
  sectionId?: string | null;
  dueDate: string;
  dueTime: string;
  dueTimeMode?: 'fixed' | 'floating';
  dueTimeZone?: string;
  planDate: string;
  planDateCleared?: boolean;
  planTime: string;
  planTimeMode?: 'fixed' | 'floating';
  planTimeZone?: string;
  estimate: number | '';
  tagIds: string[];
  frequency: 'daily' | 'weekly' | null;
  weekdays: number[];
  recurrenceId: string;
  recurrenceTimeMode?: 'fixed' | 'floating';
  recurrenceTimeZone?: string;
};
export function toDooDraftRecurrenceMode(draft: ToDooNewTaskDraft): 'fixed' | 'floating' {
  const inherited = draft.planTime ? draft.planTimeMode : draft.dueTimeMode;
  return draft.recurrenceTimeMode ?? (draft.recurrenceTimeZone ? 'fixed' : inherited ?? 'fixed');
}
export function toDooOutcomeResumeInput(
  operation: ToDooEntityMap['operation'],
  revision = operation.expectedRevision,
): Record<string, unknown> {
  return {
    requestId: operation.requestId,
    operationId: operation.id,
    occurrenceId: operation.occurrenceId,
    expectedRevision: revision,
    title: operation.title,
    folderPath: operation.folderPath,
    content: operation.content,
    verification: operation.verification,
    complete: operation.complete,
    criteriaResults: clone(operation.criteriaResults),
  };
}
export function toDooDependencies(
  previous: ToDooTask['dependencies'],
  ids: string[],
): ToDooTask['dependencies'] {
  return ids.map((taskId) => ({
    taskId,
    lagMinutes: previous.find((d) => d.taskId === taskId)?.lagMinutes ?? 0,
  }));
}
export function toDooMoveBlock(
  block: ToDooEntityMap['timeBlock'],
  occurrence: ToDooOccurrence,
  start: ToDooEntityMap['timeBlock']['start'],
) {
  return {
    occurrenceId: occurrence.id,
    expectedRevision: occurrence.revision,
    blockId: block.id,
    expectedBlockRevision: block.revision,
    start,
    durationMinutes: block.durationMinutes,
    allDay: block.allDay,
    dateEndExclusive: block.dateEndExclusive
      ? shiftToDooDate(
          block.dateEndExclusive,
          Math.round(
            (Date.parse(start.date + 'T12:00:00Z') - Date.parse(block.start.date + 'T12:00:00Z')) /
              86400000,
          ),
        )
      : null,
  };
}
export type ToDooItem = {
  key: string;
  task: ToDooTask;
  occurrence: ToDooOccurrence | null;
  blocks: ToDooEntityMap['timeBlock'][];
  list?: ToDooEntityMap['list'];
  title: string;
  status: ToDooOccurrence['status'] | 'unavailable';
  date: string;
  depth: number;
};
export const toDooStatusLabels = {
  todo: '待开始',
  doing: '进行中',
  blocked: '受阻',
  done: '已完成',
  cancelled: '已取消',
  skipped: '已跳过',
};
export const toDooPriorityLabels = { none: '无优先级', low: '低', normal: '中', high: '高' };
export function parseToDooQuickEntry(
  title: string,
  today: string,
  tags: { id: string; name: string }[] = [],
) {
  let rest = title,
    date: string | null = null,
    time: string | null = null,
    frequency: 'daily' | 'weekly' | null = null,
    weekdays: number[] = [];
  const tagIds: string[] = [];
  let due = false;
  const dateMatch = rest.match(/今天|明天|后天|\d{4}-\d{2}-\d{2}/);
  if (dateMatch) {
    const token = dateMatch[0],
      candidate =
        token === '今天'
          ? today
          : token === '明天'
            ? shiftToDooDate(today, 1)
            : token === '后天'
              ? shiftToDooDate(today, 2)
              : token;
    const parsed = new Date(candidate + 'T12:00:00Z');
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate) {
      date = candidate;
      due = new RegExp('截止\\s*' + token).test(rest);
      rest = rest.replace(new RegExp('(截止\\s*)?' + token), ' ');
    }
  }
  const clock = rest.match(/(?:^|\s)((?:[01]?\d|2[0-3]):[0-5]\d)(?=\s|$)/);
  if (clock) {
    time = clock[1]!.padStart(5, '0');
    rest = rest.replace(clock[0], ' ');
  } else {
    const cn = rest.match(
      /(上午|下午|晚上|中午)(\d{1,2}|十一|十二|[一二三四五六七八九十])点(半|[0-5]?\d分?)?/,
    );
    if (cn) {
      const numbers: Record<string, number> = {
        一: 1,
        二: 2,
        三: 3,
        四: 4,
        五: 5,
        六: 6,
        七: 7,
        八: 8,
        九: 9,
        十: 10,
        十一: 11,
        十二: 12,
      };
      let hour = numbers[cn[2]!] ?? Number(cn[2]);
      if (hour >= 0 && hour <= 12) {
        if (['下午', '晚上'].includes(cn[1]!) && hour < 12) hour += 12;
        if (cn[1] === '上午' && hour === 12) hour = 0;
        time =
          String(hour).padStart(2, '0') +
          ':' +
          (cn[3] === '半' ? '30' : String(parseInt(cn[3] || '0')).padStart(2, '0'));
        rest = rest.replace(cn[0], ' ');
      }
    }
  }
  const weekly = rest.match(/每周([一二三四五六日天])/);
  if (weekly) {
    frequency = 'weekly';
    weekdays = [{ 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }[weekly[1]!]!];
    rest = rest.replace(weekly[0], ' ');
  } else if (rest.includes('每天')) {
    frequency = 'daily';
    rest = rest.replace('每天', ' ');
  }
  rest = rest.replace(/#([^\s#]+)/g, (full, name: string) => {
    const tag = tags.find((t) => t.name === name);
    if (tag) {
      tagIds.push(tag.id);
      return ' ';
    }
    return full;
  });
  const recognized = !!(date || time || frequency || tagIds.length);
  return {
    title: recognized ? rest.replace(/\s+/g, ' ').trim() || title : title,
    date,
    time,
    frequency,
    weekdays,
    tagIds: [...new Set(tagIds)],
    due,
    recognized,
  };
}
// Reuse the formatter, never its output: offsets still resolve for each actual date.
const displayTimeFormatters = new Map<string, Intl.DateTimeFormat>();
function displayTimeFormatter(timeZone: string) {
  let formatter = displayTimeFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    // Settings can visit many timezones over a long-lived browser session.
    if (displayTimeFormatters.size >= 32)
      displayTimeFormatters.delete(displayTimeFormatters.keys().next().value!);
    displayTimeFormatters.set(timeZone, formatter);
  }
  return formatter;
}
export function toDooDisplayTime(
  value: ToDooEntityMap['timeBlock']['start'],
  zone: string,
): ToDooEntityMap['timeBlock']['start'] {
  if (value.time === null || value.timeMode === 'floating') return { ...value, timeZone: zone };
  const parts = (at: number, timeZone: string) => {
    const p = displayTimeFormatter(timeZone).formatToParts(new Date(at));
    const get = (name: string) => p.find((v) => v.type === name)?.value;
    return {
      date: get('year') + '-' + get('month') + '-' + get('day'),
      time: get('hour') + ':' + get('minute'),
    };
  };
  const target = value.date + 'T' + value.time,
    targetMs = Date.parse(target + ':00Z');
  let guess = targetMs;
  for (let i = 0; i < 5; i++) {
    const local = parts(guess, value.timeZone),
      delta = targetMs - Date.parse(local.date + 'T' + local.time + ':00Z');
    if (!delta) break;
    guess += delta;
  }
  const matches = [-120, -60, 0, 60, 120]
    .map((d) => guess + d * 60000)
    .filter((t) => {
      const local = parts(t, value.timeZone);
      return local.date + 'T' + local.time === target;
    });
  let instant = matches.length ? Math.min(...matches) : undefined;
  if (instant === undefined) {
    let bestLocal: string | undefined;
    for (let d = -180; d <= 180; d++) {
      const candidate = guess + d * 60000,
        p = parts(candidate, value.timeZone),
        key = p.date + 'T' + p.time;
      if (
        key >= target &&
        (!bestLocal || key < bestLocal || (key === bestLocal && candidate < instant!))
      ) {
        instant = candidate;
        bestLocal = key;
      }
    }
  }
  if (instant === undefined) throw Error('无法解释所选当地时间，请调整日期或时区');
  return { ...parts(instant, zone), timeZone: zone };
}
export function toDooDateTimeMillis(
  value: ToDooEntityMap['timeBlock']['start'],
  zone = value.timeZone,
): number {
  const utc = toDooDisplayTime(
    {
      ...value,
      time: value.time ?? '00:00',
      timeZone: value.timeMode === 'floating' ? zone : value.timeZone,
      timeMode: 'fixed',
    },
    'UTC',
  );
  return Date.parse(utc.date + 'T' + utc.time + ':00Z');
}
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const fingerprint = (v: unknown) => JSON.stringify(v);
export const toDooLocalDate = (date = new Date(), timeZone?: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
export function shiftToDooDate(date: string, days: number) {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function toDooPending(status: ToDooItem['status']) {
  return ['todo', 'doing', 'blocked'].includes(status);
}

/** Plans, deadlines and recurrence dates use the same scope rule in every task view. */
export function toDooItemMatchesDateRange(
  item: ToDooItem,
  from?: string,
  to?: string,
  timeZone = 'UTC',
) {
  const dates = [
    ...item.blocks.map((block) => toDooDisplayTime(block.start, timeZone).date),
    item.occurrence?.due ? toDooDisplayTime(item.occurrence.due, timeZone).date : item.occurrence?.scheduledDate,
  ];
  return dates.some((date) => date && (!from || date >= from) && (!to || date <= to));
}

export function toDooDeadlineOverdue(
  due: ToDooOccurrence['due'] | undefined,
  status: ToDooItem['status'],
  today: string,
  now = Date.now(),
  timeZone?: string,
) {
  if (!due || !toDooPending(status)) return false;
  if (!due.time) return due.date < today;
  return toDooDateTimeMillis(due, timeZone) < now;
}

export function deriveToDooItems(
  data: ToDooSnapshot,
  filter: ToDooFilter = {},
  sort = 'manual',
): ToDooItem[] {
  const occurrencesByTask = new Map<string, ToDooOccurrence[]>();
  for (const occurrence of data.occurrences) {
    if (occurrence.deletedAt && !filter.includeDeleted && filter.taskScope !== 'trash') continue;
    let bucket = occurrencesByTask.get(occurrence.taskId);
    if (!bucket) occurrencesByTask.set(occurrence.taskId, bucket = []);
    bucket.push(occurrence);
  }
  const blocksByOccurrence = new Map<string | null | undefined, ToDooEntityMap['timeBlock'][]>();
  for (const block of data.timeBlocks) {
    if (block.deletedAt) continue;
    let bucket = blocksByOccurrence.get(block.occurrenceId);
    if (!bucket) blocksByOccurrence.set(block.occurrenceId, bucket = []);
    bucket.push(block);
  }
  const listsById = new Map<string | null | undefined, ToDooEntityMap['list']>();
  for (const list of data.lists) if (!listsById.has(list.id)) listsById.set(list.id, list);
  const tasks = data.tasks.filter(
    (t) => filter.taskScope === 'trash'
      ? !!t.deletedAt
      : filter.taskScope === 'archived'
        ? !t.deletedAt && !!t.archivedAt
        : (!t.deletedAt || filter.includeDeleted) && (!t.archivedAt || filter.includeArchived),
  );
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  // A matched child may be the only search result, or its parent may be on
  // another page. Use server membership when available, otherwise resolve locally.
  const day = toDooTaskDay(filter);
  const dayIds = day
    ? data.taskDay?.date === day
      ? new Set(data.taskDay.occurrenceIds)
      : toDooTaskDayIds(day, taskMap, data.occurrences, data.timeBlocks, (value) =>
          toDooDisplayTime(value, data.settings.timeZone).date,
        )
    : undefined;
  const rows = tasks
    .flatMap((task) => {
      const occurrences = occurrencesByTask.get(task.id) ?? [];
      return (occurrences.length ? occurrences : [null]).map((occurrence) => {
        const blocks = (blocksByOccurrence.get(occurrence?.id) ?? [])
          .map((b) => ({
            ...b,
            start: b.allDay ? b.start : toDooDisplayTime(b.start, data.settings.timeZone),
          }))
          .sort((a, b) =>
            (a.start.date + (a.start.time || '')).localeCompare(
              b.start.date + (b.start.time || ''),
            ),
          );
        let depth = 0,
          parent = task.parentTaskId;
        const seen = new Set([task.id]);
        while (parent && taskMap.has(parent) && !seen.has(parent) && depth < 32) {
          seen.add(parent);
          depth++;
          parent = taskMap.get(parent)!.parentTaskId;
        }
        return {
          key: occurrence?.id || task.id,
          task,
          occurrence,
          blocks,
          list: listsById.get(task.listId),
          title: occurrence?.titleOverride || task.title,
          status: occurrence?.status || 'unavailable',
          date:
            blocks[0]?.start.date ||
            (occurrence?.due
              ? toDooDisplayTime(occurrence.due, data.settings.timeZone).date
              : '') ||
            occurrence?.scheduledDate ||
            '',
          depth,
        } as ToDooItem;
      });
    })
    .filter((row) => {
      const { task: t, occurrence: o } = row;
      if (
        filter.query &&
        ![
          row.title,
          t.description,
          t.criteria,
          ...data.outcomes.filter((x) => x.occurrenceId === o?.id).map((x) => x.summary),
          ...data.records.filter((x) => x.taskId === t.id).map((x) => x.content),
        ]
          .join(' ')
          .toLowerCase()
          .includes(filter.query.toLowerCase())
      )
        return false;
      if (filter.listIds?.length && (!t.listId || !filter.listIds.includes(t.listId))) return false;
      if (filter.tagIds?.length && !filter.tagIds.every((id) => t.tagIds.includes(id)))
        return false;
      if (
        filter.statuses?.length &&
        (row.status === 'unavailable' || !filter.statuses.includes(row.status))
      )
        return false;
      if (filter.priorities?.length && !filter.priorities.includes(t.priority)) return false;
      if (filter.importance && filter.importance !== t.importance) return false;
      if (filter.unscheduled && row.blocks.length) return false;
      if (filter.leafOnly && tasks.some((child) => child.parentTaskId === t.id)) return false;
      if (dayIds) {
        if (!o || !dayIds.has(o.id)) return false;
      } else if ((filter.from || filter.to) &&
        !toDooItemMatchesDateRange(row, filter.from, filter.to, data.settings.timeZone))
        return false;
      if (
        filter.dueBefore &&
        (!o?.due || toDooDisplayTime(o.due, data.settings.timeZone).date > filter.dueBefore)
      )
        return false;
      if (
        filter.overdue &&
        !toDooDeadlineOverdue(
          o?.due,
          row.status,
          toDooLocalDate(new Date(), data.settings.timeZone),
          undefined,
          data.settings.timeZone,
        )
      )
        return false;
      if (
        filter.hasEvidence !== undefined &&
        data.outcomes.some(
          (x) => !x.deletedAt && x.occurrenceId === o?.id && x.evidenceRefs.length > 0,
        ) !== filter.hasEvidence
      )
        return false;
      function match(condition: ToDooFilterGroup | ToDooFilterCondition): boolean {
        if ('conditions' in condition)
          return condition.operator === 'and'
            ? condition.conditions.every(match)
            : condition.conditions.some(match);
        const { field, operator, value } = condition;
        if (field === 'query') {
          const haystack = [
            row.title,
            t.description,
            t.criteria,
            ...data.records.filter((r) => r.taskId === t.id).map((r) => r.content),
            ...data.outcomes.filter((r) => r.occurrenceId === o?.id).map((r) => r.summary),
          ]
            .join(' ')
            .toLowerCase();
          const has = haystack.includes(String(value).toLowerCase());
          return operator === 'not_contains' ? !has : has;
        }
        if (['hasEvidence', 'isLeaf', 'isUnscheduled'].includes(field)) {
          const result =
            field === 'hasEvidence'
              ? data.outcomes.some(
                  (v) => !v.deletedAt && v.occurrenceId === o?.id && v.evidenceRefs.length,
                )
              : field === 'isLeaf'
                ? !tasks.some((v) => v.parentTaskId === t.id)
                : !row.blocks.length;
          return result === value;
        }
        let values: string[] = [];
        if (field === 'listId') values = t.listId ? [t.listId] : [];
        else if (field === 'tagId') values = t.tagIds;
        else if (field === 'status') values = [row.status];
        else if (field === 'priority') values = [t.priority];
        else if (field === 'importance') values = [t.importance];
        else if (field === 'dueDate')
          values = o?.due ? [toDooDisplayTime(o.due, data.settings.timeZone).date] : [];
        else if (field === 'plannedDate')
          values = row.blocks.map((b) => toDooDisplayTime(b.start, data.settings.timeZone).date);
        else if (field === 'createdDate')
          values = [toDooLocalDate(new Date(t.createdAt), data.settings.timeZone)];
        else if (field === 'completedDate')
          values = o?.completedAt
            ? [toDooLocalDate(new Date(o.completedAt), data.settings.timeZone)]
            : [];
        if (operator === 'is_empty') return !values.length;
        if (operator === 'not_empty') return !!values.length;
        const choices = Array.isArray(value) ? value : [String(value)];
        if (operator === 'before') return values.some((v) => v < choices[0]!);
        if (operator === 'after') return values.some((v) => v > choices[0]!);
        if (operator === 'on') return values.includes(choices[0]!);
        if (operator === 'between') return values.some((v) => v >= choices[0]! && v <= choices[1]!);
        const any = values.some((v) => choices.includes(v));
        return operator === 'is_not' || operator === 'not_in' ? !any : any;
      }
      if (filter.group && !match(filter.group)) return false;
      return true;
    });
  if (sort === 'manual' && toDooCompletedOnly(filter)) {
    const completion = (row: ToDooItem) => row.occurrence?.completedAt ?? row.occurrence?.updatedAt ?? '';
    return rows.sort((a, b) => completion(b).localeCompare(completion(a)) || b.key.localeCompare(a.key));
  }
  if (sort === 'due') {
    const zone = data.settings.timeZone;
    const deadlines = new Map(rows.map((row) => {
      const due = row.occurrence?.due;
      if (!due) return [row, Number.MAX_SAFE_INTEGER] as const;
      const timed = due.time ? due : { date: due.date, time: '23:59', timeZone: zone };
      return [row, toDooDateTimeMillis(timed, zone)] as const;
    }));
    return rows.sort((a, b) => deadlines.get(a)! - deadlines.get(b)!);
  }
  const priority = { high: 0, normal: 1, low: 2, none: 3 };
  rows.sort((a, b) =>
    sort === 'title'
      ? a.title.localeCompare(b.title)
      : sort === 'priority'
        ? priority[a.task.priority] - priority[b.task.priority]
        : sort === 'created'
          ? b.task.createdAt.localeCompare(a.task.createdAt)
          : a.task.orderKey.localeCompare(b.task.orderKey),
  );
  if (sort !== 'manual') return rows;
  const output: ToDooItem[] = [],
    used = new Set<string>();
  const walk = (parent: string | null) =>
    rows
      .filter((r) => r.task.parentTaskId === parent)
      .forEach((r) => {
        if (used.has(r.key)) return;
        used.add(r.key);
        output.push(r);
        walk(r.task.id);
      });
  walk(null);
  rows.forEach((r) => {
    if (!used.has(r.key)) {
      used.add(r.key);
      output.push(r);
    }
  });
  return output;
}
export function focusElapsed(session: ToDooEntityMap['focusSession'], now = Date.now()) {
  return session.correctedMinutes !== null
    ? session.correctedMinutes * 60
    : session.segments.reduce(
        (n, s) =>
          n +
          Math.max(
            0,
            ((s.end
              ? Date.parse(s.end)
              : session.status === 'running'
                ? now
                : Date.parse(s.start)) -
              Date.parse(s.start)) /
              1000,
          ),
        0,
      );
}
export function createToDooWorkbench(transport: ToDooRequest, options: {
  workspace?: boolean;
  recoveryScope?: string;
  taskContextVisible?: () => boolean;
} = {}) {
  // Share concurrent reads only within this editor and never across a write.
  const inflight = new Map<string, Promise<any>>();
  const cachedViews = new Map<string, { data: ToDooSnapshot; at: number }>();
  let pendingView: { url: string; controller: AbortController } | undefined;
  let windowSizes: ToDooWindowSizes = {};
  // A tree lookup or an appended page can add tasks that weren't part of
  // the server's child check. Only the original window can certify leaves.
  let leaves = new Set<string>();
  const request: ToDooRequest = (url, method, body, config) => {
    if (!options.workspace) return transport(url, method, body, config);
    if (method && method !== 'GET') {
      inflight.clear();
      cachedViews.clear();
      return transport(url, method, body, config);
    }
    const existing = inflight.get(url);
    if (existing) return existing;
    const read = transport(url, method, body, config).finally(() => {
      if (inflight.get(url) === read) inflight.delete(url);
    });
    inflight.set(url, read);
    return read;
  };
  function cancelView() {
    if (!pendingView) return;
    inflight.delete(pendingView.url);
    pendingView.controller.abort();
    pendingView = undefined;
  }
  const state = reactive({
    snapshot: null as ToDooSnapshot | null,
    selectedTaskId: '',
    selectedOccurrenceId: '',
    drafts: {} as Record<string, ToDooTaskDraft>,
    draftRecurrenceScopes: {} as Record<string, 'all' | 'future'>,
    draftConflicts: [] as ToDooDraftConflict[],
    recoveredDraftKeys: [] as string[],
    unavailableDrafts: {} as Record<string, string>,
    recoveryStatus: 'idle' as 'idle' | 'saved' | 'unavailable',
    legacyRecoveryAvailable: false,
    legacyRecoverySummary: null as { newDrafts: number; taskDrafts: number; pending: boolean; receipts: number } | null,
    newTaskDrafts: {} as Record<string, ToDooNewTaskDraft>,
    pendingMutation: null as ToDooCommand | null,
    pendingQuickCapture: null as { requestId: string; draftKey: string; fingerprint: string } | null,
    pendingOperations: [] as ToDooEntityMap['operation'][],
    operationPage: null as ToDooSnapshot['page'] | null,
    operationLoading: false,
    operationError: '',
    localWarning: '',
    detail: null as { taskId: string; data: ToDooSnapshot } | null,
    detailPages: {} as Record<string, ToDooSnapshot['page']>,
    detailCollectionPages: {} as Record<string, NonNullable<ToDooSnapshot['collectionPages']>>,
    collectionLoading: false,
    selectedIds: [] as string[],
    collapsedTaskGroups: [] as string[],
    taskAncestors: {} as Record<string, ToDooTask>,
    listCatalog: [] as ToDooEntityMap['list'][],
    listProgress: {} as ToDooSnapshot['statistics']['byList'],
    filter: {} as ToDooFilter,
    externalDirty: {} as Record<string, boolean>,
    sort: 'manual',
    query: { limit: 200 } as ToDooQuery,
    loading: false,
    busy: false,
    preparingTaskAction: false,
    toggles: new Map<string, boolean>(),
    waitingForWrite: false,
    catalogError: false,
    error: '',
    conflict: false,
    conflictDraftKey: '',
    conflictDraftKeys: [] as string[],
    rebasedFields: [] as string[],
    notice: '',
    completionFeedback: null as ToDooCompletionFeedback | null,
    preview: null as ToDooCommandResult['preview'] | null,
  });
  const saved = new Map<string, string>();
  const statusConfirmationGraphs = new Map<string, {
    datasetId: string;
    graph: { tasks: ToDooTask[]; occurrences: ToDooOccurrence[] };
  }>();
  const draftValidators = new Map<string, () => boolean>();
  function registerTaskDraftValidator(draftKey: string, validate: () => boolean) {
    draftValidators.set(draftKey, validate);
    return () => { if (draftValidators.get(draftKey) === validate) draftValidators.delete(draftKey); };
  }
  function validateTaskDraft(draftKey = key()) {
    return draftValidators.get(draftKey)?.() ?? true;
  }
  const newSaved = new Map<string, string>();
  let restoringRecovery = false;
  let recoveryReadBlocked = false;
  let legacySourceFingerprint = '';
  const recoveryWriteWarning = '浏览器暂时不能保存恢复信息，请在当前页面核对提交结果后再离开。';
  const recoveryReadWarning = '本地恢复信息无法读取，当前服务器内容仍可正常访问。';
  const recoveryKey = (datasetId: string) => 'dooknow.to-doo.recovery:' +
    (options.recoveryScope ? encodeURIComponent(options.recoveryScope) + ':' : '') + datasetId;
  type PlanCheckpoint = {
    draftKey: string;
    datasetId: string;
    submitted: ToDooEntityMap['timeBlock'];
    revision: string;
    occurrenceRevision?: string;
  };
  const pendingPlanCheckpoints = new Map<string, PlanCheckpoint>();
  type TaskCheckpoint = { draftKey: string; datasetId: string; submitted: ToDooTask; revision: string };
  const pendingTaskCheckpoints = new Map<string, TaskCheckpoint>();
  const pendingStatusReceipts = new Map<
    string,
    {
      datasetId: string;
      revision: string;
      previousRevision?: string;
    }
  >();
  let completionUndo:
    | {
        datasetId: string;
        occurrenceId: string;
        expectedRevision: string;
        previousStatus: ToDooOccurrence['status'];
        title: string;
      }
    | undefined;
  const newDefaults = (parentTaskId: string | null, listId: string | null): ToDooNewTaskDraft => ({
    literalTitle: false,
    title: '',
    description: '',
    criteria: '',
    parentTaskId,
    listId,
    dueDate: '',
    dueTime: '',
    dueTimeMode: 'fixed',
    dueTimeZone: '',
    planDate: '',
    planTime: '',
    planTimeMode: 'fixed',
    planTimeZone: '',
    estimate: '',
    initialStatus: 'todo',
    priority: 'none',
    reminders: [],
    tagIds: [],
    frequency: null,
    weekdays: [],
    recurrenceId: crypto.randomUUID(),
    recurrenceTimeZone: '',
  });
  function persistRecovery() {
    if (restoringRecovery || !state.snapshot) return false;
    // Preserve an unreadable/newer recovery record instead of replacing it with empty state.
    if (recoveryReadBlocked) return false;
    try {
      if (typeof localStorage === 'undefined') {
        const needsRecovery = !!state.pendingMutation || pendingPlanCheckpoints.size > 0 || pendingTaskCheckpoints.size > 0 ||
          pendingStatusReceipts.size > 0 || Object.entries(state.drafts)
            .some(([key, value]) => saved.get(key) !== fingerprint(value)) ||
          Object.entries(state.newTaskDrafts)
            .some(([key, value]) => newSaved.get(key) !== fingerprint(value));
        if (!needsRecovery) {
          state.recoveryStatus = 'idle';
          return true;
        }
        state.recoveryStatus = 'unavailable';
        return false;
      }
      const edits = Object.fromEntries(Object.entries(state.drafts)
        .filter(([key, value]) => saved.has(key) && saved.get(key) !== fingerprint(value))
        .map(([key, value]) => [key, { draft: value, baseline: JSON.parse(saved.get(key)!),
          scope: getDraftRecurrenceScope(key),
          conflicts: state.draftConflicts.filter((entry) => entry.draftKey === key),
          updatedAt: new Date().toISOString() }]));
      localStorage.setItem(
        recoveryKey(state.snapshot.datasetId),
        JSON.stringify({ schemaVersion: 2, datasetId: state.snapshot.datasetId,
          scope: options.recoveryScope || '', pending: state.pendingMutation,
          quickCapture: state.pendingQuickCapture,
          legacySourceFingerprint,
          drafts: state.newTaskDrafts, edits,
          planCheckpoints: [...pendingPlanCheckpoints.entries()],
          taskCheckpoints: [...pendingTaskCheckpoints.entries()],
          statusReceipts: [...pendingStatusReceipts.entries()] }),
      );
      state.recoveryStatus = 'saved';
      if (state.localWarning === recoveryWriteWarning || state.localWarning === recoveryReadWarning)
        state.localWarning = '';
      return true;
    } catch {
      state.recoveryStatus = 'unavailable';
      state.localWarning = recoveryWriteWarning;
      return false;
    }
  }
  function restoreRecovery(datasetId: string, imported?: unknown) {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = imported === undefined ? JSON.parse(
        localStorage.getItem(recoveryKey(datasetId)) || 'null',
      ) : imported as any;
      if (raw && (raw.schemaVersion && raw.schemaVersion !== 2 ||
        raw.datasetId && raw.datasetId !== datasetId ||
        raw.scope && raw.scope !== (options.recoveryScope || '')))
        throw Error('恢复信息版本或资料库不匹配');
      legacySourceFingerprint = typeof raw?.legacySourceFingerprint === 'string'
        ? raw.legacySourceFingerprint : '';
      const parsed = toDooCommandSchema.safeParse(raw?.pending);
      if (raw?.pending && !parsed.success) throw Error('未决请求无法读取');
      if (parsed.success) state.pendingMutation = parsed.data;
      const capture = raw?.quickCapture;
      state.pendingQuickCapture = parsed.success && parsed.data.action === 'create_task' &&
        capture?.requestId === parsed.data.requestId && typeof capture.draftKey === 'string' &&
        typeof capture.fingerprint === 'string' ? capture : null;
      for (const [key, value] of Object.entries(raw?.drafts || {})) {
        const d = value as ToDooNewTaskDraft;
        if (
          !d ||
          typeof d.title !== 'string' ||
          d.title.length > 256 ||
          typeof d.description !== 'string' ||
          typeof d.criteria !== 'string' ||
          d.description.length > 65536 ||
          d.criteria.length > 65536
        )
          continue;
        const base = newDefaults(
          typeof d.parentTaskId === 'string' ? d.parentTaskId : null,
          typeof d.listId === 'string' ? d.listId : null,
        );
        base.recurrenceId = typeof d.recurrenceId === 'string' ? d.recurrenceId : base.recurrenceId;
        newSaved.set(key, fingerprint(base));
        state.newTaskDrafts[key] = { ...base, ...d };
      }
      for (const [draftKey, entry] of Object.entries(raw?.edits || {})) {
        const item = entry as { draft?: unknown; baseline?: unknown; scope?: unknown; conflicts?: ToDooDraftConflict[] };
        const readDraft = (input: unknown, editable = false): ToDooTaskDraft | null => {
          if (!input || typeof input !== 'object') return null;
          const value = input as ToDooTaskDraft;
          const task = toDooEntitySchemas.task.safeParse(editable && value.task ? {
            ...value.task, title: value.task.title === '' ? '恢复中的任务' : value.task.title,
            recurrence: value.task.recurrence ? { ...value.task.recurrence,
              time: value.task.recurrence.time || null, until: value.task.recurrence.until || null,
              count: value.task.recurrence.count || null } : null,
          } : value.task);
          const occurrence = value.occurrence === null ? null : toDooEntitySchemas.occurrence.safeParse(value.occurrence);
          if (!task.success || occurrence && !occurrence.success || !Array.isArray(value.blocks) ||
            value.blocks.length > 10000) return null;
          const blocks = value.blocks.map((block) => toDooEntitySchemas.timeBlock.safeParse(
            editable && block.revision === '' ? { ...block, revision: 'unsaved' } : block));
          if (blocks.some((block) => !block.success)) return null;
          const result = { task: { ...task.data, ...(editable && value.task.title === '' ? { title: '' } : {}) },
            occurrence: occurrence?.success ? occurrence.data : null,
            blocks: blocks.filter((block) => block.success).map((block, index) => ({ ...block.data!,
              ...(editable && value.blocks[index]?.revision === '' ? { revision: '' } : {}) })) };
          if (result.occurrence && result.occurrence.taskId !== result.task.id ||
            result.blocks.some((block) => block.occurrenceId !== result.occurrence?.id)) return null;
          return result;
        };
        const local = readDraft(item?.draft, true), baseline = readDraft(item?.baseline);
        if (!local || !baseline || local.task.id !== baseline.task.id ||
          local.occurrence?.id !== baseline.occurrence?.id ||
          draftKey !== local.task.id + '@' + (local.occurrence?.id || '')) {
          recoveryReadBlocked = true;
          state.localWarning = recoveryReadWarning;
          continue;
        }
        state.drafts[draftKey] = local;
        state.draftRecurrenceScopes[draftKey] = item.scope === 'future' ? 'future' : 'all';
        saved.set(draftKey, fingerprint(baseline));
        state.recoveredDraftKeys.push(draftKey);
        for (const conflict of Array.isArray(item.conflicts) ? item.conflicts : []) {
          const kind = conflict?.kind, entityId = conflict?.entityId, field = conflict?.field;
          if (!['task', 'occurrence', 'timeBlock'].includes(kind) || typeof entityId !== 'string' ||
            typeof field !== 'string' || ['__proto__', 'prototype', 'constructor', 'id', 'revision',
              'createdAt', 'updatedAt', 'scheduleRevision'].includes(field)) continue;
          const mine = conflictEntity(local, kind, entityId), theirs = conflictEntity(baseline, kind, entityId);
          if ((!mine && !theirs) || field === '$entity' && kind !== 'timeBlock' ||
            field !== '$entity' && !Object.hasOwn(mine || theirs || {}, field)) continue;
          state.draftConflicts.push({ id: [draftKey, kind, entityId, field].join('\0'),
            draftKey, kind, entityId, field, label: typeof conflict.label === 'string'
              ? conflict.label.slice(0, 128) : '待比较的字段',
            local: conflictValue(local, kind, entityId, field),
            remote: conflictValue(baseline, kind, entityId, field) });
        }
      }
      for (const pair of raw?.planCheckpoints || []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [id, entry] = pair as [string, PlanCheckpoint];
        if (typeof id !== 'string' || !entry || entry.datasetId !== datasetId ||
          !state.drafts[entry.draftKey] || typeof entry.revision !== 'string') continue;
        const submitted = toDooEntitySchemas.timeBlock.safeParse(entry.submitted && {
          ...entry.submitted, revision: entry.submitted.revision || 'unsaved' });
        if (submitted.success && id === entry.draftKey + '\0' + submitted.data.id)
          pendingPlanCheckpoints.set(id, { ...entry, submitted: { ...submitted.data,
            revision: entry.submitted.revision } });
      }
      for (const pair of raw?.statusReceipts || []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [id, entry] = pair;
        if (typeof id === 'string' && entry?.datasetId === datasetId && typeof entry.revision === 'string')
          pendingStatusReceipts.set(id, entry);
      }
      for (const pair of raw?.taskCheckpoints || []) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [draftKey, entry] = pair as [string, TaskCheckpoint];
        const submitted = toDooEntitySchemas.task.safeParse(entry?.submitted);
        if (typeof draftKey === 'string' && entry?.draftKey === draftKey && entry.datasetId === datasetId && submitted.success &&
          state.drafts[draftKey]?.task.id === submitted.data.id &&
          typeof entry.revision === 'string') pendingTaskCheckpoints.set(draftKey, { ...entry, submitted: submitted.data });
      }
      state.recoveryStatus = recoveryReadBlocked ? 'unavailable' : 'saved';
    } catch {
      recoveryReadBlocked = true;
      state.recoveryStatus = 'unavailable';
      state.localWarning = recoveryReadWarning;
    } finally {
      detectLegacyRecovery(datasetId);
    }
  }
  function legacyFingerprint(value: string) {
    // A change detector, not an authorization or integrity check.
    let result = 2166136261;
    for (let index = 0; index < value.length; index++)
      result = Math.imul(result ^ value.charCodeAt(index), 16777619);
    return value.length + ':' + (result >>> 0).toString(16);
  }
  function detectLegacyRecovery(datasetId: string) {
    state.legacyRecoveryAvailable = false;
    state.legacyRecoverySummary = null;
    if (!options.recoveryScope) return;
    try {
      const text = localStorage.getItem('dooknow.to-doo.recovery:' + datasetId);
      if (!text || legacyFingerprint(text) === legacySourceFingerprint) return;
      const raw = JSON.parse(text);
      if (!raw || raw.scope || raw.datasetId && raw.datasetId !== datasetId ||
        raw.schemaVersion && raw.schemaVersion !== 2) return;
      const summary = { newDrafts: Object.values(raw.drafts || {}).filter((input) => {
        const draft = input as Partial<ToDooNewTaskDraft> | null;
        return !!draft && [draft.title, draft.description, draft.criteria]
          .some((value) => typeof value === 'string' && !!value.trim());
      }).length,
        taskDrafts: Object.values(raw.edits || {}).filter((input) => {
          const entry = input as { draft?: unknown; baseline?: unknown } | null;
          return !!entry?.draft && !sameToDooDraftValue(entry.draft, entry.baseline);
        }).length,
        pending: !!raw.pending,
        receipts: (Array.isArray(raw.planCheckpoints) ? raw.planCheckpoints.length : 0) +
          (Array.isArray(raw.statusReceipts) ? raw.statusReceipts.length : 0) +
          (Array.isArray(raw.taskCheckpoints) ? raw.taskCheckpoints.length : 0) };
      if (!summary.newDrafts && !summary.taskDrafts && !summary.pending && !summary.receipts) return;
      state.legacyRecoveryAvailable = true;
      state.legacyRecoverySummary = summary;
    } catch { /* An unreadable legacy record never changes the scoped recovery state. */ }
  }
  /** Call only after the user explicitly confirms ownership of the legacy browser drafts. */
  function adoptLegacyRecovery(): boolean {
    const datasetId = state.snapshot?.datasetId;
    if (!datasetId || !options.recoveryScope || state.busy || state.pendingMutation || state.preparingTaskAction) {
      state.error = '请先等待保存或核对当前账号的原操作，再恢复旧版草稿';
      return false;
    }
    if (!persistRecovery()) {
      state.error = '当前账号的恢复信息尚不能可靠保存，旧版记录仍保留';
      return false;
    }
    const before = {
      drafts: clone(state.drafts), scopes: clone(state.draftRecurrenceScopes), newDrafts: clone(state.newTaskDrafts),
      pending: clone(state.pendingMutation), quickCapture: clone(state.pendingQuickCapture), conflicts: clone(state.draftConflicts),
      recovered: [...state.recoveredDraftKeys], unavailable: { ...state.unavailableDrafts },
      saved: [...saved], newSaved: [...newSaved], plans: [...pendingPlanCheckpoints], tasks: [...pendingTaskCheckpoints], statuses: [...pendingStatusReceipts],
      source: legacySourceFingerprint, blocked: recoveryReadBlocked,
    };
    const restoreBefore = () => {
      state.drafts = before.drafts; state.newTaskDrafts = before.newDrafts; state.pendingMutation = before.pending;
      state.pendingQuickCapture = before.quickCapture;
      state.draftRecurrenceScopes = before.scopes;
      state.draftConflicts = before.conflicts; state.recoveredDraftKeys = before.recovered;
      state.unavailableDrafts = before.unavailable;
      saved.clear(); before.saved.forEach(([key, value]) => saved.set(key, value));
      newSaved.clear(); before.newSaved.forEach(([key, value]) => newSaved.set(key, value));
      pendingPlanCheckpoints.clear(); before.plans.forEach(([key, value]) => pendingPlanCheckpoints.set(key, value));
      pendingTaskCheckpoints.clear(); before.tasks.forEach(([key, value]) => pendingTaskCheckpoints.set(key, value));
      pendingStatusReceipts.clear(); before.statuses.forEach(([key, value]) => pendingStatusReceipts.set(key, value));
      legacySourceFingerprint = before.source; recoveryReadBlocked = before.blocked;
      syncSelectedConflict();
    };
    try {
      const text = localStorage.getItem('dooknow.to-doo.recovery:' + datasetId);
      if (!text) throw Error('旧版恢复信息已不可用，当前账号草稿未改变');
      const legacy = JSON.parse(text), current = JSON.parse(localStorage.getItem(recoveryKey(datasetId)) || 'null');
      if (!legacy || legacy.scope || legacy.datasetId && legacy.datasetId !== datasetId ||
        legacy.schemaVersion && legacy.schemaVersion !== 2) throw Error('旧版恢复信息的范围或版本不匹配');
      if (legacy.pending && current?.pending) throw Error('两份记录均有待核对操作，请先处理当前操作');
      for (const [key, value] of Object.entries(legacy.drafts || {})) {
        if (state.newTaskDrafts[key] && newSaved.get(key) !== fingerprint(state.newTaskDrafts[key]) &&
          !sameToDooDraftValue(state.newTaskDrafts[key], value))
          throw Error('当前账号已有同位置的新建草稿，请先处理后再恢复旧版记录');
      }
      for (const [key, entry] of Object.entries(legacy.edits || {})) {
        const local = state.drafts[key];
        if (local && saved.get(key) !== fingerprint(local) &&
          !sameToDooDraftValue(local, (entry as { draft?: unknown })?.draft))
          throw Error('当前账号已有同任务的编辑草稿，请先处理后再恢复旧版记录');
      }
      const merged = { ...current, schemaVersion: 2, datasetId, scope: options.recoveryScope,
        drafts: { ...legacy.drafts, ...current?.drafts }, edits: { ...legacy.edits, ...current?.edits },
        pending: current?.pending || legacy.pending || null,
        quickCapture: current?.pending ? current.quickCapture : legacy.quickCapture,
        planCheckpoints: [...new Map([...(legacy.planCheckpoints || []), ...(current?.planCheckpoints || [])]).entries()],
        taskCheckpoints: [...new Map([...(legacy.taskCheckpoints || []), ...(current?.taskCheckpoints || [])]).entries()],
        statusReceipts: [...new Map([...(legacy.statusReceipts || []), ...(current?.statusReceipts || [])]).entries()],
        legacySourceFingerprint: legacyFingerprint(text) };
      // Untouched placeholders may adopt the confirmed older content; edited scoped drafts always win.
      for (const [key, value] of Object.entries(legacy.drafts || {}))
        if (state.newTaskDrafts[key] && newSaved.get(key) === fingerprint(state.newTaskDrafts[key]))
          merged.drafts[key] = value;
      restoringRecovery = true;
      state.drafts = {}; state.draftRecurrenceScopes = {}; state.newTaskDrafts = {}; state.draftConflicts = []; state.recoveredDraftKeys = [];
      saved.clear(); newSaved.clear(); pendingPlanCheckpoints.clear(); pendingTaskCheckpoints.clear(); pendingStatusReceipts.clear();
      recoveryReadBlocked = false;
      legacySourceFingerprint = '';
      restoreRecovery(datasetId, merged);
      if (recoveryReadBlocked) throw Error('旧版草稿有无法读取的内容，原记录仍保留');
      for (const [key, value] of Object.entries(before.drafts)) {
        if (state.drafts[key]) continue;
        state.drafts[key] = value;
        if (before.scopes[key]) state.draftRecurrenceScopes[key] = before.scopes[key];
        const baseline = before.saved.find(([entryKey]) => entryKey === key)?.[1];
        if (baseline) saved.set(key, baseline);
      }
      restoringRecovery = false;
      if (!persistRecovery()) throw Error('旧版草稿尚未可靠保存到当前账号，原记录仍保留');
      detectLegacyRecovery(datasetId); syncSelectedConflict();
      state.notice = '旧版草稿已保留到当前账号；原记录仍保留，编辑内容需要核对并显式保存';
      return true;
    } catch (cause) {
      restoreBefore();
      state.error = cause instanceof Error ? cause.message : String(cause);
      detectLegacyRecovery(datasetId);
      return false;
    } finally { restoringRecovery = false; }
  }
  function newTaskDraft(parent?: string, list?: string | null, seed?: ToDooCreateSeed) {
    const listId =
        list !== undefined
          ? list || null
          : seed?.listId !== undefined
            ? seed.listId
            : state.snapshot?.tasks.find((t) => t.id === parent)?.listId || null,
      key = (parent || '') + '@' + (listId || '');
    if (!state.newTaskDrafts[key]) {
      const value = { ...newDefaults(parent || null, listId), ...clone(seed || {}), listId };
      newSaved.set(key, fingerprint(value));
      state.newTaskDrafts[key] = value;
    } else if (
      seed &&
      newSaved.get(key) === fingerprint(state.newTaskDrafts[key]) &&
      Object.entries(seed).some(
        ([field, value]) =>
          fingerprint(state.newTaskDrafts[key][field as keyof ToDooNewTaskDraft]) !==
          fingerprint(value),
      )
    ) {
      // Quick capture eagerly creates an untouched placeholder. Context may seed that
      // placeholder, while edited and recovered drafts keep every user choice.
      Object.assign(state.newTaskDrafts[key], clone(seed), { listId });
      newSaved.set(key, fingerprint(state.newTaskDrafts[key]));
    }
    return state.newTaskDrafts[key]!;
  }
  function clearNewTaskDraft(parent?: string, list?: string | null) {
    const listId =
        list !== undefined
          ? list || null
          : state.snapshot?.tasks.find((t) => t.id === parent)?.listId || null,
      key = (parent || '') + '@' + (listId || '');
    delete state.newTaskDrafts[key];
    newSaved.delete(key);
    persistRecovery();
  }
  function retainedNewTaskDrafts() {
    return Object.entries(state.newTaskDrafts)
      .filter(([key, value]) => newSaved.get(key) !== fingerprint(value))
      .map(([key, draft]) => {
        // Recovery keys retain the original context when the editable destination changes.
        const [parentTaskId, listId] = key.split('@');
        return { key, draft, parentTaskId: parentTaskId || null, listId: listId || null };
      });
  }
  watch(() => [state.newTaskDrafts, state.pendingMutation, state.drafts, state.draftConflicts, state.draftRecurrenceScopes],
    persistRecovery, { deep: true });
  let generation = 0;
  let navigation = 0;
  let writing: Promise<unknown> | undefined;
  let toggleTail: Promise<void> | undefined;

  // Paint each click immediately, but keep the command/recovery slot single-writer.
  // Resolve the action against the original execution, never a later selection.
  function queueToggle(occurrence: ToDooOccurrence, done: boolean, run: () => Promise<void>) {
    if (!options.workspace) return run();
    const { id, revision } = occurrence;
    const dataset = state.snapshot?.datasetId;
    if (!dataset || state.toggles.has(id)) return;
    const previous = toggleTail ?? writing;
    state.toggles.set(id, done);
    const apply = async () => {
      try {
        if (previous) await previous;
        if (state.snapshot?.datasetId !== dataset) return;
        if (state.pendingMutation) {
          state.localWarning = '上次保存结果还未确认，后续勾选已还原，请核对后再操作。';
          return;
        }
        const current = state.snapshot.occurrences.find(row => row.id === id);
        if (!current || current.deletedAt || current.revision !== revision) {
          if (!current || (current.status === 'done') !== done)
            state.localWarning = '排队的任务已变化，请重新核对状态。';
          return;
        }
        await run();
        if (state.error && (state.toggles.size > 1 || state.waitingForWrite)) {
          const task = state.snapshot?.tasks.find(row => row.id === occurrence.taskId);
          state.localWarning = task ? '「' + task.title + '」' + state.error : state.error;
        }
      } catch (cause) {
        state.error = cause instanceof Error ? cause.message : String(cause);
      } finally {
        state.toggles.delete(id);
      }
    };
    const queued = apply();
    toggleTail = queued;
    return queued.finally(() => { if (toggleTail === queued) toggleTail = undefined; });
  }

  // Only external view changes wait; a command's own reconciliation reads
  // call load() directly and must never wait on the command itself.
  async function loadView(query: ToDooQuery = state.query, append = false) {
    const intent = ++navigation;
    state.waitingForWrite = !!(options.workspace && (toggleTail || writing));
    if (state.waitingForWrite) {
      try {
        while (toggleTail || writing) {
          await (toggleTail ?? writing);
          if (intent !== navigation) return;
        }
      } finally {
        if (intent === navigation) state.waitingForWrite = false;
      }
    }
    return load(query, append);
  }
  let taskContextRead = 0;
  const taskContextVisible = () => options.taskContextVisible?.() !== false;
  const key = () => state.selectedTaskId + '@' + state.selectedOccurrenceId;
  const draft = () => state.drafts[key()];
  const getDraftRecurrenceScope = (draftKey = key()): 'all' | 'future' =>
    state.draftRecurrenceScopes[draftKey] || 'all';
  function setDraftRecurrenceScope(scope: 'all' | 'future', draftKey = key()) {
    if (!state.drafts[draftKey] || scope !== 'all' && scope !== 'future') return;
    state.draftRecurrenceScopes[draftKey] = scope;
    persistRecovery();
  }
  const dirty = (id?: string) =>
    id
      ? Object.entries(state.drafts).some(
          ([k, v]) => v.task.id === id && saved.get(k) !== fingerprint(v),
        )
      : !!draft() && saved.get(key()) !== fingerprint(draft());
  function syncSelectedConflict() {
    state.conflict = state.conflictDraftKeys.includes(key()) ||
      state.draftConflicts.some((entry) => entry.draftKey === key());
    state.conflictDraftKey = state.conflict ? key() : '';
    state.rebasedFields = [...new Set(state.draftConflicts.filter((entry) => entry.draftKey === key())
      .map((entry) => entry.label))];
  }
  function markDraftConflict(draftKey: string) {
    if (state.drafts[draftKey] && !state.conflictDraftKeys.includes(draftKey))
      state.conflictDraftKeys.push(draftKey);
    syncSelectedConflict();
  }
  // Detail saves use several commands; retain every committed revision if a later step fails.
  function checkpointSavedEntity(
    draftKey: string,
    submitted: object,
    remote: ToDooEntity | undefined,
    kind: 'task' | 'occurrence' | 'timeBlock',
    baseline: ToDooTaskDraft,
    relatedOccurrence?: ToDooOccurrence,
  ) {
    const current = state.drafts[draftKey];
    if (!remote || !current) return;
    let target =
      kind === 'timeBlock' ? current.blocks.find((b) => b.id === remote.id) : current[kind];
    if (kind === 'timeBlock' && !target) {
      // Removing a new block while its save is in flight still means remove it.
      const block = remote as ToDooEntityMap['timeBlock'];
      target = { ...clone(block), deletedAt: block.deletedAt || new Date().toISOString() };
      current.blocks.push(target);
    }
    if (target) {
      const input = submitted as unknown as Record<string, unknown>,
        output = target as unknown as Record<string, unknown>;
      for (const [field, value] of Object.entries(remote)) {
        if (
          ['id', 'revision', 'createdAt', 'updatedAt'].includes(field) ||
          (field === 'deletedAt' && kind !== 'timeBlock') ||
          fingerprint(output[field]) === fingerprint(input[field])
        )
          output[field] = clone(value);
      }
    }
    if (kind === 'task') baseline.task = clone(remote as ToDooTask);
    else if (kind === 'occurrence') baseline.occurrence = clone(remote as ToDooOccurrence);
    else {
      const index = baseline.blocks.findIndex((b) => b.id === remote.id);
      if (index < 0) baseline.blocks.push(clone(remote as ToDooEntityMap['timeBlock']));
      else baseline.blocks[index] = clone(remote as ToDooEntityMap['timeBlock']);
      const occurrenceId = (remote as ToDooEntityMap['timeBlock']).occurrenceId;
      if (baseline.occurrence?.id === occurrenceId) {
        checkpointSavedEntity(
          draftKey,
          clone(baseline.occurrence),
          relatedOccurrence || state.snapshot?.occurrences.find((o) => o.id === occurrenceId),
          'occurrence',
          baseline,
        );
      }
    }
    saved.set(draftKey, fingerprint(baseline));
    persistRecovery();
  }
  async function resumePlanCheckpoint(entry: PlanCheckpoint, baseline: ToDooTaskDraft) {
    const entryKey = entry.draftKey + '\0' + entry.submitted.id;
    if (state.snapshot?.datasetId !== entry.datasetId || !state.drafts[entry.draftKey]) {
      pendingPlanCheckpoints.delete(entryKey);
      return false;
    }
    let block = state.snapshot.timeBlocks.find((row) => row.id === entry.submitted.id);
    let occurrence = state.snapshot.occurrences.find(
      (row) => row.id === entry.submitted.occurrenceId,
    );
    if (
      block?.revision !== entry.revision ||
      (entry.occurrenceRevision && occurrence?.revision !== entry.occurrenceRevision)
    ) {
      const ticket = generation;
      const query = new URLSearchParams({
        kinds: 'timeBlock,occurrence',
        ids: [entry.submitted.id, entry.submitted.occurrenceId].filter(Boolean).join(','),
        filter: JSON.stringify({ includeDeleted: true, includeArchived: true }),
        limit: '500',
      });
      try {
        const data = (await request('/api/to-doo/state?' + query.toString())) as ToDooSnapshot;
        if (data.datasetId !== entry.datasetId || state.snapshot?.datasetId !== entry.datasetId)
          throw Error('资料库已变化，请重新载入后核对计划');
        block = data.timeBlocks.find((row) => row.id === entry.submitted.id);
        occurrence = data.occurrences.find((row) => row.id === entry.submitted.occurrenceId);
        if (
          block?.revision !== entry.revision ||
          (entry.occurrenceRevision && occurrence?.revision !== entry.occurrenceRevision)
        )
          throw Object.assign(Error('计划版本已变化，请核对最新内容；当前输入仍保留。'), {
            status: 409,
          });
        if (ticket === generation) adoptDetail(data);
      } catch (cause) {
        state.error =
          (cause as { status?: number }).status === 409
            ? (cause as Error).message
            : '计划已保存，但最新版本暂时无法读取。请重试保存，当前输入仍保留。';
        if ((cause as { status?: number }).status === 409) markDraftConflict(entry.draftKey);
        return false;
      }
    }
    checkpointSavedEntity(
      entry.draftKey,
      entry.submitted,
      block,
      'timeBlock',
      baseline,
      occurrence,
    );
    pendingPlanCheckpoints.delete(entryKey);
    persistRecovery();
    return true;
  }
  async function checkpointCommittedPlan(
    draftKey: string,
    block: ToDooEntityMap['timeBlock'],
    baseline: ToDooTaskDraft,
    result: ToDooCommandResult,
  ) {
    const revision = result.changed.find(
      (row) => row.kind === 'timeBlock' && row.id === block.id,
    )?.revision;
    if (!revision) {
      checkpointSavedEntity(
        draftKey,
        block,
        state.snapshot?.timeBlocks.find((row) => row.id === block.id),
        'timeBlock',
        baseline,
      );
      return true;
    }
    const entry: PlanCheckpoint = {
      draftKey,
      datasetId: result.snapshot.datasetId,
      submitted: clone(block),
      revision,
      occurrenceRevision: result.changed.find(
        (row) => row.kind === 'occurrence' && row.id === block.occurrenceId,
      )?.revision,
    };
    pendingPlanCheckpoints.set(draftKey + '\0' + block.id, entry);
    persistRecovery();
    return resumePlanCheckpoint(entry, baseline);
  }
  const taskReadWarning = '任务内容已保存，但最新版本暂时无法读取。请重试保存以核对原回执，当前输入仍保留。';
  async function resumeTaskCheckpoint(entry: TaskCheckpoint, baseline: ToDooTaskDraft) {
    if (state.snapshot?.datasetId !== entry.datasetId || !state.drafts[entry.draftKey]) return false;
    let remote = state.snapshot.tasks.find(task => task.id === entry.submitted.id);
    const ticket = generation, ownedBusy = !state.busy;
    if (ownedBusy) state.busy = true;
    try {
      if (remote?.revision !== entry.revision) {
        const query = new URLSearchParams({ kind: 'task', ids: entry.submitted.id, limit: '1',
          filter: JSON.stringify({ includeDeleted: true, includeArchived: true }) });
        const data = await request('/api/to-doo/state?' + query) as ToDooSnapshot;
        if (ticket !== generation || state.snapshot?.datasetId !== entry.datasetId || data.datasetId !== entry.datasetId)
          throw Error('资料库或操作状态已变化，请重新核对任务回执');
        remote = data.tasks.find(task => task.id === entry.submitted.id);
        if (remote?.revision !== entry.revision) {
          pendingTaskCheckpoints.delete(entry.draftKey);
          markDraftConflict(entry.draftKey);
          state.error = '任务内容已保存，但记录版本已变化。请比较最新版本，当前输入仍保留。';
          persistRecovery();
          return false;
        }
        // A detail read must not replace the current filtered list's pagination metadata.
        adoptDetail(data, entry.submitted.id);
      }
      checkpointSavedEntity(entry.draftKey, entry.submitted, remote, 'task', baseline);
      pendingTaskCheckpoints.delete(entry.draftKey);
      if (state.localWarning === taskReadWarning) state.localWarning = '';
      if (state.error === taskReadWarning) state.error = '';
      persistRecovery();
      return true;
    } catch {
      if (state.snapshot?.datasetId === entry.datasetId) {
        state.localWarning = taskReadWarning;
        state.error = taskReadWarning;
        persistRecovery();
      }
      return false;
    } finally { if (ownedBusy) state.busy = false; }
  }
  async function checkpointCommittedTask(draftKey: string, submitted: ToDooTask,
    baseline: ToDooTaskDraft, result: ToDooCommandResult) {
    const revision = result.changed.find(row => row.kind === 'task' && row.id === submitted.id)?.revision;
    if (!revision) {
      checkpointSavedEntity(draftKey, submitted, state.snapshot?.tasks.find(task => task.id === submitted.id), 'task', baseline);
      return true;
    }
    const entry = { draftKey, datasetId: result.snapshot.datasetId, submitted: clone(submitted), revision };
    pendingTaskCheckpoints.set(draftKey, entry);
    persistRecovery();
    return resumeTaskCheckpoint(entry, baseline);
  }
  const taskWorksetKinds = ['task', 'occurrence', 'timeBlock', 'section', 'list'] as const;
  type DeferredReadback = { kind: 'task' | 'occurrence' | 'timeBlock'; id: string };
  function planReadbackOwner(block: Record<string, unknown>): DeferredReadback[] {
    return [
      ...(typeof block.id === 'string' ? [{ kind: 'timeBlock' as const, id: block.id }] : []),
      ...(typeof block.occurrenceId === 'string' ? [{ kind: 'occurrence' as const, id: block.occurrenceId }] : []),
    ];
  }
  function usesTaskWorkset(command: ToDooCommand) {
    return ['tasks', 'board', 'matrix', 'calendar', 'timeline', 'overview'].includes(state.query.view || '') ||
      ['create_task', 'update_task', 'change_recurrence', 'batch_tasks', 'save_outcome'].includes(command.action) ||
      (command.action === 'save_entity' || command.action === 'delete_entity') &&
        (taskWorksetKinds as readonly string[]).includes(command.payload.kind) ||
      command.action === 'import_entities' && command.payload.entities.some(entry =>
        (taskWorksetKinds as readonly string[]).includes(entry.kind));
  }
  async function commandSource(result: ToDooCommandResult, before: ToDooSnapshot,
    ticket: number, deferred: readonly DeferredReadback[] = []) {
    const source = clone(result.snapshot);
    const warning = '操作已保存，但部分记录暂时无法核对，请刷新后查看最新内容；当前输入仍保留。';
    for (const kind of Object.keys(TO_DOO_COLLECTIONS) as (keyof typeof TO_DOO_COLLECTIONS)[]) {
      const collection = TO_DOO_COLLECTIONS[kind];
      const receipts = result.changed.filter(row => row.kind === kind &&
        !deferred.some(owner => owner.kind === kind && owner.id === row.id));
      const entries = (source[collection] || []) as ToDooEntity[];
      const missing = receipts.filter(receipt => !entries.some(row =>
        row.id === receipt.id && row.revision === receipt.revision));
      // A different revision in a partial reply cannot stand in for this command's receipt.
      const missingIds = new Set(missing.map(receipt => receipt.id));
      (source[collection] as ToDooEntity[]) = entries.filter(row => !missingIds.has(row.id));
      for (const { values: part, url } of toDooIdQueryBatches(missing, row => row.id, ids =>
        '/api/to-doo/state?' + new URLSearchParams({ kind, ids: ids.join(','), limit: '100',
          filter: JSON.stringify({ includeDeleted: true, includeArchived: true }) }), { maxCount: 100 })) {
        try {
          const page = await request(url) as ToDooSnapshot;
          if (ticket !== generation || state.snapshot?.datasetId !== before.datasetId || page.datasetId !== before.datasetId) return undefined;
          for (const receipt of part) {
            const remote = (page[collection] as ToDooEntity[]).find(row => row.id === receipt.id);
            if (remote?.revision === receipt.revision) (source[collection] as ToDooEntity[]).push(clone(remote));
            else {
              state.localWarning = '操作已保存，但记录版本又有变化，请核对最新内容；当前输入仍保留。';
              for (const [draftKey, draft] of Object.entries(state.drafts))
                if (kind === 'task' && draft.task.id === receipt.id || kind === 'occurrence' && draft.occurrence?.id === receipt.id ||
                  kind === 'timeBlock' && draft.blocks.some(block => block.id === receipt.id)) markDraftConflict(draftKey);
            }
          }
        } catch {
          state.localWarning = warning;
          break;
        }
      }
    }
    return source;
  }
  /** A command's default page is not the current filtered task workset. */
  async function adoptCommandWorkset(result: ToDooCommandResult, before: ToDooSnapshot,
    ticket: number, deferred: readonly DeferredReadback[] = [], command?: ToDooCommand) {
    if (ticket !== generation || state.snapshot?.datasetId !== before.datasetId || result.snapshot.datasetId !== before.datasetId) return;
    const source = await commandSource(result, before, ticket, deferred);
    if (!source) return;
    const warning = '操作已保存，但部分记录暂时无法核对，请刷新后查看最新内容；当前输入仍保留。';
    const changedIds = new Set(result.changed.filter(row => row.kind === 'task').map(row => row.id));
    const returnedIds = new Set(result.ids);
    const knownIds = new Set(before.tasks.map(task => task.id));
    const tasks = new Map(before.tasks.map(task => [task.id, clone(task)]));
    for (const task of source.tasks)
      if (knownIds.has(task.id) || changedIds.has(task.id) || returnedIds.has(task.id)) tasks.set(task.id, clone(task));
    const missing = before.tasks.filter(task => !changedIds.has(task.id) && !source.tasks.some(row => row.id === task.id)).map(task => task.id);
    for (const { values: ids, url } of toDooIdQueryBatches(missing, id => id, ids =>
      '/api/to-doo/state?' + new URLSearchParams({ kind: 'task', ids: ids.join(','), limit: '100',
        filter: JSON.stringify({ includeDeleted: true, includeArchived: true }) }), { maxCount: 100 })) {
      try {
        const page = await request(url) as ToDooSnapshot;
        if (ticket !== generation || state.snapshot?.datasetId !== before.datasetId || page.datasetId !== before.datasetId) return;
        for (const id of ids) {
          const remote = page.tasks.find(task => task.id === id);
          if (remote) tasks.set(id, clone(remote)); else tasks.delete(id);
        }
      } catch {
        state.localWarning = warning;
        break;
      }
    }
    if (ticket !== generation || state.snapshot?.datasetId !== before.datasetId) return;
    const next = clone(source);
    next.tasks = [...tasks.values()];
    const taskIds = new Set(next.tasks.map(task => task.id));
    const occurrenceReceipts = new Set(result.changed.filter(row => row.kind === 'occurrence').map(row => row.id));
    const occurrences = new Map(before.occurrences.map(occurrence => [occurrence.id, clone(occurrence)]));
    for (const occurrence of source.occurrences)
      if (taskIds.has(occurrence.taskId) || occurrences.has(occurrence.id) || occurrenceReceipts.has(occurrence.id) || returnedIds.has(occurrence.id))
        occurrences.set(occurrence.id, clone(occurrence));
    next.occurrences = [...occurrences.values()].filter(occurrence => taskIds.has(occurrence.taskId) || returnedIds.has(occurrence.id));
    const occurrenceIds = new Set(next.occurrences.map(occurrence => occurrence.id));
    const blockReceipts = new Set(result.changed.filter(row => row.kind === 'timeBlock').map(row => row.id));
    const blocks = new Map(before.timeBlocks.map(block => [block.id, clone(block)]));
    for (const block of source.timeBlocks)
      if (block.occurrenceId && occurrenceIds.has(block.occurrenceId) || blocks.has(block.id) || blockReceipts.has(block.id) || returnedIds.has(block.id))
        blocks.set(block.id, clone(block));
    next.timeBlocks = [...blocks.values()];
    for (const kind of ['section', 'list'] as const) {
      const collection = TO_DOO_COLLECTIONS[kind];
      const values = new Map<string, ToDooEntity>((before[collection] as ToDooEntity[]).map(row => [row.id, clone(row)]));
      const changed = new Set(result.changed.filter(row => row.kind === kind).map(row => row.id));
      const related = new Set(next.tasks.map(task => kind === 'section' ? task.sectionId : task.listId));
      for (const row of source[collection])
        if (values.has(row.id) || changed.has(row.id) || related.has(row.id) || returnedIds.has(row.id)) values.set(row.id, clone(row));
      (next[collection] as ToDooEntity[]) = [...values.values()];
    }
    // A default receipt cannot own the current scope's pages or unrelated metadata.
    next.page = clone(before.page);
    next.collectionPages = clone(before.collectionPages || {});
    const structural = ['listId', 'parentTaskId', 'deletedAt', 'archivedAt', 'orderKey', 'priority', 'tagIds', 'importance', 'recurrence'];
    const coreChanged = !(command?.action === 'create_task' && state.query.sort !== 'recent') &&
      (result.changed.some(row => ['occurrence', 'timeBlock', 'outcome', 'record'].includes(row.kind)) ||
      result.changed.filter(row => row.kind === 'task').some(receipt => {
        const previous = before.tasks.find(row => row.id === receipt.id), updated = source.tasks.find(row => row.id === receipt.id);
        if (!previous) return true;
        if (state.query.sort === 'recent' || state.query.filter?.query || state.query.filter?.group) return true;
        if (command?.action === 'update_task') return structural.some(key => Object.hasOwn(command.payload.patch, key) &&
          fingerprint((previous as any)[key]) !== fingerprint((command.payload.patch as any)[key]));
        return !!updated && structural.some(key => fingerprint((previous as any)[key]) !== fingerprint((updated as any)[key]));
      }));
    if (!(await reconcileCommandMetadata(next, source, before, result, ticket, coreChanged, deferred))) return;
    const completed = completeCommandSnapshot(next, source, result);
    const visible = new Set(deriveToDooItems(next, state.query.filter || state.filter).map(item => item.task.id));
    const outside = next.tasks.filter(task => knownIds.has(task.id) && changedIds.has(task.id) && !visible.has(task.id));
    const outsideIds = new Set(outside.map(task => task.id));
    next.tasks = next.tasks.filter(task => !outsideIds.has(task.id));
    next.occurrences = next.occurrences.filter(occurrence => !outsideIds.has(occurrence.taskId));
    adopt(next);
    // Keep actual moved/deleted metadata available to guards without retaining those result rows.
    for (const task of outside) state.taskAncestors[task.id] = clone(task);
    retainCommandTaskMetadata(before, source, next);
    result.snapshot = completed;
  }
  const statisticsReadWarning = '操作已保存，但当前范围统计暂时无法核对，请刷新后查看。';
  // A status/record/draft warning has its own recovery path. An accepted scoped
  // summary only resolves the previous statistics warning, never another one.
  function confirmScopedStatistics(data: ToDooSnapshot) {
    if (state.localWarning !== statisticsReadWarning || !data.statistics) return;
    if ((state.query.from && state.query.from !== data.statistics.from) ||
        (state.query.to && state.query.to !== data.statistics.to)) return;
    state.localWarning = '';
  }
  /** Re-read only affected metadata windows; offset cursors must come from this query. */
  async function reconcileCommandMetadata(next: ToDooSnapshot, source: ToDooSnapshot,
    before: ToDooSnapshot, result: ToDooCommandResult, ticket: number, refreshCore = false,
    deferred: readonly DeferredReadback[] = [], attempt = 0) {
    const query = clone(state.query), queryKey = fingerprint(query);
    const current = () => ticket === generation && state.snapshot?.datasetId === before.datasetId &&
      fingerprint(state.query) === queryKey;
    const coreKinds = new Set<ToDooEntityKind>(['task', 'occurrence', 'timeBlock']);
    const observations = new Map<keyof typeof TO_DOO_COLLECTIONS, string>();
    let refreshedPrimary = false;
    const windowKey = (kind: keyof typeof TO_DOO_COLLECTIONS) => fingerprint({
      ids: (state.snapshot![TO_DOO_COLLECTIONS[kind]] as ToDooEntity[]).map(row => row.id),
      page: state.snapshot!.collectionPages?.[kind],
    });
    const inherited = new Set<ToDooEntityKind>();
    if (query.listIds !== undefined || query.filter?.listIds !== undefined) {
      const moved = (kind: 'task' | 'habit') => result.changed.filter(row => row.kind === kind).some(receipt => {
        const collection = TO_DOO_COLLECTIONS[kind];
        const previous = before[collection].find(row => row.id === receipt.id);
        const updated = source[collection].find(row => row.id === receipt.id);
        return !previous || !updated || previous.listId !== updated.listId || previous.deletedAt !== updated.deletedAt;
      });
      if (moved('task'))
        for (const kind of ['occurrence', 'timeBlock', 'focusSession', 'record', 'outcome', 'activity', 'reminderEvent'] as const) inherited.add(kind);
      if (moved('habit'))
        for (const kind of ['habitEntry', 'reminderEvent'] as const) inherited.add(kind);
    }
    for (const kind of Object.keys(TO_DOO_COLLECTIONS) as (keyof typeof TO_DOO_COLLECTIONS)[]) {
      if (coreKinds.has(kind) && !refreshCore && !inherited.has(kind)) continue;
      if (!current()) return false;
      const collection = TO_DOO_COLLECTIONS[kind];
      const cachedValues = new Map(((state.snapshot![collection] || []) as ToDooEntity[]).map(row => [row.id, clone(row)]));
      if (kind === 'list' || kind === 'section' || coreKinds.has(kind))
        for (const row of (next[collection] || []) as ToDooEntity[]) cachedValues.set(row.id, clone(row));
      const cached = [...cachedValues.values()];
      (next[collection] as ToDooEntity[]) = cached;
      const changed = result.changed.filter(row => row.kind === kind);
      const owners = new Set(changed.map(row => row.id));
      if (!result.changed.length)
        for (const row of (source[collection] || []) as ToDooEntity[])
          if (result.ids.includes(row.id)) owners.add(row.id);
      if (!owners.size && !(refreshCore && coreKinds.has(kind)) && !inherited.has(kind)) continue;
      const meta = state.snapshot!.collectionPages?.[kind] ||
        (state.snapshot!.page.kind === kind ? state.snapshot!.page : undefined);
      const scoped: ToDooQuery = meta
        ? { ...query, kind, limit: Math.min(500, meta.limit || query.limit || 200) }
        : { kind, limit: 100, filter: { includeArchived: true } };
      delete scoped.kinds;
      delete scoped.cursor;
      delete scoped.all;
      const ownsPrimary = !!meta && kind === 'task' && !query.kind && before.page.kind === null &&
        (!query.kinds || query.kinds.includes('task'));
      if (ownsPrimary) {
        delete scoped.kind;
        if (query.kinds) scoped.kinds = query.kinds;
      }
      const url = (value: ToDooQuery) => '/api/to-doo/state?' + new URLSearchParams(
        Object.entries(value).filter(([,entry]) => entry !== undefined).map(([key,entry]) => [key,
          Array.isArray(entry) ? entry.join(',') : typeof entry === 'object' ? JSON.stringify(entry) : String(entry)]),
      );
      const read = async (value: ToDooQuery) => {
        const data = await request(url(value)) as ToDooSnapshot;
        if (!current() || data.datasetId !== before.datasetId) throw Error('资料库或查询范围已变化');
        return data;
      };
      try {
        const values = new Map<string, ToDooEntity>();
        let page: ToDooSnapshot['page'] | undefined;
        let primaryPage: ToDooSnapshot['page'] | undefined;
        if (meta) {
          const target = Math.max(1, cached.length);
          const cursors = new Set<string>();
          for (let reads = 0; reads < 1000; reads++) {
            const data = await read(scoped);
            for (const row of (data[collection] || []) as ToDooEntity[]) values.set(row.id, clone(row));
            page = data.collectionPages?.[kind] || data.page;
            if (ownsPrimary) primaryPage = data.page;
            const continuation = ownsPrimary ? data.page : page;
            const desired = Math.max(target, (state.snapshot![collection] as ToDooEntity[]).length);
            if (!continuation.nextCursor || values.size >= desired) break;
            if (cursors.has(continuation.nextCursor)) throw Error('记录分页未前进');
            cursors.add(continuation.nextCursor);
            scoped.cursor = continuation.nextCursor;
            if (reads === 999) throw Error('记录窗口较大，请刷新后重试核对');
          }
        }
        // Keep known tail/detail rows only when a fresh scoped lookup still admits them.
        const known = new Set([...(state.snapshot![collection] as ToDooEntity[]).map(row => row.id), ...owners]);
        const unverified = new Set(deferred.filter(owner => owner.kind === kind).map(owner => owner.id));
        if (coreKinds.has(kind)) for (const receipt of changed)
          if (!((source[collection] || []) as ToDooEntity[]).some(row => row.id === receipt.id && row.revision === receipt.revision))
            unverified.add(receipt.id);
        const missing = [...known].filter(id => !values.has(id) &&
          (!meta || !query.ids || query.ids.includes(id)) &&
          !unverified.has(id));
        const lookup = { ...scoped };
        delete lookup.cursor;
        for (const { values: ids, url: path } of toDooIdQueryBatches(missing, id => id,
          ids => url({ ...lookup, ids, limit: 100 }), { maxCount: 100 })) {
          const data = await request(path) as ToDooSnapshot;
          if (!current() || data.datasetId !== before.datasetId) return false;
          for (const row of (data[collection] || []) as ToDooEntity[])
            if (ids.includes(row.id)) values.set(row.id, clone(row));
        }
        if (!current()) return false;
        if (coreKinds.has(kind)) {
          const protectedIds = new Set(deferred.filter(owner => owner.kind === kind).map(owner => owner.id));
          for (const receipt of changed)
            if (!((source[collection] || []) as ToDooEntity[]).some(row => row.id === receipt.id && row.revision === receipt.revision))
              protectedIds.add(receipt.id);
          for (const id of protectedIds) {
            const prior = cachedValues.get(id);
            if (prior) values.set(id, prior); else values.delete(id);
          }
          // Confirmed execution/plan details may intentionally sit outside the
          // visible date window. Keep those values without letting them own its cursor.
          if (kind !== 'task') for (const receipt of changed) {
            if (protectedIds.has(receipt.id) || values.has(receipt.id)) continue;
            const confirmed = cachedValues.get(receipt.id);
            if (confirmed?.revision === receipt.revision && !confirmed.deletedAt) values.set(confirmed.id, confirmed);
          }
        }
        (next[collection] as ToDooEntity[]) = [...values.values()];
        if (page) {
          next.collectionPages = { ...next.collectionPages, [kind]: clone(page) };
          if (before.page.kind === kind) { next.page = clone(page); refreshedPrimary = true; }
          else if (primaryPage) { next.page = clone(primaryPage); refreshedPrimary = true; }
        }
        observations.set(kind, windowKey(kind));
      } catch {
        if (!current()) return false;
        state.localWarning = '操作已保存，但当前记录窗口暂时无法读取，请重试核对；当前输入仍保留。';
        (next[collection] as ToDooEntity[]) = clone(state.snapshot![collection]) as ToDooEntity[];
      }
    }
    if (!current()) return false;
    // Statistics have the same filters/range as the live workset, never the receipt's default scope.
    const summary: ToDooQuery = { ...query, kinds: ['settings'], limit: 1 };
    delete summary.kind;
    delete summary.cursor;
    delete summary.all;
    let statisticsVerified = false;
    try {
      const params = new URLSearchParams(Object.entries(summary).filter(([,value]) => value !== undefined)
        .map(([key,value]) => [key, Array.isArray(value) ? value.join(',') : typeof value === 'object' ? JSON.stringify(value) : String(value)]));
      const data = await request('/api/to-doo/state?' + params) as ToDooSnapshot;
      if (!current() || data.datasetId !== before.datasetId) return false;
      next.statistics = clone(data.statistics);
      next.reminderUnreadCount = data.reminderUnreadCount;
      statisticsVerified = true;
    } catch {
      if (!current()) return false;
      // A default command receipt may cover a different reporting interval.
      next.statistics = clone(state.snapshot!.statistics);
      next.reminderUnreadCount = state.snapshot!.reminderUnreadCount;
      if (!state.localWarning) state.localWarning = statisticsReadWarning;
    }
    if (!current()) return false;
    if ([...observations].some(([kind,key]) => windowKey(kind) !== key)) {
      if (attempt < 2) return reconcileCommandMetadata(next, source, before, result, ticket, refreshCore, deferred, attempt + 1);
      state.localWarning = '操作已保存，但记录窗口仍在变化，请稍后刷新核对；当前输入仍保留。';
      return false;
    }
    // A same-generation collection append can finish while the scoped summary is pending.
    // Unaffected rows and their owned cursor always come from the latest accepted cache.
    for (const kind of Object.keys(TO_DOO_COLLECTIONS) as (keyof typeof TO_DOO_COLLECTIONS)[]) {
      if (observations.has(kind)) continue;
      const collection = TO_DOO_COLLECTIONS[kind];
      const latest = (state.snapshot![collection] || []) as ToDooEntity[];
      if (coreKinds.has(kind) && !refreshCore) {
        // Existing task read-back owns changed core rows; merge only late, unrelated additions.
        const known = new Set((before[collection] as ToDooEntity[]).map(row => row.id));
        const values = new Map(((next[collection] || []) as ToDooEntity[]).map(row => [row.id,row]));
        for (const row of latest) if (!known.has(row.id) && !values.has(row.id)) values.set(row.id, clone(row));
        (next[collection] as ToDooEntity[]) = [...values.values()];
      } else if (!result.changed.some(row => row.kind === kind)) (next[collection] as ToDooEntity[]) = clone(latest);
      const latestPage = state.snapshot!.collectionPages?.[kind];
      if (latestPage) next.collectionPages = { ...next.collectionPages, [kind]: clone(latestPage) };
    }
    if (!refreshedPrimary) next.page = clone(state.snapshot!.page);
    if (!current()) return false;
    if (statisticsVerified) confirmScopedStatistics(next);
    return true;
  }
  function completeCommandSnapshot(next: ToDooSnapshot, source: ToDooSnapshot, result: ToDooCommandResult) {
    const completed = clone(next);
    for (const kind of Object.keys(TO_DOO_COLLECTIONS) as (keyof typeof TO_DOO_COLLECTIONS)[]) {
      const collection = TO_DOO_COLLECTIONS[kind];
      const values = new Map(((completed[collection] || []) as ToDooEntity[]).map(row => [row.id, row]));
      for (const receipt of result.changed.filter(row => row.kind === kind)) {
        const confirmed = ((source[collection] || []) as ToDooEntity[])
          .find(row => row.id === receipt.id && row.revision === receipt.revision);
        if (confirmed) values.set(confirmed.id, clone(confirmed));
      }
      (completed[collection] as ToDooEntity[]) = [...values.values()];
    }
    return completed;
  }
  function retainCommandTaskMetadata(before: ToDooSnapshot, source: ToDooSnapshot, next: ToDooSnapshot) {
    const visible = new Set(next.tasks.map(task => task.id));
    for (const task of before.tasks)
      if (!visible.has(task.id)) state.taskAncestors[task.id] = clone(source.tasks.find(row => row.id === task.id) || task);
  }
  function captureCommandResultContext() {
    return { generation, datasetId: state.snapshot?.datasetId };
  }
  async function acceptCommandResult(result: ToDooCommandResult,
    context: ReturnType<typeof captureCommandResultContext>): Promise<boolean> {
    const before = state.snapshot, ticket = context.generation;
    if (!before || ticket !== generation || context.datasetId !== before.datasetId ||
      result.snapshot.datasetId !== context.datasetId) return false;
    const datasetId = before.datasetId;
    await adoptCommandWorkset(result, clone(before), ticket);
    if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return false;
    await restoreSelectedTaskContext();
    return true;
  }
  const hasUnsavedChanges = () =>
    !!state.pendingMutation ||
    Object.entries(state.newTaskDrafts).some(
      ([key, value]) => newSaved.get(key) !== fingerprint(value),
    ) ||
    Object.values(state.externalDirty).some(Boolean) ||
    Object.entries(state.drafts).some(([k, v]) => saved.get(k) !== fingerprint(v));
  function selectTask(id: string, occurrenceId?: string) {
    if (state.selectedTaskId !== id || occurrenceId !== undefined && state.selectedOccurrenceId !== occurrenceId)
      taskContextRead++;
    state.selectedTaskId = id;
    const data = taskDetail(id),
      task = data?.tasks.find((t) => t.id === id);
    const retained = occurrenceId && state.drafts[id + '@' + occurrenceId];
    const exact = data?.occurrences.find((o) => o.id === occurrenceId && o.taskId === id);
    const foreign = occurrenceId && data?.occurrences.some(o => o.id === occurrenceId && o.taskId !== id);
    const occurrence =
      (exact && !exact.deletedAt ? exact : null) ||
      // A bounded page omitting an execution is not evidence that it disappeared.
      (!exact && retained && retained.occurrence?.id === occurrenceId && retained.occurrence.taskId === id &&
        !retained.occurrence.deletedAt ? retained.occurrence : null) ||
      ((!occurrenceId || foreign) ? data?.occurrences
        .filter((o) => o.taskId === id && !o.deletedAt)
        .sort((a, b) => (a.scheduledDate || '').localeCompare(b.scheduledDate || ''))[0] : null) ||
      null;
    state.selectedOccurrenceId = retained ? occurrenceId : occurrence?.id || (!foreign ? occurrenceId : '') || '';
    syncSelectedConflict();
    if (!task) return;
    if (state.drafts[key()] && dirty()) return;
    const value = clone({
      task,
      occurrence,
      blocks:
        data?.timeBlocks.filter((b) => !b.deletedAt && b.occurrenceId === occurrence?.id) || [],
    });
    state.drafts[key()] = value;
    saved.set(key(), fingerprint(value));
  }
  function adopt(data: ToDooSnapshot, append = false) {
    const changedDataset = state.snapshot?.datasetId !== data.datasetId;
    if (changedDataset && state.snapshot) {
      cachedViews.clear();
      leaves.clear();
    }
    if (changedDataset || state.snapshot?.version !== data.version) state.taskAncestors = {};
    if (changedDataset) {
      state.listCatalog = [];
      state.listProgress = {};
    }
    if (changedDataset) {
      statusConfirmationGraphs.clear();
      persistRecovery();
      restoringRecovery = true;
      recoveryReadBlocked = false;
      legacySourceFingerprint = '';
      if (state.completionFeedback) state.notice = '';
      state.completionFeedback = null;
      completionUndo = undefined;
      pendingPlanCheckpoints.clear();
      pendingTaskCheckpoints.clear();
      pendingStatusReceipts.clear();
      state.drafts = {};
      state.draftRecurrenceScopes = {};
      state.newTaskDrafts = {};
      saved.clear();
      newSaved.clear();
      state.draftConflicts = [];
      state.conflictDraftKeys = [];
      state.conflictDraftKey = '';
      state.conflict = false;
      state.recoveredDraftKeys = [];
      state.unavailableDrafts = {};
      state.recoveryStatus = 'idle';
      state.selectedTaskId = '';
      state.selectedOccurrenceId = '';
      state.selectedIds = [];
      state.detail = null;
      state.detailPages = {};
      state.detailCollectionPages = {};
      state.pendingOperations = [];
      state.operationPage = null;
    }
    if (append && state.snapshot && !changedDataset) {
      const next = clone(data);
      next.collectionPages = { ...state.snapshot.collectionPages, ...data.collectionPages };
      const previousDay = state.snapshot.taskDay;
      if (previousDay && !next.taskDay) next.taskDay = previousDay;
      else if (previousDay && next.taskDay?.date === previousDay.date)
        next.taskDay.occurrenceIds = [...new Set([...previousDay.occurrenceIds, ...next.taskDay.occurrenceIds])];
      for (const collection of Object.values(TO_DOO_COLLECTIONS)) {
        const merged = new Map<string, ToDooEntity>(
          (state.snapshot[collection] as ToDooEntity[]).map((v) => [v.id, v]),
        );
        (data[collection] as ToDooEntity[]).forEach((v) => merged.set(v.id, v));
        (next[collection] as ToDooEntity[]) = [...merged.values()];
      }
      // A detail read can include extra tasks or a newer revision. It cannot
      // certify the original page for a delta from a different revision.
      if (state.snapshot.version === data.version) next.workspace = state.snapshot.workspace;
      state.snapshot = next;
    } else state.snapshot = data;
    if (changedDataset) {
      state.pendingMutation = null;
      state.pendingQuickCapture = null;
      restoreRecovery(data.datasetId);
      restoringRecovery = false;
    }
  }
  async function hydrateTaskDefinitions(ticket: number) {
    const datasetId = state.snapshot?.datasetId;
    const staged = new Map<string, ToDooTask>();
    const missing = [
      ...new Set(
        state.snapshot?.occurrences
          .map((o) => o.taskId)
          .filter((id) => !state.snapshot?.tasks.some((t) => t.id === id)) || [],
      ),
    ];
    for (const batch of toDooIdQueryBatches(missing, id => id,
      ids => '/api/to-doo/state?kind=task&ids=' + encodeURIComponent(ids.join(',')) + '&limit=200',
      { maxCount: 200 })) {
      const data = await request(batch.url) as ToDooSnapshot;
      if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return;
      if (data.datasetId !== datasetId) throw Error('资料库已变化，请重新载入任务');
      const requested = new Set(batch.values);
      for (const task of data.tasks)
        if (requested.has(task.id)) staged.set(task.id, clone(task));
    }
    if (ticket !== generation || state.snapshot?.datasetId !== datasetId || !state.snapshot) return;
    const current = state.snapshot;
    const needed = new Set(current.occurrences.map(row => row.taskId));
    const tasks = mergeMissingProjection(current.tasks, staged.values(), needed);
    // Lookup responses own entity values only. Keep the current scope/version,
    // cursors and statistics, including updates accepted while requests waited.
    if (tasks) state.snapshot = { ...current, tasks };
  }
  function mergeMissingProjection<T extends { id: string }>(current: T[], staged: Iterable<T>, needed: Set<string>) {
    const known = new Set(current.map(row => row.id));
    const additions = [...staged].filter(row => !known.has(row.id) && needed.has(row.id));
    return additions.length ? [...current, ...additions] : undefined;
  }
  async function hydrateExecutionReferences(ticket: number) {
    if (state.query.view && !['tasks', 'board', 'matrix', 'calendar', 'timeline', 'overview'].includes(state.query.view)) return;
    const datasetId = state.snapshot?.datasetId;
    const staged = new Map<string, ToDooOccurrence>();
    const known = new Set(state.snapshot?.occurrences.map(row => row.id));
    const missing = [...new Set(state.snapshot?.timeBlocks
      .filter(block => !block.deletedAt && block.occurrenceId && !known.has(block.occurrenceId))
      .map(block => block.occurrenceId!) ?? [])];
    const visibility = { includeArchived: !!state.query.filter?.includeArchived,
      includeDeleted: !!state.query.filter?.includeDeleted };
    for (const batch of toDooIdQueryBatches(missing, id => id, ids => '/api/to-doo/state?' +
      new URLSearchParams({ kind: 'occurrence', ids: ids.join(','), limit: '200', filter: JSON.stringify(visibility) }),
      { maxCount: 200 })) {
      const data = await request(batch.url) as ToDooSnapshot;
      if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return;
      if (data.datasetId !== datasetId) throw Error('资料库已变化，请重新载入日程');
      const requested = new Set(batch.values);
      for (const occurrence of data.occurrences)
        if (requested.has(occurrence.id)) staged.set(occurrence.id, clone(occurrence));
    }
    if (ticket !== generation || state.snapshot?.datasetId !== datasetId || !state.snapshot) return;
    const current = state.snapshot;
    const needed = new Set(current.timeBlocks.filter(block => !block.deletedAt && block.occurrenceId)
      .map(block => block.occurrenceId!));
    const occurrences = mergeMissingProjection(current.occurrences, staged.values(), needed);
    if (occurrences) state.snapshot = { ...current, occurrences };
  }
  function taskDefinitions() {
    return [
      ...new Map(
        [...Object.values(state.taskAncestors), ...(state.snapshot?.tasks ?? [])].map((task) => [
          task.id,
          task,
        ]),
      ).values(),
    ];
  }
  let catalogRead: Promise<void> | undefined;
  let catalogVersion = '';
  function taskLists() {
    return [
      ...new Map(
        [...state.listCatalog, ...(state.snapshot?.lists ?? [])].map((list) => [list.id, list]),
      ).values(),
    ].filter((list) => !list.deletedAt);
  }
  let requestedCatalogVersion = '';
  function rememberWindow(data: ToDooSnapshot) {
    const parents = new Set(data.workspace?.parentTaskIds);
    leaves = new Set(data.workspace ? data.tasks.filter(task => !parents.has(task.id)).map(task => task.id) : []);
    const filter = state.query.filter;
    if (!data.workspace || !data.collectionPages?.list || data.collectionPages.list.truncated ||
      state.query.listIds || filter?.listIds || filter?.group || filter?.includeArchived || filter?.includeDeleted) return;
    state.listCatalog = data.lists;
    state.listProgress = data.statistics.byList;
    catalogVersion = data.datasetId + ':' + data.version;
    state.catalogError = false;
  }
  function ensureListCatalog(): Promise<void> {
    if (!state.snapshot) return Promise.resolve();
    const wanted = state.snapshot?.datasetId + ':' + state.snapshot?.version;
    if (catalogRead) {
      // A mutation may arrive during a paginated read for the preceding revision.
      return requestedCatalogVersion === wanted ? catalogRead : catalogRead.then(() => ensureListCatalog());
    }
    if (catalogVersion === wanted) return Promise.resolve();
    requestedCatalogVersion = wanted;
    const dataset = state.snapshot?.datasetId;
    catalogRead = (async () => {
      const lists: ToDooEntityMap['list'][] = [];
      let progress: ToDooSnapshot['statistics']['byList'] = {};
      const seen = new Set<string>();
      let cursor: string | undefined, version: string | undefined;
      do {
        const query = new URLSearchParams({ kind: 'list', limit: '500' });
        if (cursor) query.set('cursor', cursor);
        const page = await request('/api/to-doo/state?' + query.toString());
        if (state.snapshot?.datasetId !== dataset) return;
        version ??= page.version;
        if (version !== page.version) throw Error('清单有更新，请重新打开菜单');
        progress = page.statistics?.byList ?? {};
        lists.push(...page.lists);
        cursor = page.page?.nextCursor || undefined;
        if (cursor && (seen.has(cursor) || seen.size >= 20))
          throw Error('清单较多，请先完成目录载入');
        if (cursor) seen.add(cursor);
      } while (cursor);
      if (state.snapshot?.version !== version) return;
      state.listCatalog = lists;
      state.listProgress = progress;
      state.catalogError = false;
      catalogVersion = dataset + ':' + version;
    })()
      .catch((cause) => {
        state.catalogError = true;
        state.error = cause instanceof Error ? cause.message : String(cause);
      })
      .finally(() => {
        catalogRead = undefined;
      });
    return catalogRead;
  }
  async function hydrateTaskAncestors(ticket: number) {
    const datasetId = state.snapshot?.datasetId;
    if (
      state.query.view &&
      !['tasks', 'board', 'matrix', 'calendar', 'timeline', 'overview'].includes(state.query.view)
    )
      return;
    const attempted = new Set<string>();
    const staged = new Map<string, ToDooTask>();
    for (let depth = 0; depth < 1024; depth++) {
      const known = [...new Map([...staged.values(), ...taskDefinitions()].map(task => [task.id, task])).values()];
      const ids = new Set(known.map((task) => task.id));
      const missing = [
        ...new Set(
          known
            .filter((task) => !task.sectionId)
            .map((task) => task.parentTaskId)
            .filter((id): id is string => !!id && !ids.has(id) && !attempted.has(id)),
        ),
      ];
      if (!missing.length) {
        if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return;
        const current = new Set(taskDefinitions().map(task => task.id));
        const additions = [...staged.values()].filter(task => !current.has(task.id));
        if (additions.length) state.taskAncestors = { ...state.taskAncestors,
          ...Object.fromEntries(additions.map(task => [task.id, task])) };
        return;
      }
      const version = state.snapshot?.version;
      for (const { values: part, url } of toDooIdQueryBatches(missing, id => id,
        ids => '/api/to-doo/state?kind=task&ids=' + encodeURIComponent(ids.join(',')) + '&limit=100',
        { maxCount: 100 })) {
        const data = await request(url);
        if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return;
        if (data.datasetId !== datasetId) throw Error('资料库已变化，请重新载入任务');
        if (data.version !== version) throw Error('任务分组有更新，请刷新后重试');
        part.forEach((id) => attempted.add(id));
        for (const task of data.tasks as ToDooTask[])
          if (part.includes(task.id)) staged.set(task.id, clone(task));
      }
    }
    throw Error('任务层级较深，请先展开对应父任务再重试');
  }
  // Always validate against the server's dataset/version before reusing a page.
  // Don't cache time-dependent notifications, overdue filters or manual refreshes.
  async function readView(params: URLSearchParams, reuse: boolean) {
    const key = '/api/to-doo/state?' + params;
    if (!options.workspace || !state.query.view || state.query.kind || state.query.kinds || state.query.cursor) {
      cancelView();
      return request(key) as Promise<ToDooSnapshot>;
    }
    const cacheable = !state.query.filter?.overdue && !state.query.filter?.group &&
      ['tasks', 'matrix', 'board', 'calendar', 'timeline', 'focus'].includes(state.query.view);
    const hit = reuse && cacheable ? cachedViews.get(key) : undefined;
    params.set('workspace', '1');
    if (hit && Date.now() - hit.at < 15000)
      params.set('cached', JSON.stringify([hit.data.datasetId, hit.data.version]));
    const url = '/api/to-doo/state?' + params;
    if (pendingView?.url !== url) {
      cancelView();
      pendingView = { url, controller: new AbortController() };
    }
    const owner = pendingView;
    try {
      const data = await request(url, 'GET', undefined, { signal: owner.controller.signal });
      if (data.unchanged && hit) return clone(hit.data);
      if (cacheable && data.workspace && pendingView === owner) {
        cachedViews.delete(key);
        if (cachedViews.size >= 4) cachedViews.delete(cachedViews.keys().next().value!);
        cachedViews.set(key, { data: clone(data), at: Date.now() });
      }
      return data as ToDooSnapshot;
    } finally {
      if (pendingView === owner) pendingView = undefined;
    }
  }
  function includeRelated(data: ToDooSnapshot) {
    if (data.workspace?.relatedTasks?.length) {
      data.tasks = [...data.tasks, ...data.workspace.relatedTasks];
      delete data.workspace.relatedTasks;
    }
    return data;
  }
  async function load(query: ToDooQuery = state.query, append = false, restoreWindow = false) {
    const previousQuery = state.query;
    const ticket = ++generation;
    state.loading = true;
    state.error = '';
    const filter = query.filter
      ? Object.fromEntries(
          Object.entries(query.filter).filter(
            ([, value]) => !Array.isArray(value) || value.length > 0,
          ),
        )
      : undefined;
    state.query = {
      ...query,
      ...(filter ? { filter } : {}),
      limit: Math.min(query.limit || 200, 500),
    };
    const params = new URLSearchParams();
    Object.entries(state.query).forEach(([k, v]) => {
      if (v !== undefined && k !== 'all')
        params.set(
          k,
          Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : String(v),
        );
    });
    try {
      if (restoreWindow && Object.keys(windowSizes).length)
        params.set('windowSizes', JSON.stringify(windowSizes));
      const data = includeRelated(await readView(params, !restoreWindow && query !== previousQuery));
      if (ticket === generation) {
        if (!append && !restoreWindow) windowSizes = {};
        adopt(data, append);
        if (!append) rememberWindow(data);
        if (pendingStatusReceipts.size) {
          const records = await readCommittedStatuses(state.snapshot!, ticket);
          if (ticket !== generation) return data as ToDooSnapshot;
          mergeCommittedStatuses(records);
        }
        await hydrateExecutionReferences(ticket);
        if (ticket !== generation || state.snapshot?.datasetId !== data.datasetId) return data as ToDooSnapshot;
        await hydrateTaskDefinitions(ticket);
        if (ticket !== generation || state.snapshot?.datasetId !== data.datasetId) return data as ToDooSnapshot;
        await hydrateTaskAncestors(ticket);
        if (ticket !== generation || state.snapshot?.datasetId !== data.datasetId) return data as ToDooSnapshot;
        await restoreSelectedTaskContext();
        if (!append && !state.query.cursor && ticket === generation && !state.error &&
            state.snapshot?.datasetId === data.datasetId)
          confirmScopedStatistics(data);
      }
      return data as ToDooSnapshot;
    } catch (e) {
      if (ticket === generation) state.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (ticket === generation) state.loading = false;
    }
  }
  // A task tree has a different scope and cursor from the list (e.g. Today
  // may exclude every child). Keep just the active tree and its loaded history.
  function taskDetail(id = state.selectedTaskId) {
    return state.detail?.taskId === id && state.detail.data.version === state.snapshot?.version
      ? state.detail.data : state.snapshot;
  }
  function retainDetail(id: string, data: ToDooSnapshot, append = false) {
    if (!options.workspace || data.datasetId !== state.snapshot?.datasetId) return;
    const prior = append && state.detail?.taskId === id ? state.detail.data : undefined;
    const next = { ...data };
    if (prior) {
      for (const name of Object.values(TO_DOO_COLLECTIONS)) {
        const rows = new Map<string, ToDooEntity>();
        for (const row of prior[name]) rows.set(row.id, row);
        for (const row of data[name]) rows.set(row.id, row);
        (next[name] as ToDooEntity[]) = [...rows.values()];
      }
    }
    state.detail = { taskId: id, data: next };
  }
  function updateDetail(source: ToDooSnapshot) {
    const detail = state.detail;
    if (!detail || detail.data.datasetId !== source.datasetId) return;
    // Include changed rows (even those which just left the list filter).
    // Unchanged detail rows must not be replaced with the visible list window.
    if (source.workspace?.baseVersion === detail.data.version) {
      retainDetail(detail.taskId, source, true);
    }
  }
  function adoptDetail(data: ToDooSnapshot, id?: string) {
    const page = state.snapshot?.page,
      collectionPages = state.snapshot?.collectionPages,
      statistics = state.snapshot?.statistics;
    adopt(data, true);
    if (state.snapshot && page) state.snapshot.page = page;
    if (state.snapshot) state.snapshot.collectionPages = collectionPages;
    if (state.snapshot && statistics) state.snapshot.statistics = statistics;
    if (id) {
      state.detailPages[id] = data.page;
      state.detailCollectionPages[id] = {
        ...state.detailCollectionPages[id],
        ...data.collectionPages,
      };
    }
  }
  async function ensureTask(id: string, cursor?: string, current: () => boolean = () => true, detailOnly = false) {
    const ticket = generation, datasetId = state.snapshot?.datasetId;
    const owns = () => ticket === generation && state.snapshot?.datasetId === datasetId && current();
    try {
      const data = (await request(
        '/api/to-doo/state?taskIds=' +
          encodeURIComponent(id) +
          '&includeTree=true&limit=500' +
          '&filter=' + encodeURIComponent(JSON.stringify({ includeArchived: true })) +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      )) as ToDooSnapshot;
      if (!owns()) return;
      if (datasetId && data.datasetId !== datasetId) throw Error('资料库已变化，请重新载入任务');
      retainDetail(id, data, !!cursor);
      if (detailOnly && state.snapshot?.workspace && data.version === state.snapshot.version) {
        state.detailPages[id] = data.page;
        state.detailCollectionPages[id] = data.collectionPages ?? {};
      } else adoptDetail(data, id);
      return data;
    } catch (e) {
      if (owns()) state.error = e instanceof Error ? e.message : String(e);
    }
  }
  async function ensureTaskContext(id: string, occurrenceId?: string, current: () => boolean = () => true, force = false) {
    const read = ++taskContextRead, ticket = generation, datasetId = state.snapshot?.datasetId;
    const selection = key();
    const owns = () => read === taskContextRead && ticket === generation &&
      state.snapshot?.datasetId === datasetId && key() === selection && current();
    const ready = () => !!state.snapshot?.tasks.some(task => task.id === id) &&
      (occurrenceId ? !!state.snapshot?.occurrences.some(o => o.id === occurrenceId && o.taskId === id && !o.deletedAt)
        : !!state.snapshot?.occurrences.some(o => o.taskId === id && !o.deletedAt));
    if (!force && ready()) return owns();
    const page = await ensureTask(id, undefined, owns, ready());
    if (!page || !owns()) return false;
    if (!page.tasks.some(task => task.id === id)) {
      state.error = '任务已变化或不可用，当前输入仍保留';
      return false;
    }
    if (occurrenceId && !page.occurrences.some(o => o.id === occurrenceId && o.taskId === id && !o.deletedAt)) {
      try {
        const query = new URLSearchParams({ kind: 'occurrence', ids: occurrenceId,
          filter: JSON.stringify({ includeDeleted: true, includeArchived: true }) });
        const exact = await request('/api/to-doo/state?' + query) as ToDooSnapshot;
        if (!owns()) return false;
        if (exact.datasetId !== datasetId) throw Error('资料库已变化，请重新载入任务');
        const occurrence = exact.occurrences.find(o => o.id === occurrenceId && o.taskId === id);
        if (!occurrence) throw Error('对应的任务执行记录已变化，当前输入仍保留');
        const outerPages = state.snapshot?.collectionPages;
        // This single-ID lookup is entity metadata, not a replacement for the
        // task graph's execution-history cursor or its collection totals.
        retainDetail(id, exact, true);
        adoptDetail(exact);
        if (state.snapshot) state.snapshot.collectionPages = outerPages;
        if (occurrence.deletedAt) {
          if (state.selectedTaskId === id && state.selectedOccurrenceId === occurrenceId)
            selectTask(id, occurrenceId);
          throw Error('对应的任务执行记录已删除，当前输入仍保留');
        }
      } catch (cause) {
        if (owns()) state.error = cause instanceof Error ? cause.message : String(cause);
        return false;
      }
    }
    return owns();
  }
  async function restoreSelectedTaskContext() {
    const id = state.selectedTaskId, occurrenceId = state.selectedOccurrenceId;
    if (!id || !taskContextVisible()) return;
    const current = () => taskContextVisible() && state.selectedTaskId === id && state.selectedOccurrenceId === occurrenceId;
    const stale = state.detail?.taskId === id && state.detail.data.version !== state.snapshot?.version;
    if (await ensureTaskContext(id, occurrenceId || undefined, current, stale) && current())
      selectTask(id, occurrenceId || undefined);
  }
  async function nextCollectionPage(kind: ToDooEntityKind, taskId?: string) {
    const meta = taskId
      ? state.detailCollectionPages[taskId]?.[kind]
      : state.snapshot?.collectionPages?.[kind];
    if (!meta?.nextCursor || state.collectionLoading) return;
    const ticket = generation, datasetId = state.snapshot?.datasetId;
    const query: ToDooQuery = taskId
      ? { taskIds: [taskId], includeTree: true, limit: 500, filter: { includeArchived: true } }
      : { ...state.query };
    delete query.kinds;
    Object.assign(query, { kind, limit: meta.limit, cursor: meta.nextCursor });
    const params = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => {
      if (v !== undefined)
        params.set(
          k,
          Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : String(v),
        );
    });
    if (!taskId && options.workspace) params.set('workspace', '1');
    state.collectionLoading = true;
    state.error = '';
    try {
      const data = includeRelated(await request('/api/to-doo/state?' + params.toString()));
      if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return;
      if (data.datasetId !== datasetId) throw Error('资料库已变化，请重新载入任务');
      if (!taskId && options.workspace) {
        // Include partial tail pages too, without advancing an unrelated collection.
        windowSizes[kind] = (windowSizes[kind] ?? meta.limit) + meta.limit;
        if (state.snapshot?.workspace && state.snapshot.version !== data.version &&
            withinWindowBudget()) {
          // Never label the old head with a newer tail's revision. A later
          // delta would otherwise silently reuse rows edited on another device.
          return load({ ...state.query, cursor: undefined }, false, true);
        }
        const parents = new Set(data.workspace?.parentTaskIds);
        if (data.workspace && state.snapshot?.version === data.version) {
          for (const row of data.tasks) if (!parents.has(row.id)) leaves.add(row.id);
        }
      }
      const outerPage = state.snapshot?.page,
        outerPages = { ...state.snapshot?.collectionPages };
      if (!taskId || !state.snapshot?.workspace || state.snapshot.version !== data.version)
        adoptDetail(data);
      if (taskId) {
        retainDetail(taskId, data, true);
        state.detailCollectionPages[taskId] = {
          ...state.detailCollectionPages[taskId],
          [kind]: data.collectionPages?.[kind] || data.page,
        };
        if (state.snapshot) state.snapshot.collectionPages = outerPages;
      }
      if (state.snapshot && outerPage) state.snapshot.page = outerPage;
      if (!taskId && state.snapshot) state.snapshot.collectionPages = {
        ...outerPages, [kind]: data.collectionPages?.[kind] || data.page,
      };
      await hydrateExecutionReferences(ticket);
      if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return data;
      await hydrateTaskDefinitions(ticket);
      if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return data;
      await hydrateTaskAncestors(ticket);
      if (ticket !== generation || state.snapshot?.datasetId !== datasetId) return data;
      await restoreSelectedTaskContext();
      return data;
    } catch (e) {
      state.error = e instanceof Error ? e.message : String(e);
    } finally {
      state.collectionLoading = false;
    }
  }
  async function loadPendingOperations(append = false) {
    if (state.operationLoading) return;
    const ticket = generation;
    state.operationLoading = true;
    state.operationError = '';
    try {
      const cursor = append ? state.operationPage?.nextCursor : null;
      const data = (await request(
        '/api/to-doo/state?kind=operation&limit=50' +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      )) as ToDooSnapshot;
      if (ticket !== generation) return;
      const values = new Map((append ? state.pendingOperations : []).map((o) => [o.id, o]));
      data.operations.forEach((o) => values.set(o.id, o));
      state.pendingOperations = [...values.values()].filter(
        (o) => !o.deletedAt && o.state !== 'completed',
      );
      state.operationPage = data.page;
    } catch (e) {
      if (ticket === generation) state.operationError = e instanceof Error ? e.message : String(e);
    } finally {
      state.operationLoading = false;
    }
  }
  const statusReadWarning =
    '任务状态已保存，但最新记录暂时无法读取。请刷新后核对，当前输入仍保留。';
  function statusReceiptConflict() {
    state.error = '任务状态已保存，但记录版本已变化。请核对最新内容，当前输入仍保留。';
    markDraftConflict(key());
  }
  async function readCommittedStatuses(data: ToDooSnapshot, ticket: number) {
    const records = new Map<string, ToDooOccurrence>();
    const entries = [...pendingStatusReceipts].filter(
      ([, entry]) => entry.datasetId === data.datasetId,
    );
    const missing: typeof entries = [];
    for (const [id, entry] of entries) {
      const row = data.occurrences.find((row) => row.id === id && row.revision === entry.revision);
      if (row) records.set(id, clone(row));
      else missing.push([id, entry]);
    }
    for (const { values: part, url } of toDooIdQueryBatches(missing, ([id]) => id, ids =>
      '/api/to-doo/state?' + new URLSearchParams({
        kinds: 'occurrence',
        ids: ids.join(','),
        filter: JSON.stringify({ includeDeleted: true, includeArchived: true }),
        limit: '50',
      }), { maxCount: 50 })) {
      try {
        const page = await request(url) as ToDooSnapshot;
        if (ticket !== generation || state.snapshot?.datasetId !== data.datasetId)
          return new Map<string, ToDooOccurrence>();
        if (page.datasetId !== data.datasetId)
          throw Error('资料库已变化，请重新载入后核对任务状态');
        for (const [id, entry] of part) {
          if (pendingStatusReceipts.get(id)?.revision !== entry.revision) continue;
          const row = page.occurrences.find((row) => row.id === id);
          if (row?.revision === entry.revision) records.set(id, clone(row));
          else {
            pendingStatusReceipts.delete(id);
            statusReceiptConflict();
          }
        }
      } catch {
        if (ticket === generation && state.snapshot?.datasetId === data.datasetId)
          state.localWarning = statusReadWarning;
        break;
      }
    }
    return records;
  }
  function checkpointStatusDrafts(records: Map<string, ToDooOccurrence>) {
    for (const [draftKey, current] of Object.entries(state.drafts)) {
      const remote = current.occurrence && records.get(current.occurrence.id);
      if (!remote) continue;
      const baseline = JSON.parse(saved.get(draftKey) || fingerprint(current)) as ToDooTaskDraft;
      checkpointSavedEntity(
        draftKey,
        baseline.occurrence || current.occurrence!,
        remote,
        'occurrence',
        baseline,
      );
    }
  }
  function mergeCommittedStatuses(records: Map<string, ToDooOccurrence>) {
    const accepted = new Map<string, ToDooOccurrence>();
    if (!state.snapshot) return accepted;
    const values = new Map(state.snapshot.occurrences.map((row) => [row.id, row]));
    for (const [id, row] of records) {
      const entry = pendingStatusReceipts.get(id);
      if (!entry || entry.datasetId !== state.snapshot.datasetId || entry.revision !== row.revision)
        continue;
      const current = values.get(id);
      if (
        current &&
        current.revision !== entry.revision &&
        current.revision !== entry.previousRevision
      ) {
        pendingStatusReceipts.delete(id);
        statusReceiptConflict();
        continue;
      }
      values.set(id, clone(row));
      accepted.set(id, row);
      pendingStatusReceipts.delete(id);
    }
    state.snapshot.occurrences = [...values.values()];
    checkpointStatusDrafts(accepted);
    if (!pendingStatusReceipts.size && state.localWarning === statusReadWarning)
      state.localWarning = '';
    return accepted;
  }
  // A single server response owns the scoped cursors, summary and changed
  // rows. Window sizes are independent of the signed continuation page sizes.
  function withinWindowBudget() {
    return Object.values(windowSizes).every(size => size <= 10000) &&
      Object.values(windowSizes).reduce((sum, n) => sum + n, 0) <= 30000;
  }
  function projectedView() {
    return options.workspace && state.snapshot?.workspace && withinWindowBudget() &&
      !state.loading && !state.collectionLoading && !state.query.cursor &&
      ['tasks', 'board', 'matrix', 'calendar', 'timeline', 'overview', 'focus'].includes(state.query.view || '') &&
      Object.keys(state.query).every(key => ['view', 'listIds', 'filter', 'limit', 'from', 'to'].includes(key) ||
        state.query[key as keyof ToDooQuery] === undefined);
  }
  function knownLeaf(taskId: string) {
    return projectedView() && leaves.has(taskId);
  }
  function commandScope(command: ToDooCommand) {
    const data = state.snapshot;
    if (!data || !projectedView()) return;
    if (!['create_task', 'update_task', 'set_occurrence_status', 'change_recurrence', 'batch_tasks',
      'save_entity', 'delete_entity', 'apply_template', 'preview_plan', 'apply_plan', 'materialize_occurrences',
      'save_outcome', 'import_entities'].includes(command.action)) return;
    return {
      datasetId: data.datasetId, version: data.version, query: clone(state.query),
      windowSizes: { ...windowSizes },
      requireLeaf: command.action === 'set_occurrence_status' && !command.payload.cascade &&
        command.payload.status === 'done',
    };
  }
  function applyWorkspaceReply(result: ToDooCommandResult, before: ToDooSnapshot) {
    const source = result.snapshot, scope = source.workspace!;
    const next = { ...source, workspace: { parentTaskIds: scope.parentTaskIds } };
    if (!scope.window || (scope.baseVersion && before.version !== scope.baseVersion)) return false;
    for (const collection of Object.values(TO_DOO_COLLECTIONS)) {
      const previous = toRaw(before[collection]) as ToDooEntity[];
      const changed = source[collection] as ToDooEntity[];
      const ids = scope.window[collection] || [];
      const byId = new Map<string, ToDooEntity>();
      if (scope.baseVersion) {
        if (collection === 'tasks') {
          // A filtered completion can temporarily remove the task; undo
          // brings it back with the same definition and a new execution.
          for (const task of Object.values(state.taskAncestors)) byId.set(task.id, task);
        }
        for (const row of previous) byId.set(row.id, row);
      }
      for (const row of changed) byId.set(row.id, row);
      const rows: ToDooEntity[] = [];
      for (const id of ids) {
        const value = byId.get(id);
        // Deletion may pull a previously unseen row onto the last visible page.
        if (!value) return false;
        rows.push(value);
      }
      (next[collection] as ToDooEntity[]) = rows.length === previous.length &&
        rows.every((row, i) => row === previous[i]) ? previous : rows;
    }
    updateDetail(source);
    adopt(next);
    rememberWindow(next);
    retainCommandTaskMetadata(before, source, next);
    // Consumers of a receipt also need confirmed rows outside the filter.
    const receipt = { ...next };
    for (const collection of Object.values(TO_DOO_COLLECTIONS)) {
      const visible = new Set(next[collection].map(row => row.id));
      const extra = source[collection].filter(row => !visible.has(row.id));
      if (extra.length) (receipt[collection] as ToDooEntity[]) = [...next[collection], ...extra];
    }
    result.snapshot = receipt;
    return true;
  }
  function execute(...args: Parameters<typeof runCommand>) {
    if (!options.workspace || state.busy || state.preparingTaskAction) return runCommand(...args);
    const work = runCommand(...args);
    writing = work;
    return work.finally(() => { if (writing === work) writing = undefined; });
  }

  async function runCommand(input: ToDooInput, notice = '已保存', taskSaveWindow?: {
    snapshot: ToDooSnapshot; draftKey: string; submitted: ToDooTask;
  }, deferred: readonly DeferredReadback[] = [], captureDraft?: ToDooNewTaskDraft) {
    if (state.busy || state.preparingTaskAction) return;
    cancelView();
    // Only the latest write can offer an undo; this state is never recovery data.
    state.completionFeedback = null;
    completionUndo = undefined;
    const parsedInput = toDooCommandSchema.safeParse({ ...input, requestId: 'pending' });
    const normalized: ToDooInput = parsedInput.success
      ? ({ action: parsedInput.data.action, payload: parsedInput.data.payload } as ToDooInput)
      : input;
    if (
      state.pendingMutation &&
      fingerprint({
        action: state.pendingMutation.action,
        payload: state.pendingMutation.payload,
      }) !== fingerprint(normalized)
    ) {
      state.error = '尚有结果待核对的原操作，请先重试原操作，再提交不同内容。';
      state.notice = '';
      return;
    }
    const command =
      state.pendingMutation || ({ ...normalized, requestId: crypto.randomUUID() } as ToDooCommand);
    const workspace = commandScope(command);
    const commandWindow = workspace ? state.snapshot! : taskSaveWindow?.snapshot ||
      (state.snapshot && usesTaskWorkset(command) ? clone(state.snapshot) : undefined);
    const metadataWindow = commandWindow || (state.snapshot ? clone(state.snapshot) : undefined);
    const commandQuery = fingerprint(state.query);
    const affectedDraftKeys = Object.entries(state.drafts).filter(([, value]) => {
      if (command.action === 'update_task') return value.task.id === command.payload.id;
      if (command.action === 'change_recurrence') return value.task.id === command.payload.taskId;
      if (command.action === 'set_occurrence_status') return value.occurrence?.id === command.payload.id;
      if (command.action === 'save_entity') return command.payload.kind === 'task'
        ? value.task.id === command.payload.entity.id : command.payload.kind === 'occurrence'
          ? value.occurrence?.id === command.payload.entity.id : command.payload.kind === 'timeBlock'
            && value.blocks.some((block) => block.id === command.payload.entity.id);
      if (command.action === 'batch_tasks') return command.payload.ids.includes(value.task.id);
      return false;
    }).map(([draftKey]) => draftKey);
    const statusBefore =
      command.action === 'set_occurrence_status' && state.snapshot
        ? workspace ? state.snapshot : clone({
            datasetId: state.snapshot.datasetId,
            tasks: state.snapshot.tasks,
            occurrences: state.snapshot.occurrences,
            timeBlocks: state.snapshot.timeBlocks,
          })
        : undefined;
    const completion = (() => {
      if (command.action !== 'set_occurrence_status' || command.payload.status !== 'done') return;
      const occurrence = state.snapshot?.occurrences.find((row) => row.id === command.payload.id);
      const task = occurrence && taskDefinitions().find((row) => row.id === occurrence.taskId);
      if (!occurrence || !task || !state.snapshot) return;
      return {
        datasetId: state.snapshot.datasetId,
        taskId: task.id,
        occurrenceId: occurrence.id,
        title: task.title,
        previousStatus: occurrence.status,
        simple:
          !command.payload.cascade &&
          occurrence.status !== 'done' &&
          !task.recurrence &&
          !task.parentTaskId &&
          !occurrence.parentOccurrenceId,
      };
    })();
    if (!state.pendingMutation) {
      const source = captureDraft && Object.entries(state.newTaskDrafts).find(([, entry]) => entry === captureDraft);
      state.pendingQuickCapture = source
        ? { requestId: command.requestId, draftKey: source[0], fingerprint: fingerprint(source[1]) }
        : null;
    }
    state.pendingMutation = command;
    persistRecovery();
    state.busy = true;
    state.error = '';
    syncSelectedConflict();
    state.notice = '';
    const ticket = ++generation;
    state.loading = false;
    try {
      const result = (await request('/api/to-doo/commands', 'POST', workspace ? { ...command, workspace } : command)) as ToDooCommandResult;
      if (command.action === 'create_task' && commandWindow &&
          (commandWindow.datasetId !== result.snapshot.datasetId || state.snapshot?.datasetId !== commandWindow.datasetId)) return;
      const capture = state.pendingQuickCapture;
      if (command.action === 'create_task' && capture?.requestId === command.requestId) {
        // A confirmed receipt clears only the original, unedited text, even after a reload.
        if (fingerprint(state.newTaskDrafts[capture.draftKey]) === capture.fingerprint) {
          delete state.newTaskDrafts[capture.draftKey];
          newSaved.delete(capture.draftKey);
        }
        state.pendingQuickCapture = null;
      }
      if (taskSaveWindow && command.action === 'update_task' && result.snapshot.datasetId === taskSaveWindow.snapshot.datasetId) {
        const revision = result.changed.find(row => row.kind === 'task' && row.id === command.payload.id)?.revision;
        if (revision && state.snapshot?.datasetId === result.snapshot.datasetId) {
          pendingTaskCheckpoints.set(taskSaveWindow.draftKey, { draftKey: taskSaveWindow.draftKey,
            datasetId: result.snapshot.datasetId, submitted: clone(taskSaveWindow.submitted), revision });
          // Persist a confirmed receipt before any follow-up GET. A reload must only verify it.
          state.pendingMutation = null;
          persistRecovery();
        }
      }
      if (
        command.action === 'set_occurrence_status' &&
        state.pendingMutation?.requestId === command.requestId
      ) {
        // The write is confirmed. A failed follow-up read must never replay it.
        state.pendingMutation = null;
        persistRecovery();
      }
      if (commandWindow && command.action !== 'set_occurrence_status' && state.pendingMutation?.requestId === command.requestId) {
        state.pendingMutation = null;
        persistRecovery();
      }
      if (metadataWindow && result.snapshot.datasetId === metadataWindow.datasetId &&
          state.pendingMutation?.requestId === command.requestId) {
        // A confirmed write must never be replayed just because its scoped read-back fails.
        state.pendingMutation = null;
        persistRecovery();
      }
      if (metadataWindow && ticket === generation && state.snapshot?.datasetId === metadataWindow.datasetId &&
          result.snapshot.datasetId === metadataWindow.datasetId &&
          metadataWindow.settings.timeZone !== result.snapshot.settings.timeZone) {
        // Time-zone changes alter implicit calendar windows; obtain a new proper scope.
        const loaded = await load({ ...state.query, cursor: undefined });
        if (loaded && state.snapshot?.datasetId === metadataWindow.datasetId &&
            state.snapshot.settings.timeZone === result.snapshot.settings.timeZone) result.snapshot = clone(state.snapshot);
        else if (state.snapshot?.datasetId === metadataWindow.datasetId) {
          state.localWarning = '新时区已保存，但当前查询范围暂时无法载入，请刷新后核对；原输入仍保留。';
          state.snapshot.page = { ...state.snapshot.page, nextCursor: null };
          state.snapshot.collectionPages = Object.fromEntries(Object.entries(state.snapshot.collectionPages || {})
            .map(([kind,page]) => [kind, page && { ...page, nextCursor: null }]));
        }
        state.notice = notice;
        return result;
      }
      const scopedReply = !!(workspace && result.snapshot.workspace?.window);
      if (scopedReply && (ticket !== generation || fingerprint(state.query) !== commandQuery ||
          state.snapshot?.datasetId !== result.snapshot.datasetId)) return result;
      let statusRecords = new Map<string, ToDooOccurrence>();
      if (statusBefore) {
        if (
          state.snapshot?.datasetId !== statusBefore.datasetId ||
          result.snapshot.datasetId !== statusBefore.datasetId
        )
          return result;
        for (const changed of result.changed.filter((row) => row.kind === 'occurrence'))
          pendingStatusReceipts.set(changed.id, {
            datasetId: statusBefore.datasetId,
            revision: changed.revision,
            previousRevision: statusBefore.occurrences.find((row) => row.id === changed.id)
              ?.revision,
          });
        statusRecords = await readCommittedStatuses(result.snapshot, ticket);
        if (state.snapshot?.datasetId !== statusBefore.datasetId) return result;
        if (scopedReply && ticket === generation) {
          if (!applyWorkspaceReply(result, metadataWindow!)) await load({ ...state.query, cursor: undefined }, false, true);
        } else if (ticket === generation) {
          const source = await commandSource(result, metadataWindow!, ticket);
          if (!source) return result;
          const next = clone(source);
          for (const [kind, collection] of [
            ['task', 'tasks'],
            ['occurrence', 'occurrences'],
            ['timeBlock', 'timeBlocks'],
          ] as const) {
            const changedIds = new Set(
              result.changed.filter((row) => row.kind === kind).map((row) => row.id),
            );
            const values = new Map<string, ToDooEntity>(
              (statusBefore[collection] as ToDooEntity[])
                .filter((row) => !changedIds.has(row.id))
                .map((row) => [row.id, row]),
            );
            (next[collection] as ToDooEntity[]).forEach((row) => values.set(row.id, row));
            // Keep the last readable fields when a confirmed write's read-back is unavailable.
            if (kind === 'occurrence')
              for (const row of statusBefore.occurrences)
                if (!values.has(row.id) && !statusRecords.has(row.id)) values.set(row.id, row);
            if (kind === 'occurrence') statusRecords.forEach((row) => values.set(row.id, row));
            (next[collection] as ToDooEntity[]) = [...values.values()];
          }
          next.page = clone(metadataWindow!.page);
          next.collectionPages = clone(metadataWindow!.collectionPages || {});
          if (!(await reconcileCommandMetadata(next, source, metadataWindow!, result, ticket, true))) return result;
          adopt(next);
          retainCommandTaskMetadata(metadataWindow!, source, next);
        }
        if (ticket === generation) mergeCommittedStatuses(statusRecords);
      } else if (scopedReply) {
        if (!applyWorkspaceReply(result, metadataWindow!)) await load({ ...state.query, cursor: undefined }, false, true);
      } else if (commandWindow)
        await adoptCommandWorkset(result, commandWindow, ticket, [
          ...deferred,
          ...(taskSaveWindow ? [{ kind: 'task' as const, id: taskSaveWindow.submitted.id }] : []),
        ], command);
      else if (metadataWindow) {
        if (ticket !== generation || state.snapshot?.datasetId !== metadataWindow.datasetId ||
            result.snapshot.datasetId !== metadataWindow.datasetId || fingerprint(state.query) !== commandQuery) {
          if (result.snapshot.datasetId === metadataWindow.datasetId && state.pendingMutation?.requestId === command.requestId) {
            state.pendingMutation = null;
            persistRecovery();
          }
          return;
        }
        const source = await commandSource(result, metadataWindow, ticket, deferred);
        if (!source) return;
        const next = clone(state.snapshot!);
        next.version = source.version;
        next.now = source.now;
        if (result.changed.some(row => row.kind === 'settings') || result.ids.includes(source.settings.id))
          next.settings = clone(source.settings);
        if (!(await reconcileCommandMetadata(next, source, metadataWindow, result, ticket))) return;
        if (ticket !== generation || state.snapshot?.datasetId !== metadataWindow.datasetId) return;
        adopt(next);
        result.snapshot = completeCommandSnapshot(next, source, result);
      } else adopt(result.snapshot);
      if (scopedReply && state.detail && state.detail.data.version !== state.snapshot?.version) {
        // A concurrent edit or replay has no matching delta baseline.
        if (state.detail.taskId === state.selectedTaskId && taskContextVisible())
          await restoreSelectedTaskContext();
        else state.detail = null;
      }
      if (command.action === 'set_occurrence_status') {
        const affected = new Set([
          command.payload.id,
          ...result.changed
            .filter((change) => change.kind === 'occurrence')
            .map((change) => change.id),
        ]);
        // Transports without per-entity receipts retain the existing snapshot behavior.
        const withoutReceipts = new Map(
          state.snapshot?.occurrences
            .filter(
              (row) =>
                affected.has(row.id) &&
                !result.changed.some(
                  (change) => change.kind === 'occurrence' && change.id === row.id,
                ),
            )
            .map((row) => [row.id, row]),
        );
        checkpointStatusDrafts(withoutReceipts);
      }
      if (command.action !== 'set_occurrence_status') {
        state.pendingMutation = null;
        persistRecovery();
      }
      state.preview = result.preview || null;
      state.notice = notice;
      const completed = result.changed.find(
        (row) => row.kind === 'occurrence' && row.id === completion?.occurrenceId,
      );
      if (completion && completed && state.snapshot?.datasetId === completion.datasetId) {
        const changedOccurrences = new Set(
          result.changed.filter((row) => row.kind === 'occurrence').map((row) => row.id),
        );
        const undoable =
          completion.simple &&
          changedOccurrences.size === 1 &&
          !state.conflict &&
          statusRecords.get(completion.occurrenceId)?.revision === completed.revision;
        state.completionFeedback = {
          title: completion.title,
          taskId: completion.taskId,
          occurrenceId: completion.occurrenceId,
          undoable,
        };
        if (undoable)
          completionUndo = {
            datasetId: completion.datasetId,
            occurrenceId: completion.occurrenceId,
            expectedRevision: completed.revision,
            previousStatus: completion.previousStatus,
            title: completion.title,
          };
        state.notice = `已完成「${completion.title}」`;
      }
      try {
        await hydrateTaskAncestors(generation);
      } catch (cause) {
        state.localWarning =
          '操作已保存，但分组信息暂时无法读取：' +
          (cause instanceof Error ? cause.message : String(cause));
      }
      return result;
    } catch (e) {
      if (command.action === 'create_task' && commandWindow && state.snapshot?.datasetId !== commandWindow.datasetId) return;
      if (metadataWindow && (ticket !== generation || state.snapshot?.datasetId !== metadataWindow.datasetId ||
          fingerprint(state.query) !== commandQuery)) {
        const status = (e as { status?: number }).status;
        if (status && status >= 400 && status < 500 && state.pendingMutation?.requestId === command.requestId) {
          state.pendingMutation = null;
          persistRecovery();
        }
        return;
      }
      state.error = e instanceof Error ? e.message : String(e);
      const status = (e as { status?: number }).status;
      if (status && status >= 400 && status < 500) {
        if (state.pendingQuickCapture?.requestId === command.requestId) state.pendingQuickCapture = null;
        state.pendingMutation = null;
        persistRecovery();
      }
      if (/版本|冲突/.test(state.error) || (e as { status?: number }).status === 409)
        affectedDraftKeys.forEach(markDraftConflict);
    } finally {
      state.busy = false;
    }
  }
  async function undoCompletion() {
    const undo = completionUndo;
    if (
      !undo ||
      !state.completionFeedback?.undoable ||
      state.snapshot?.datasetId !== undo.datasetId ||
      state.busy ||
      state.pendingMutation
    )
      return;
    return execute(
      {
        action: 'set_occurrence_status',
        payload: {
          id: undo.occurrenceId,
          expectedRevision: undo.expectedRevision,
          status: undo.previousStatus,
          cascade: false,
        },
      },
      `已撤销「${undo.title}」的完成`,
    );
  }
  async function createTask(payload: Extract<ToDooCommand, { action: 'create_task' }>['payload'], captureDraft?: ToDooNewTaskDraft) {
    const quickCapture = !!captureDraft || !!state.pendingQuickCapture;
    const datasetId = state.snapshot?.datasetId;
    const submittedDrafts = new Map(
      Object.entries(state.newTaskDrafts).map(([key, draft]) => [key, fingerprint(draft)]),
    );
    const result = await execute({ action: 'create_task', payload }, captureDraft ? '' : '任务已创建', undefined, [], captureDraft);
    if (datasetId && (state.snapshot?.datasetId !== datasetId || result && result.snapshot.datasetId !== datasetId)) return;
    const taskId = result?.ids.find((id) => result.snapshot.tasks.some((t) => t.id === id)) ||
      result?.ids.find((id) => result.changed.some(row => row.kind === 'task' && row.id === id));
    if (taskId && !quickCapture) selectTask(taskId);
    if (result && !quickCapture) {
      for (const [key, d] of Object.entries(state.newTaskDrafts)) {
        if (
          submittedDrafts.get(key) === fingerprint(d) &&
          d.title.trim() === payload.title &&
          d.description === (payload.description || '') &&
          d.criteria === (payload.criteria || '') &&
          d.listId === (payload.listId || null) &&
          d.parentTaskId === (payload.parentTaskId || null) &&
          (d.sectionId ?? null) === (payload.sectionId ?? null) &&
          d.dueDate === (payload.due?.date || '') &&
          d.planDate === (payload.plan?.date || '') &&
          fingerprint(d.tagIds) === fingerprint(payload.tagIds || []) &&
          d.priority === (payload.priority || 'none') &&
          d.initialStatus === (payload.initialStatus || 'todo') &&
          fingerprint(d.reminders) === fingerprint(payload.reminders || []) &&
          d.frequency === (payload.recurrence?.frequency || null) &&
          (d.estimate === '' ? null : d.estimate) === (payload.estimateMinutes ?? null) &&
          (!d.dueDate || (d.dueTime || null) === (payload.due?.time || null)) &&
          (!d.dueTime || (d.dueTimeMode ?? 'fixed') === (payload.due?.timeMode ?? 'fixed')) &&
          (!d.planDate || (d.planTime || null) === (payload.plan?.time || null)) &&
          (!d.planTime || (d.planTimeMode ?? 'fixed') === (payload.plan?.timeMode ?? 'fixed')) &&
          (!d.frequency ||
            (d.recurrenceId === payload.recurrence?.id &&
              (!payload.recurrence?.time ||
                toDooDraftRecurrenceMode(d) === (payload.recurrence.timeMode ?? 'fixed')) &&
              fingerprint(d.weekdays) === fingerprint(payload.recurrence?.weekdays || [])))
        ) {
          delete state.newTaskDrafts[key];
          newSaved.delete(key);
        }
      }
      persistRecovery();
    }
    return result;
  }
  async function saveTask(scope?: 'all' | 'future') {
    let value = draft();
    if (!value || !validateTaskDraft()) return;
    const draftKey = key(),
      datasetId = state.snapshot?.datasetId;
    scope ??= getDraftRecurrenceScope(draftKey);
    setDraftRecurrenceScope(scope, draftKey);
    const resumedTask = pendingTaskCheckpoints.get(draftKey);
    if (resumedTask) {
      const baseline = JSON.parse(saved.get(draftKey) || fingerprint(value)) as ToDooTaskDraft;
      if (!(await resumeTaskCheckpoint(resumedTask, baseline))) return;
      value = state.drafts[draftKey];
      if (!value || state.snapshot?.datasetId !== datasetId) return;
      if (saved.get(draftKey) === fingerprint(value)) {
        delete state.drafts[draftKey];
        delete state.draftRecurrenceScopes[draftKey];
        state.recoveredDraftKeys = state.recoveredDraftKeys.filter(entry => entry !== draftKey);
        if (key() === draftKey) selectTask(value.task.id, value.occurrence?.id);
        state.notice = '任务已保存';
        persistRecovery();
        return { transactionId: null, replayed: true, ids: [resumedTask.submitted.id],
          changed: [{ kind: 'task' as const, id: resumedTask.submitted.id, revision: resumedTask.revision }], snapshot: state.snapshot! };
      }
    }
    if (state.recoveredDraftKeys.includes(draftKey)) {
      if (!(await rebaseDraft(draftKey))) return;
      value = state.drafts[draftKey];
      if (!value || state.snapshot?.datasetId !== datasetId) return;
    }
    if (state.unavailableDrafts[draftKey] || state.draftConflicts.some((entry) => entry.draftKey === draftKey) ||
      state.conflictDraftKeys.includes(draftKey)) {
      state.error = state.unavailableDrafts[draftKey] || '请先比较最新版本并选择冲突字段，再保存任务';
      syncSelectedConflict();
      return;
    }
    if (pendingStatusReceipts.size && state.snapshot) {
      const records = await readCommittedStatuses(state.snapshot, generation);
      mergeCommittedStatuses(records);
      if (pendingStatusReceipts.has(value.occurrence?.id || '') || state.conflict) return;
      if (state.snapshot?.datasetId !== datasetId || state.drafts[draftKey] !== value) return;
    }
    const pendingPlans = [...pendingPlanCheckpoints.values()].filter(
      (entry) => entry.draftKey === draftKey,
    );
    if (pendingPlans.length) {
      const baseline = JSON.parse(saved.get(draftKey) || fingerprint(value)) as ToDooTaskDraft;
      for (const entry of pendingPlans) if (!(await resumePlanCheckpoint(entry, baseline))) return;
    }
    if (value.task.recurrence) {
      value.task.recurrence.time ||= null;
      value.task.recurrence.until ||= null;
      value.task.recurrence.count ||= null;
    }
    const submitted = clone(value),
      baseline = JSON.parse(saved.get(draftKey) || fingerprint(value)) as ToDooTaskDraft;
    const structuralMove = submitted.task.listId !== baseline.task.listId ||
      submitted.task.parentTaskId !== baseline.task.parentTaskId;
    if (structuralMove) {
      const blockers = await prepareTaskAction([submitted.task.id], true);
      if (!blockers || state.snapshot?.datasetId !== datasetId) return;
      if (blockers.some((entry) => entry.key !== draftKey || entry.kind === 'new')) {
        state.error = '移动范围内还有其他未保存的任务，请先处理这些草稿';
        return;
      }
    }
    const {
      id,
      revision,
      createdAt,
      updatedAt,
      deletedAt,
      recurrence,
      recurrenceHistory,
      ...patch
    } = submitted.task;
    if (structuralMove) {
      delete (patch as Partial<ToDooTask>).listId;
      delete (patch as Partial<ToDooTask>).parentTaskId;
      delete (patch as Partial<ToDooTask>).sectionId;
    }
    const taskSubmitted = {
      ...submitted.task,
      ...(structuralMove ? { listId: baseline.task.listId, parentTaskId: baseline.task.parentTaskId,
        sectionId: baseline.task.sectionId } : {}),
      recurrence: baseline.task.recurrence,
      recurrenceHistory: baseline.task.recurrenceHistory,
    };
    const result = resumedTask && fingerprint(taskSubmitted) === fingerprint(baseline.task)
      ? { transactionId: null, replayed: true, ids: [id],
          changed: [{ kind: 'task' as const, id, revision: baseline.task.revision }], snapshot: state.snapshot! }
      : await execute({ action: 'update_task', payload: { id, expectedRevision: revision, patch } }, '',
          state.snapshot ? { snapshot: clone(state.snapshot), draftKey, submitted: taskSubmitted } : undefined);
    if (!result) return;
    const ownRevisions = new Map(result.changed.map((c) => [c.id, c.revision]));
    if (!(await checkpointCommittedTask(draftKey, taskSubmitted, baseline, result))) return;
    let fresh = state.snapshot?.tasks.find((t) => t.id === id);
    if (structuralMove) {
      const moved = await moveTasks([id], submitted.task.listId, {
        excludeDraftKey: draftKey, parentTaskId: submitted.task.parentTaskId });
      if (!moved) {
        state.error = '任务内容已保存，移动尚未完成：' + (state.error || '请重试移动');
        return;
      }
      moved.changed.forEach((entry) => ownRevisions.set(entry.id, entry.revision));
      fresh = state.snapshot?.tasks.find((task) => task.id === id);
      if (!(await checkpointCommittedTask(draftKey, { ...submitted.task, recurrence: baseline.task.recurrence,
        recurrenceHistory: baseline.task.recurrenceHistory }, baseline, moved))) return;
      fresh = state.snapshot?.tasks.find(task => task.id === id);
    }
    if (
      submitted.occurrence &&
      fingerprint(baseline?.occurrence) !== fingerprint(submitted.occurrence)
    ) {
      const changed = await saveEntity(
        'occurrence',
        submitted.occurrence,
        ownRevisions.get(submitted.occurrence.id) || submitted.occurrence.revision,
        '',
      );
      if (!changed) return;
      checkpointSavedEntity(
        draftKey,
        submitted.occurrence,
        state.snapshot?.occurrences.find((o) => o.id === submitted.occurrence!.id),
        'occurrence',
        baseline,
      );
    }
    for (const block of submitted.blocks) {
      if (fingerprint(baseline?.blocks.find((b) => b.id === block.id)) === fingerprint(block))
        continue;
      const changed = await saveEntity('timeBlock', block, block.revision || undefined, '', planReadbackOwner(block));
      if (!changed) return;
      if (!(await checkpointCommittedPlan(draftKey, block, baseline, changed))) return;
    }
    // Commit instance edits first so recurrence changes preserve those explicitly edited cycles.
    if (fingerprint(baseline.task.recurrence) !== fingerprint(recurrence)) {
      const changed = await execute(
        {
          action: 'change_recurrence',
          payload: {
            taskId: id,
            expectedRevision: fresh!.revision,
            rule: recurrence,
            scope,
            ...(scope === 'future'
              ? {
                  from:
                    submitted.occurrence?.scheduledDate ||
                    recurrence?.anchorDate ||
                    toDooLocalDate(),
                }
              : {}),
          },
        },
        '',
      );
      if (!changed) return;
      if (!(await checkpointCommittedTask(draftKey, submitted.task, baseline, changed))) return;
    }
    // Only committed input becomes the baseline; text typed during the save remains a draft.
    const current = state.drafts[draftKey];
    if (current && saved.get(draftKey) === fingerprint(current)) {
      if (key() === draftKey && taskContextVisible() && !await ensureTaskContext(id, submitted.occurrence?.id,
        () => key() === draftKey)) return result;
      delete state.drafts[draftKey];
      delete state.draftRecurrenceScopes[draftKey];
      if (key() === draftKey && taskContextVisible()) selectTask(id, submitted.occurrence?.id);
    }
    if (key() !== draftKey && !dirty()) await restoreSelectedTaskContext();
    state.rebasedFields = [];
    state.notice = '任务已保存';
    persistRecovery();
    return result;
  }
  async function readStatusGraph(taskIds: string[]) {
    const datasetId = state.snapshot?.datasetId, ticket = generation;
    if (!datasetId) throw Error('请先载入任务工作区');
    const tasks = new Map<string, ToDooTask>(),
      occurrences = new Map<string, ToDooOccurrence>();
    for (const { values: part } of toDooIdQueryBatches(taskIds, id => id, ids =>
      '/api/to-doo/state?' + new URLSearchParams({ kind: 'occurrence', taskIds: ids.join(','),
        includeTree: 'true', limit: '500', filter: JSON.stringify({ includeArchived: true }) }),
      { maxCount: 50, field: 'taskIds', reserve: toDooQueryCursorReserve })) {
      for (const kind of ['task', 'occurrence'] as const) {
        let cursor: string | undefined;
        const visited = new Set<string>();
        do {
          const params = new URLSearchParams({
            kind,
            taskIds: part.join(','),
            includeTree: 'true',
            limit: '500',
            filter: JSON.stringify({ includeArchived: true }),
          });
          if (cursor) params.set('cursor', cursor);
          const data = await request(checkedToDooQueryUrl('/api/to-doo/state?' + params)) as ToDooSnapshot;
          if (ticket !== generation || state.snapshot?.datasetId !== datasetId || data.datasetId !== datasetId)
            throw Error('资料库或任务范围已变化，请重新确认子任务范围');
          data.tasks.forEach((task) => tasks.set(task.id, task));
          data.occurrences.forEach((occurrence) => occurrences.set(occurrence.id, occurrence));
          if (!options.workspace) {
            const outerPages = state.snapshot?.collectionPages;
            adoptDetail(data);
            if (state.snapshot) state.snapshot.collectionPages = outerPages;
          }
          cursor = data.collectionPages?.[kind]?.nextCursor || data.page.nextCursor || undefined;
          if (
            (cursor && (visited.has(cursor) || visited.size >= 20)) ||
            tasks.size > 10000 ||
            occurrences.size > 10000
          )
            throw Error('当前子树或执行历史较大，请分批选择后再执行');
          if (cursor) visited.add(cursor);
        } while (cursor);
      }
    }
    return { tasks: [...tasks.values()], occurrences: [...occurrences.values()] };
  }
  async function statusChildCount(taskId: string) {
    statusConfirmationGraphs.delete(taskId);
    if (knownLeaf(taskId)) return 0;
    const datasetId = state.snapshot?.datasetId;
    try {
      const graph = await readStatusGraph([taskId]);
      if (!datasetId || state.snapshot?.datasetId !== datasetId)
        throw Error('资料库已变化，请重新确认子任务范围');
      // This is the graph described by the following descendant confirmation.
      // Do not silently include children added while that confirmation is open.
      statusConfirmationGraphs.set(taskId, { datasetId, graph: clone(graph) });
      return graph.tasks.filter((task) => !task.deletedAt && task.parentTaskId === taskId).length;
    } catch (cause) {
      state.error = cause instanceof Error ? cause.message : String(cause);
      return null;
    }
  }
  async function setStatus(id: string, status: ToDooOccurrence['status'], cascade = false) {
    const pending = state.pendingMutation;
    if (
      pending?.action === 'set_occurrence_status' &&
      pending.payload.id === id &&
      pending.payload.status === status &&
      !!pending.payload.cascade === cascade
    ) {
      const taskId = state.snapshot?.occurrences.find(occurrence => occurrence.id === id)?.taskId;
      if (taskId) statusConfirmationGraphs.delete(taskId);
      const { requestId, ...input } = pending;
      return execute(input, status === 'done' ? '任务已完成' : '状态已更新');
    }
    const o = state.snapshot?.occurrences.find((o) => o.id === id);
    if (!o) {
      state.error = '执行记录尚未载入，请刷新后重试';
      return;
    }
    const confirmation = statusConfirmationGraphs.get(o.taskId);
    // A count is a single action's baseline, including the no-children path.
    statusConfirmationGraphs.delete(o.taskId);
    let closure: ReturnType<typeof resolveToDooStatusSelection> | undefined;
    if (cascade) {
      try {
        if (confirmation && confirmation.datasetId !== state.snapshot?.datasetId)
          throw Error('资料库已变化，请重新确认子任务范围');
        closure = resolveToDooStatusSelection(confirmation?.graph || await readStatusGraph([o.taskId]), {
          occurrenceId: id,
          cascade: true,
          status,
        });
      } catch (cause) {
        state.error = cause instanceof Error ? cause.message : String(cause);
        return;
      }
    }
    return execute(
      {
        action: 'set_occurrence_status',
        payload: {
          id,
          expectedRevision: o.revision,
          status,
          cascade,
          ...(closure
            ? {
                expectedOccurrenceIds: closure.occurrenceIds,
                expectedRevisions: closure.expectedRevisions,
              }
            : {}),
        },
      },
      status === 'done' ? '任务已完成' : '状态已更新',
    );
  }
  async function saveEntity<K extends ToDooEntityKind>(
    kind: K,
    entity: Record<string, unknown> | ToDooEntityMap[K],
    expectedRevision?: string,
    notice = '已保存',
    deferred: readonly DeferredReadback[] = [],
  ) {
    return execute(
      {
        action: 'save_entity',
        payload: {
          kind,
          entity: clone(entity) as Record<string, unknown>,
          ...(expectedRevision ? { expectedRevision } : {}),
        },
      },
      notice,
      undefined,
      deferred,
    );
  }
  async function removeEntity(
    kind: ToDooEntityKind,
    entity: ToDooEntity,
    restore = false,
    cascade = false,
  ) {
    return execute(
      {
        action: 'delete_entity',
        payload: { kind, id: entity.id, expectedRevision: entity.revision, restore, cascade },
      },
      restore ? '已恢复' : '已移入回收站',
    );
  }
  async function batch(
    operation: Extract<ToDooCommand, { action: 'batch_tasks' }>['payload']['operation'],
    extra: Partial<Extract<ToDooCommand, { action: 'batch_tasks' }>['payload']> = {},
    taskIds?: readonly string[],
  ) {
    const ids = [...(taskIds ?? state.selectedIds)];
    if (!ids.length || ids.length > 1000) {
      state.error = '每批请选择 1 至 1000 项任务';
      return;
    }
    if (operation === 'complete' || operation === 'cancel') {
      const pending = state.pendingMutation;
      if (
        pending?.action === 'batch_tasks' &&
        pending.payload.operation === operation &&
        fingerprint([...pending.payload.ids].sort()) === fingerprint([...ids].sort()) &&
        Object.entries(extra).every(
          ([key, value]) =>
            fingerprint((pending.payload as Record<string, unknown>)[key]) === fingerprint(value),
        )
      ) {
        const { requestId, ...input } = pending;
        return execute(input, '批量操作已保存');
      }
      try {
        const closure = resolveToDooStatusSelection(await readStatusGraph(ids), {
          taskIds: ids,
          includeDescendants: extra.includeDescendants ?? true,
          scope: extra.scope ?? 'current',
          from: extra.from,
          to: extra.to,
          status: operation === 'complete' ? 'done' : 'cancelled',
        });
        return execute(
          {
            action: 'batch_tasks',
            payload: {
              ids,
              operation,
              includeDescendants: true,
              ...extra,
              occurrenceIds: closure.occurrenceIds,
              expectedRevisions: closure.expectedRevisions,
            },
          },
          '批量操作已保存',
        );
      } catch (cause) {
        state.error = cause instanceof Error ? cause.message : String(cause);
        return;
      }
    }
    const ticket = generation, datasetId = state.snapshot?.datasetId;
    const filter = JSON.stringify({
      includeDeleted: operation === 'restore' || !!state.filter.includeDeleted,
      includeArchived: !!state.filter.includeArchived,
    });
    const treeUrl = (part: string[]) => '/api/to-doo/state?' + new URLSearchParams({
      taskIds: part.join(','), includeTree: 'true', kinds: 'task', limit: '500', filter,
    });
    // The command verifies every member's revision. Reuse certified leaves
    // and group the remaining trees within the URL and cursor budgets.
    const lookups = ids.filter(id => operation === 'restore' || !knownLeaf(id));
    for (const batch of toDooIdQueryBatches(lookups, id => id, treeUrl,
      { maxCount: 50, field: 'taskIds', reserve: toDooQueryCursorReserve })) {
      let cursor: string | undefined;
      const visited = new Set<string>();
      do {
        try {
          const data = await request(batch.url + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')) as ToDooSnapshot;
          if (ticket !== generation || state.snapshot?.datasetId !== datasetId || data.datasetId !== datasetId)
            throw Error('资料库或任务范围已变化，请重新执行操作');
          adoptDetail(data);
          cursor = data.page.nextCursor || undefined;
          if (cursor && (visited.has(cursor) || visited.size >= 20))
            throw Error('当前子树较大，请分批选择后再执行');
          if (cursor) visited.add(cursor);
        } catch (e) {
          state.error = e instanceof Error ? e.message : String(e);
          return;
        }
      } while (cursor);
    }
    const affected = new Set(ids);
    if (extra.includeDescendants !== false) {
      let grew = true;
      while (grew) {
        grew = false;
        for (const task of state.snapshot?.tasks || []) {
          if (task.parentTaskId && affected.has(task.parentTaskId) && !affected.has(task.id)) {
            affected.add(task.id);
            grew = true;
          }
        }
      }
    }
    const expectedRevisions = Object.fromEntries(
      [...affected].map((id) => [
        id,
        state.snapshot?.tasks.find((t) => t.id === id)?.revision || '',
      ]),
    );
    return execute(
      {
        action: 'batch_tasks',
        payload: { ids, expectedRevisions, operation, includeDescendants: true, ...extra },
      },
      '批量操作已保存',
    );
  }
  const nextPage = () =>
    state.snapshot?.page.nextCursor
      ? options.workspace && state.snapshot.workspace && !state.snapshot.page.kind
        ? nextCollectionPage('task')
        : load({ ...state.query, cursor: state.snapshot.page.nextCursor }, true)
      : Promise.resolve();
  async function retryPending() {
    const pending = state.pendingMutation;
    if (!pending) return;
    const { requestId, ...input } = pending;
    if (input.action === 'create_task') return createTask(input.payload);
    const replayedPlan = input.action === 'save_entity' && input.payload.kind === 'timeBlock' ? input.payload.entity : undefined;
    const deferred = replayedPlan && Object.values(state.drafts).some(draft => draft.blocks.some(block => block.id === replayedPlan.id))
      ? planReadbackOwner(replayedPlan) : [];
    const result = await execute(input, '已保存', undefined, deferred);
    if (!result) return;
    for (const [draftKey, current] of Object.entries(state.drafts)) {
      const baseline = JSON.parse(saved.get(draftKey) || fingerprint(current)) as ToDooTaskDraft;
      if (input.action === 'update_task' && current.task.id === input.payload.id) {
        checkpointSavedEntity(
          draftKey,
          { ...baseline.task, ...input.payload.patch },
          state.snapshot?.tasks.find((t) => t.id === input.payload.id),
          'task',
          baseline,
        );
      } else if (input.action === 'change_recurrence' && current.task.id === input.payload.taskId) {
        checkpointSavedEntity(
          draftKey,
          { ...baseline.task, recurrence: input.payload.rule },
          state.snapshot?.tasks.find((t) => t.id === input.payload.taskId),
          'task',
          baseline,
        );
      } else if (input.action === 'batch_tasks' && input.payload.operation === 'move' &&
        Object.hasOwn(input.payload.expectedRevisions, current.task.id)) {
        const remote = state.snapshot?.tasks.find((entry) => entry.id === current.task.id);
        const receipt = result.changed.find((entry) => entry.kind === 'task' && entry.id === current.task.id);
        if (remote && receipt && remote.revision !== receipt.revision) {
          markDraftConflict(draftKey);
          state.error = '移动已保存，但任务又有更新，请比较最新版本；当前输入仍保留';
          continue;
        }
        if (remote) checkpointSavedEntity(draftKey, { ...baseline.task,
          listId: input.payload.listId ?? null, sectionId: null,
          parentTaskId: remote.parentTaskId }, remote, 'task', baseline);
      } else if (input.action === 'save_entity') {
        const { kind, entity } = input.payload;
        if (kind !== 'task' && kind !== 'occurrence' && kind !== 'timeBlock') continue;
        const base =
          kind === 'timeBlock'
            ? baseline.blocks.find((b) => b.id === entity.id) ||
              current.blocks.find((b) => b.id === entity.id)
            : baseline[kind];
        if (!base || base.id !== entity.id) continue;
        if (kind === 'timeBlock') {
          await checkpointCommittedPlan(
            draftKey,
            { ...base, ...entity } as ToDooEntityMap['timeBlock'],
            baseline,
            result,
          );
          continue;
        }
        checkpointSavedEntity(
          draftKey,
          { ...base, ...entity } as ToDooEntity,
          state.snapshot?.[TO_DOO_COLLECTIONS[kind]].find((e) => e.id === entity.id),
          kind,
          baseline,
        );
      }
    }
    persistRecovery();
    return result;
  }
  function conflictEntity(value: ToDooTaskDraft, kind: ToDooDraftConflict['kind'], id: string) {
    return kind === 'timeBlock' ? value.blocks.find((block) => block.id === id) || null
      : value[kind]?.id === id ? value[kind] : null;
  }
  function conflictValue(value: ToDooTaskDraft, kind: ToDooDraftConflict['kind'], id: string, field: string): unknown {
    const entity = conflictEntity(value, kind, id);
    return field === '$entity' ? entity : entity && (entity as unknown as Record<string, unknown>)[field];
  }
  function retainedTaskDrafts() {
    return Object.entries(state.drafts).filter(([draftKey, value]) => saved.get(draftKey) !== fingerprint(value) ||
      state.conflictDraftKeys.includes(draftKey) || state.draftConflicts.some((entry) => entry.draftKey === draftKey) ||
      !!state.unavailableDrafts[draftKey])
      .map(([draftKey, value]) => ({ key: draftKey, taskId: value.task.id,
        occurrenceId: value.occurrence?.id || '', title: value.task.title,
        kind: 'task' as const, recovered: state.recoveredDraftKeys.includes(draftKey),
        unavailable: state.unavailableDrafts[draftKey] || '', draft: value }));
  }
  function actionDrafts(taskIds: readonly string[], actionOptions: {
    includeDescendants?: boolean; excludeDraftKey?: string;
  } = {}): ToDooActionDraft[] {
    const affected = new Set(taskIds);
    if (actionOptions.includeDescendants !== false) {
      const definitions = [...taskDefinitions(), ...Object.values(state.drafts).map((value) => value.task)];
      let grew = true;
      while (grew) {
        grew = false;
        for (const task of definitions)
          if (task.parentTaskId && affected.has(task.parentTaskId) && !affected.has(task.id)) {
            affected.add(task.id); grew = true;
          }
      }
    }
    return [
      ...retainedTaskDrafts().filter((entry) => affected.has(entry.taskId) &&
        entry.key !== actionOptions.excludeDraftKey).map(({ key, taskId, occurrenceId, title, kind }) =>
        ({ key, taskId, occurrenceId, title, kind })),
      ...retainedNewTaskDrafts().filter((entry) => entry.parentTaskId && affected.has(entry.parentTaskId))
        .map((entry) => ({ key: entry.key, taskId: entry.parentTaskId!, occurrenceId: '',
          title: entry.draft.title || '未命名子任务', kind: 'new' as const })),
    ];
  }
  async function readActionTasks(taskIds: readonly string[], includeDescendants = true) {
    const datasetId = state.snapshot?.datasetId, ticket = generation;
    if (!datasetId) throw Error('请先载入任务工作区');
    for (const { values: part } of toDooIdQueryBatches(taskIds, id => id, ids =>
      '/api/to-doo/state?' + new URLSearchParams({ kind: 'task', taskIds: ids.join(','),
        includeTree: String(includeDescendants), limit: '500',
        filter: JSON.stringify({ includeArchived: true, includeDeleted: true }) }),
      { maxCount: 50, field: 'taskIds', reserve: toDooQueryCursorReserve })) {
      let cursor: string | undefined;
      const visited = new Set<string>();
      do {
        const query = new URLSearchParams({ kind: 'task', taskIds: part.join(','),
          includeTree: String(includeDescendants), limit: '500',
          filter: JSON.stringify({ includeArchived: true, includeDeleted: true }) });
        if (cursor) query.set('cursor', cursor);
        const data = await request(checkedToDooQueryUrl('/api/to-doo/state?' + query)) as ToDooSnapshot;
        if (ticket !== generation || state.snapshot?.datasetId !== datasetId || data.datasetId !== datasetId)
          throw Error('资料库或任务范围已变化，请重新执行操作');
        // Preparation loads metadata, not additional result rows into the visible filtered list.
        if (state.snapshot) {
          const fresh = new Map(data.tasks.map((task) => [task.id, task]));
          for (const [index, task] of state.snapshot.tasks.entries()) {
            const updated = fresh.get(task.id);
            if (updated && updated.revision !== task.revision) state.snapshot.tasks[index] = clone(updated);
            fresh.delete(task.id);
          }
          for (const task of fresh.values()) state.taskAncestors[task.id] = clone(task);
        }
        cursor = data.collectionPages?.task?.nextCursor || data.page.nextCursor || undefined;
        if (cursor && (visited.has(cursor) || visited.size >= 20)) throw Error('当前子树较大，请分批处理');
        if (cursor) visited.add(cursor);
      } while (cursor);
    }
  }
  async function prepareTaskAction(taskIds: readonly string[], includeDescendants = true): Promise<ToDooActionDraft[] | null> {
    if (state.busy || state.pendingMutation || state.preparingTaskAction) {
      state.error = state.pendingMutation ? '请先核对结果待确认的原操作' : '正在保存，请稍后再试';
      return null;
    }
    state.preparingTaskAction = true;
    try {
      if (!(taskIds.length && !hasUnsavedChanges() && taskIds.every(knownLeaf)))
        await readActionTasks(taskIds, includeDescendants);
      if (state.busy || state.pendingMutation) {
        state.error = '操作状态已变化，请先等待保存或核对原操作';
        return null;
      }
      return actionDrafts(taskIds, { includeDescendants });
    } catch (cause) {
      state.error = cause instanceof Error ? cause.message : String(cause); return null;
    } finally {
      state.preparingTaskAction = false;
    }
  }
  async function moveTasks(taskIds: readonly string[], listId: string | null, moveOptions: {
    excludeDraftKey?: string; parentTaskId?: string | null;
  } = {}) {
    const blockers = await prepareTaskAction(taskIds, true);
    if (!blockers) return;
    if (blockers.some((entry) => entry.key !== moveOptions.excludeDraftKey || entry.kind === 'new')) {
      state.error = '移动范围内还有未保存的任务，请先处理这些草稿'; return;
    }
    return batch('move', { listId, ...(moveOptions.parentTaskId !== undefined
      ? { parentTaskId: moveOptions.parentTaskId } : {}) }, taskIds);
  }
  function discardTaskDraft(draftKey: string) {
    pendingTaskCheckpoints.delete(draftKey);
    for (const [id, entry] of pendingPlanCheckpoints)
      if (entry.draftKey === draftKey) pendingPlanCheckpoints.delete(id);
    delete state.drafts[draftKey]; saved.delete(draftKey);
    delete state.draftRecurrenceScopes[draftKey];
    delete state.unavailableDrafts[draftKey];
    state.recoveredDraftKeys = state.recoveredDraftKeys.filter((entry) => entry !== draftKey);
    state.draftConflicts = state.draftConflicts.filter((entry) => entry.draftKey !== draftKey);
    state.conflictDraftKeys = state.conflictDraftKeys.filter((entry) => entry !== draftKey);
    syncSelectedConflict();
    if (key() === draftKey) selectTask(state.selectedTaskId, state.selectedOccurrenceId);
    persistRecovery();
  }
  function discardDraft() { discardTaskDraft(key()); }
  async function readRemoteDraft(local: ToDooTaskDraft): Promise<ToDooTaskDraft | null> {
    const datasetId = state.snapshot?.datasetId, ticket = generation;
    const result: ToDooTaskDraft = { task: local.task, occurrence: null, blocks: [] };
    let foundTask = false, version: string | undefined;
    for (const kind of ['task', 'occurrence', 'timeBlock'] as const) {
      if (kind === 'occurrence' && !local.occurrence) continue;
      let cursor: string | undefined;
      const visited = new Set<string>();
      do {
        const query = new URLSearchParams({ kind, limit: '500',
          filter: JSON.stringify({ includeDeleted: true, includeArchived: true }) });
        if (kind === 'timeBlock') query.set('taskIds', local.task.id);
        else query.set('ids', kind === 'task' ? local.task.id : local.occurrence!.id);
        if (cursor) query.set('cursor', cursor);
        const data = await request('/api/to-doo/state?' + query) as ToDooSnapshot;
        if (ticket !== generation || state.snapshot?.datasetId !== datasetId || data.datasetId !== datasetId)
          throw Error('资料库已变化，请重新载入后比较草稿');
        if (version && version !== data.version) throw Error('比较期间任务又有更新，请重新比较');
        version = data.version;
        if (kind === 'task') {
          const task = data.tasks.find((entry) => entry.id === local.task.id);
          if (task) { result.task = clone(task); foundTask = true; }
        } else if (kind === 'occurrence')
          result.occurrence = clone(data.occurrences.find((entry) => entry.id === local.occurrence!.id) || null);
        else result.blocks.push(...data.timeBlocks.filter((entry) => entry.occurrenceId === local.occurrence?.id).map(clone));
        adoptDetail(data);
        cursor = data.collectionPages?.[kind]?.nextCursor || data.page.nextCursor || undefined;
        if (cursor && (visited.has(cursor) || visited.size >= 20)) throw Error('任务历史较大，请分批核对');
        if (cursor) visited.add(cursor);
      } while (cursor);
    }
    return foundTask ? result : null;
  }
  async function rebaseDraft(draftKey = key()) {
    const local = state.drafts[draftKey];
    if (!local || state.busy) return false;
    if (state.pendingMutation) { state.error = '请先核对结果待确认的原操作'; return false; }
    const baseline = JSON.parse(saved.get(draftKey) || 'null') as ToDooTaskDraft | null;
    if (!baseline) return false;
    const datasetId = state.snapshot?.datasetId;
    state.busy = true;
    try {
      const remote = await readRemoteDraft(local);
      if (state.snapshot?.datasetId !== datasetId || !state.drafts[draftKey]) return false;
      if (!remote || remote.task.deletedAt || local.occurrence && (!remote.occurrence || remote.occurrence.deletedAt)) {
        const reason = '任务或本次执行已被移除，草稿仍保留；可复制内容或明确放弃草稿';
        state.unavailableDrafts[draftKey] = reason; state.error = reason;
        markDraftConflict(draftKey);
        return false;
      }
      const merged = mergeToDooTaskDraft(draftKey, state.drafts[draftKey], baseline, remote);
      const oldConflicts = state.draftConflicts.filter((entry) => entry.draftKey === draftKey);
      for (const entry of oldConflicts) {
        if (merged.conflicts.some((conflict) => conflict.id === entry.id)) continue;
        const mine = conflictValue(merged.draft, entry.kind, entry.entityId, entry.field),
          theirs = conflictValue(remote, entry.kind, entry.entityId, entry.field);
        if (!sameToDooDraftValue(mine, theirs)) merged.conflicts.push({ ...entry, local: mine, remote: theirs });
      }
      state.drafts[draftKey] = merged.draft; saved.set(draftKey, fingerprint(remote));
      state.draftConflicts = [...state.draftConflicts.filter((entry) => entry.draftKey !== draftKey), ...merged.conflicts];
      state.rebasedFields = [...new Set(merged.conflicts.map((entry) => entry.label))];
      state.recoveredDraftKeys = state.recoveredDraftKeys.filter((entry) => entry !== draftKey);
      delete state.unavailableDrafts[draftKey];
      for (const [id, entry] of pendingPlanCheckpoints)
        if (entry.draftKey === draftKey) pendingPlanCheckpoints.delete(id);
      state.conflictDraftKeys = state.conflictDraftKeys.filter((entry) => entry !== draftKey);
      syncSelectedConflict();
      state.error = merged.conflicts.length ? '有字段同时被修改，请比较并明确选择保留内容' : '';
      state.notice = merged.conflicts.length ? '' : '已载入最新版本并保留你的修改，仍需显式保存';
      persistRecovery(); return merged.conflicts.length === 0;
    } catch (cause) {
      if (state.snapshot?.datasetId === datasetId) state.error = cause instanceof Error ? cause.message : String(cause);
      return false;
    } finally { state.busy = false; }
  }
  function resolveDraftConflict(id: string, choice: 'local' | 'remote') {
    const conflict = state.draftConflicts.find((entry) => entry.id === id);
    if (!conflict || state.busy) return false;
    const value = state.drafts[conflict.draftKey];
    if (!value) return false;
    if (choice === 'remote') {
      if (conflict.field === '$entity' && conflict.kind === 'timeBlock') {
        value.blocks = value.blocks.filter((entry) => entry.id !== conflict.entityId);
        if (conflict.remote) value.blocks.push(clone(conflict.remote) as ToDooEntityMap['timeBlock']);
      } else {
        const entity = conflictEntity(value, conflict.kind, conflict.entityId) as unknown as Record<string, unknown> | null;
        if (!entity) return false;
        if (conflict.remote === undefined) delete entity[conflict.field];
        else entity[conflict.field] = clone(conflict.remote);
      }
    } else if (conflict.field === '$entity' && conflict.kind === 'timeBlock' && !conflict.local && conflict.remote) {
      value.blocks = value.blocks.filter((entry) => entry.id !== conflict.entityId);
      value.blocks.push({ ...clone(conflict.remote) as ToDooEntityMap['timeBlock'], deletedAt: new Date().toISOString() });
    }
    state.draftConflicts = state.draftConflicts.filter((entry) => entry.id !== id);
    state.rebasedFields = state.draftConflicts.filter((entry) => entry.draftKey === conflict.draftKey).map((entry) => entry.label);
    syncSelectedConflict();
    if (!state.conflict) { state.error = ''; state.notice = '比较结果已保留，仍需保存任务'; }
    persistRecovery(); return true;
  }
  function resolveAllDraftConflicts(choice: 'local' | 'remote', draftKey = key()) {
    for (const entry of [...state.draftConflicts])
      if (entry.draftKey === draftKey) resolveDraftConflict(entry.id, choice);
  }
  return {
    state,
    registerTaskDraftValidator,
    validateTaskDraft,
    getDraftRecurrenceScope,
    setDraftRecurrenceScope,
    request,
    cancelView() {
      navigation++;
      state.waitingForWrite = false;
      cancelView();
    },
    queueToggle,
    load: loadView,
    nextPage,
    loadPendingOperations,
    newTaskDraft,
    retainedNewTaskDrafts,
    retainedTaskDrafts,
    actionDrafts,
    prepareTaskAction,
    moveTasks,
    discardTaskDraft,
    flushRecovery: persistRecovery,
    adoptLegacyRecovery,
    resolveDraftConflict,
    resolveAllDraftConflicts,
    retainedNewTaskDraft: () => retainedNewTaskDrafts()[0],
    clearNewTaskDraft,
    hasNewTaskDraft: () =>
      Object.entries(state.newTaskDrafts).some(
        ([key, value]) => newSaved.get(key) !== fingerprint(value),
      ),
    retryPending,
    ensureTask,
    taskDetail,
    ensureTaskContext,
    nextCollectionPage,
    nextTaskCollectionPage: (id: string, kind: ToDooEntityKind) => nextCollectionPage(kind, id),
    nextTaskPage: (id: string) => ensureTask(id, state.detailPages[id]?.nextCursor || undefined),
    acceptSnapshot: (data: ToDooSnapshot, detail = false) => {
      if (detail) adoptDetail(data);
      else adopt(data);
      if (state.selectedTaskId) {
        selectTask(state.selectedTaskId, state.selectedOccurrenceId);
        return restoreSelectedTaskContext();
      }
    },
    captureCommandResultContext,
    acceptCommandResult,
    execute,
    createTask,
    selectTask,
    draft,
    dirty,
    hasUnsavedChanges,
    saveTask,
    setStatus,
    undoCompletion,
    statusChildCount,
    saveEntity,
    removeEntity,
    batch,
    taskDefinitions,
    taskLists,
    ensureListCatalog,
    batchTasks: (
      ids: readonly string[],
      operation: Parameters<typeof batch>[0],
      extra: Parameters<typeof batch>[1] = {},
    ) => batch(operation, extra, ids),
    discardDraft,
    rebaseDraft,
    items: () => (state.snapshot ? deriveToDooItems(state.snapshot, state.filter, state.sort) : []),
  };
}
export type ToDooWorkbench = ReturnType<typeof createToDooWorkbench>;
