import type { Studio } from '../../../shared/studio';
import type { ToDooSnapshot, ToDooDateTime } from '../../../shared/to-doo-contracts';
import { toDooDisplayTime } from '../to-doo-workbench';

export type Project = Studio['projects'][number];
// List membership is resolved from the current To Doo snapshot. Do not write
// expanded task IDs into projects or silently expand the assistant's context.
export function projectTaskIds(
  project: Pick<Project, 'tasks' | 'listIds'>,
  tasks: ToDooSnapshot['tasks'] = [],
) {
  const ids = new Set(project.tasks);
  if (project.listIds?.length) {
    const lists = new Set(project.listIds);
    for (const task of tasks)
      if (!task.deletedAt && !task.archivedAt && task.listId && lists.has(task.listId))
        ids.add(task.id);
  }
  return ids;
}
export type ScheduleLink = {
  key: string;
  date: string;
  time: string;
  title: string;
  occurrence?: string;
  task?: string;
};
export function displayStart(start: ToDooDateTime, zone: string | undefined) {
  return start.time && zone && start.timeZone && start.timeZone !== zone
    ? toDooDisplayTime(start, zone)
    : start;
}
export function calendarLinks(data?: ToDooSnapshot): ScheduleLink[] {
  if (!data) return [];
  const names = new Map(
    data.tasks.filter((t) => !t.deletedAt && !t.archivedAt).map((t) => [t.id, t.title]),
  );
  const periods = new Map(
    data.occurrences
      .filter((o) => !o.deletedAt && !['cancelled', 'skipped'].includes(o.status))
      .map((o) => [o.id, o]),
  );
  const records: ScheduleLink[] = [];
  for (const block of data.timeBlocks || []) {
    if (block.deletedAt) continue;
    const occurrence = block.occurrenceId ? periods.get(block.occurrenceId) : undefined;
    const start = displayStart(block.start, data.settings?.timeZone);
    records.push({
      key: 'block:' + block.id,
      date: start.date,
      time: start.time || (block.allDay ? '全天' : '待定'),
      title:
        block.title || occurrence?.titleOverride || names.get(occurrence?.taskId || '') || '时间块',
      occurrence: occurrence?.id,
      task: occurrence?.taskId,
    });
  }
  for (const event of data.calendarEvents || []) {
    if (event.deletedAt || event.sourceStatus === 'CANCELLED' || event.seriesMaster) continue;
    const start = displayStart(event.start, data.settings?.timeZone);
    records.push({
      key: 'event:' + event.id,
      date: start.date,
      time: start.time || '全天',
      title: event.title,
    });
  }
  return records.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.key.localeCompare(b.key),
  );
}

export function projectAgenda(project: Project, data?: ToDooSnapshot, links = calendarLinks(data)) {
  const explicit = new Set(project.calendar || []),
    tasks = projectTaskIds(project, data?.tasks);
  const appointments = links.filter(
    (item) => explicit.has(item.key) || (item.task && tasks.has(item.task)),
  );
  const available = new Set(appointments.map((e) => e.key));
  const dates = new Map<string, string[]>();
  for (const event of appointments)
    if (event.occurrence) {
      if (!dates.has(event.occurrence)) dates.set(event.occurrence, []);
      dates.get(event.occurrence)!.push(event.date + ' ' + event.time);
    }
  const names = new Map(
    data?.tasks.filter((t) => !t.deletedAt && !t.archivedAt).map((t) => [t.id, t.title]),
  );
  const rows = (data?.occurrences || [])
    .filter(
      (o) => tasks.has(o.taskId) && !o.deletedAt && !['skipped', 'cancelled'].includes(o.status),
    )
    .map((o) => {
      const scheduled = dates.get(o.id);
      return {
        id: o.id,
        task: o.taskId,
        title: o.titleOverride || names.get(o.taskId) || '未载入任务',
        done: o.status === 'done',
        date:
          scheduled?.join('、') ||
          o.scheduledDate ||
          (o.due && displayStart(o.due, data?.settings.timeZone).date) ||
          '无计划日期',
      };
    });
  return {
    appointments,
    rows,
    done: rows.filter((r) => r.done).length,
    unavailable: [...explicit].filter((id) => !available.has(id)),
  };
}

// The planner intentionally works with a bounded date window. Restore explicit
// project links by identity, without treating the enlarged set as a planning snapshot.
export async function loadAgendaLinks(
  data: ToDooSnapshot,
  projects: Project[],
  request: (url: string) => Promise<ToDooSnapshot>,
  day?: string,
): Promise<ToDooSnapshot> {
  const blocks = new Map((data.timeBlocks || []).map((b) => [b.id, b]));
  const events = new Map((data.calendarEvents || []).map((e) => [e.id, e]));
  const missing = new Set<string>();
  for (const p of projects)
    for (const item of p.calendar || []) {
      const [kind, id] = item.split(':');
      if (!(kind === 'block' ? blocks : events).has(id)) missing.add(id);
    }
  const batches: URLSearchParams[] = [];
  const ids = [...missing];
  // Keep the URL below the request-line limit, including the longest legal IDs.
  for (let i = 0; i < ids.length; i += 40)
    batches.push(new URLSearchParams({ ids: ids.slice(i, i + 40).join(',') }));
  if (day) batches.push(new URLSearchParams({ from: day, to: day }));
  if (!batches.length) return data;
  for (const params of batches) {
    params.set('limit', '500');
    params.set('kinds', 'timeBlock,calendarEvent');
    const extra = await request('/api/to-doo/state?' + params);
    if (extra.datasetId !== data.datasetId || extra.version !== data.version)
      throw Error('日历已变化，请刷新后重新选择。');
    if (extra.page?.truncated) throw Error('当天日程超过单页上限，请在 To Doo 日历中核对。');
    for (const b of extra.timeBlocks) blocks.set(b.id, b);
    for (const e of extra.calendarEvents) events.set(e.id, e);
  }
  return { ...data, timeBlocks: [...blocks.values()], calendarEvents: [...events.values()] };
}
