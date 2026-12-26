import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { getHabitPeriod } from '../../../shared/to-doo-habits';
import { toDooDisplayTime, toDooLocalDate } from '../to-doo-workbench';
import { calendarBusy } from './planning';

export function studioDay(data: ToDooSnapshot, now: Date) {
  const zone = data.settings.timeZone;
  const today = toDooLocalDate(now, zone);
  const tasks = new Map(
    data.tasks.filter((t) => !t.deletedAt && !t.archivedAt).map((t) => [t.id, t]),
  );
  const occurrences = new Map(data.occurrences.filter((o) => !o.deletedAt).map((o) => [o.id, o]));
  const slots = new Map(data.timeBlocks.filter((b) => !b.deletedAt).map((b) => [b.id, b]));
  const assigned = new Set<string>();
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  for (const block of slots.values()) {
    if (block.occurrenceId && block.start.time === null && block.start.date === today)
      assigned.add(block.occurrenceId);
  }
  const schedule = calendarBusy(data, today).map((item) => {
    const block = slots.get(item.id);
    const occurrence = block?.occurrenceId ? occurrences.get(block.occurrenceId) : undefined;
    if (occurrence) assigned.add(occurrence.id);
    return {
      ...item,
      time: item.allDay ? '全天' : formatter.format(item.start),
      title:
        !block?.title && occurrence
          ? occurrence.titleOverride || tasks.get(occurrence.taskId)?.title || item.title
          : item.title,
    };
  });
  const due = [...occurrences.values()].filter(
    (o) =>
      tasks.has(o.taskId) &&
      !['done', 'cancelled', 'skipped'].includes(o.status) &&
      (assigned.has(o.id) ||
        o.scheduledDate === today ||
        (o.due && toDooDisplayTime(o.due, zone).date === today)),
  );
  const habits = data.habits.flatMap((h) => {
    if (h.deletedAt) return [];
    const date = toDooLocalDate(now, h.timeZone);
    if (!getHabitPeriod(h, date).scheduledDates.includes(date)) return [];
    const entries = data.habitEntries.filter(
      (e) => !e.deletedAt && e.habitId === h.id && e.localDate === date,
    );
    const status = entries.some((e) => e.skipped)
      ? '已跳过'
      : entries.some((e) => e.amount > 0)
        ? '已记录'
        : '待打卡';
    return [{ id: h.id, name: h.name, status, date }];
  });
  return { today, schedule, due, habits };
}
