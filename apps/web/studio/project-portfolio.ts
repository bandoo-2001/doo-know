import { projectTaskIds } from './project-agenda';
import type { TreeEntry } from '../../../shared/contracts';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import type { Project } from './project-agenda';
import { toDooDisplayTime } from '../to-doo-workbench';

type Progress = { at: string; text: string };
type Action = {
  task: string;
  occurrence: string;
  title: string;
  due?: string;
  planned?: string;
  overdue: boolean;
  blocked: boolean;
};
const dayNumber = (day: string) => Date.parse(day + 'T00:00:00Z') / 86400000;
const latest = (a: Progress | undefined, b: Progress | undefined) =>
  !a || (b && Date.parse(b.at) > Date.parse(a.at)) ? b : a;

// One pass over the loaded task periods, calendar and focus sessions. Only
// journal, note, completed task and focus events also visible in logs count as progress.
export function projectPortfolio(
  projects: Project[],
  entries: TreeEntry[],
  data: ToDooSnapshot | undefined,
  now: Date,
) {
  const zone = data?.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone });
  const today = format.format(now);
  const hhmm = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: zone,
  }).format(now);
  const linked = new Map(projects.map((p) => [p.id, projectTaskIds(p, data?.tasks)]));
  const related = new Set([...linked.values()].flatMap((ids) => [...ids]));
  const records = new Map(
    data?.tasks
      .filter((t) => related.has(t.id) && !t.deletedAt && !t.archivedAt)
      .map((t) => [t.id, t]),
  );
  const periods = new Map(
    (data?.occurrences || [])
      .filter(
        (o) =>
          records.has(o.taskId) && !o.deletedAt && !['skipped', 'cancelled'].includes(o.status),
      )
      .map((o) => [o.id, o]),
  );
  const notes = new Map(
    entries
      .filter((e) => e.id && e.type === 'note' && e.updatedAt)
      .map((e) => [e.id!, { at: e.updatedAt!, text: '更新 · ' + e.name }]),
  );
  const taskProgress = new Map<string, Progress>();
  const nextByTask = new Map<string, Action[]>();
  const scheduled = new Map<string, string>();
  const time = (value: NonNullable<ToDooSnapshot['occurrences'][number]['due']>) => {
    const v =
      value.time && value.timeMode !== 'floating' && value.timeZone !== zone
        ? toDooDisplayTime(value, zone)
        : value;
    return v.date + (v.time ? ' ' + v.time : '');
  };
  for (const b of data?.timeBlocks || []) {
    if (b.deletedAt || !b.occurrenceId || !periods.has(b.occurrenceId)) continue;
    const start = time(b.start),
      prior = scheduled.get(b.occurrenceId);
    if (!prior || start < prior) scheduled.set(b.occurrenceId, start);
  }
  for (const o of periods.values()) {
    const task = records.get(o.taskId)!;
    const title = o.titleOverride || task.title;
    if (o.status === 'done') {
      if (o.completedAt)
        taskProgress.set(
          o.taskId,
          latest(taskProgress.get(o.taskId), {
            at: o.completedAt,
            text: '完成 · ' + task.title + ' ' + o.resultSummary,
          })!,
        );
      continue;
    }
    const due = o.due ? time(o.due) : undefined;
    const overdue = !!due && (o.due?.time ? due < today + ' ' + hhmm : due < today);
    const action = {
      task: o.taskId,
      occurrence: o.id,
      title,
      due,
      overdue,
      planned: scheduled.get(o.id) || o.scheduledDate || undefined,
      blocked: o.status === 'blocked',
    };
    if (!nextByTask.has(o.taskId)) nextByTask.set(o.taskId, []);
    nextByTask.get(o.taskId)!.push(action);
  }
  for (const f of data?.focusSessions || []) {
    const task = f.occurrenceId && periods.get(f.occurrenceId)?.taskId;
    if (!task || f.deletedAt || f.status !== 'finished' || f.mode === 'break') continue;
    taskProgress.set(
      task,
      latest(taskProgress.get(task), {
        at: f.updatedAt,
        text: '专注 · ' + (f.taskTitle || f.topicName || ''),
      })!,
    );
  }
  const order = (a: Action, b: Action) =>
    Number(b.overdue) - Number(a.overdue) ||
    Number(a.blocked) - Number(b.blocked) ||
    (a.overdue ? a.due! : a.planned || a.due || '9999').localeCompare(
      b.overdue ? b.due! : b.planned || b.due || '9999',
    ) ||
    a.occurrence.localeCompare(b.occurrence);
  return projects.map((p) => {
    let progress: Progress | undefined;
    for (const line of p.journal) progress = latest(progress, line);
    for (const id of p.notes) progress = latest(progress, notes.get(id));
    const open: Action[] = [];
    for (const id of linked.get(p.id)!) {
      progress = latest(progress, taskProgress.get(id));
      for (const action of nextByTask.get(id) || []) open.push(action);
    }
    open.sort(order);
    const lastDay = progress && format.format(new Date(progress.at));
    return {
      id: p.id,
      name: p.name,
      status: p.archivedAt ? '已归档' : p.completedAt ? '已完成' : '进行中',
      next: open[0] as Action | undefined,
      overdue: open.filter((a) => a.overdue),
      open: open.length,
      idleDays: lastDay ? Math.max(0, dayNumber(today) - dayNumber(lastDay)) : undefined,
      lastDay,
      progress,
      missing: p.tasks.filter((id) => !records.has(id)).length,
    };
  });
}
export type PortfolioItem = ReturnType<typeof projectPortfolio>[number];
