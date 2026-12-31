import type {
  ToDooDateTime,
  ToDooEntityMap,
  ToDooFilter,
  ToDooOccurrence,
  ToDooTask,
} from './to-doo-contracts.js';

export function toDooTaskDay(filter?: ToDooFilter) {
  return filter?.includeUndatedSubtasks && filter.from === filter.to ? filter.from : undefined;
}

/** Resolve Today against the whole tree before applying search, priority or pagination.
 * A child's own plan (even on another day), deadline or recurrence takes precedence.
 * Membership is transient and never changes a child's stored dates or reminders.
 */
export function toDooTaskDayIds(
  date: string,
  tasks: ReadonlyMap<string, ToDooTask>,
  occurrences: Iterable<ToDooOccurrence>,
  blocks: Iterable<ToDooEntityMap['timeBlock']>,
  displayDate: (value: ToDooDateTime) => string,
) {
  const plans = new Map<string, boolean>();
  for (const block of blocks) {
    if (block.deletedAt || !block.occurrenceId) continue;
    if (!plans.get(block.occurrenceId))
      plans.set(block.occurrenceId, displayDate(block.start) === date);
  }
  const matches = new Set<string>();
  const children = new Map<string, ToDooOccurrence[]>();
  const queue: ToDooOccurrence[] = [];
  for (const row of occurrences) {
    const task = tasks.get(row.taskId);
    if (!task || task.deletedAt || task.archivedAt || row.deletedAt) continue;
    const ownDate = row.due ? displayDate(row.due) : row.scheduledDate;
    if (ownDate === date || plans.get(row.id)) {
      matches.add(row.id);
      queue.push(row);
    } else if (task.parentTaskId && !ownDate && !plans.has(row.id)) {
      const bucket = children.get(task.parentTaskId) ?? [];
      bucket.push(row);
      children.set(task.parentTaskId, bucket);
    }
  }
  for (const parent of queue) {
    if (!['todo', 'doing', 'blocked'].includes(parent.status)) continue;
    for (const child of children.get(parent.taskId) ?? []) {
      // Older one-off tasks can have just the parent task and the matching cycle.
      if (matches.has(child.id) || child.cycleKey !== parent.cycleKey) continue;
      if (
        child.parentOccurrenceId
          ? child.parentOccurrenceId !== parent.id
          : tasks.get(child.taskId)?.recurrence
      )
        continue;
      matches.add(child.id);
      queue.push(child);
    }
  }
  return matches;
}
