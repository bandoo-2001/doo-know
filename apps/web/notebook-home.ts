import type { TreeEntry } from '../../shared/contracts';

// The directory is already in memory. Keep only a bounded shortlist, even for large libraries.
export function newestEntries(entries: readonly TreeEntry[], limit: number) {
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const top: { entry: TreeEntry; time: number }[] = [];
  for (const entry of entries) {
    const parsed = Date.parse(entry.updatedAt || '');
    const time = Number.isFinite(parsed) ? parsed : -Infinity;
    if (top.length === limit && time <= top[limit - 1].time) continue;
    let index = top.length;
    while (index > 0 && time > top[index - 1].time) index--;
    top.splice(index, 0, { entry, time });
    if (top.length > limit) top.pop();
  }
  return top.map(({ entry }) => entry);
}

export function noteDate(value: string | undefined, now: Date) {
  const date = new Date(value || '');
  if (!Number.isFinite(date.getTime())) return '时间未知';
  const two = (n: number) => String(n).padStart(2, '0');
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const time = two(date.getHours()) + ':' + two(date.getMinutes());
  if (date.toDateString() === now.toDateString()) return '今天 ' + time;
  if (date.toDateString() === yesterday.toDateString()) return '昨天 ' + time;
  const year = now.getFullYear() === date.getFullYear() ? '' : date.getFullYear() + '/';
  return year + two(date.getMonth() + 1) + '/' + two(date.getDate());
}
