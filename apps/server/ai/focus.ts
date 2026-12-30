import type { AppDatabase } from '../../../packages/core/db.js';
import { addDays, dateTimeInstant } from '../../../packages/core/to-doo/recurrence.js';
import { focusMinutes } from '../../../packages/core/to-doo/statistics.js';
import type { ReportPeriod } from '../../../shared/assistant-study.js';

// Sum settled intervals only. Never include session notes, topic names or task titles.
export function focusReport(
  db: AppDatabase,
  period: ReportPeriod | undefined,
  zone: string,
  allowed: (task: string | null, occurrence: string | null) => boolean,
  projectIds?: string[],
) {
  const midnight = (date: string) =>
    dateTimeInstant({ date, time: '00:00', timeZone: zone }).getTime();
  const start = period ? midnight(period.first) : -Infinity,
    end = period ? midnight(addDays(period.last, 1)) : Infinity;
  const records = db
    .prepare(
      `SELECT f.data session,t.data task,o.id occurrence FROM todo_entities f
    LEFT JOIN todo_entities o ON o.kind='occurrence' AND o.id=json_extract(f.data,'$.occurrenceId') AND json_extract(o.data,'$.deletedAt') IS NULL
    LEFT JOIN todo_entities t ON t.kind='task' AND t.id=json_extract(o.data,'$.taskId')
      AND json_extract(t.data,'$.deletedAt') IS NULL AND json_extract(t.data,'$.archivedAt') IS NULL
    WHERE f.kind='focusSession' AND json_extract(f.data,'$.deletedAt') IS NULL
      AND json_extract(f.data,'$.status')='finished' AND json_extract(f.data,'$.mode')!='break'
      AND (json_extract(f.data,'$.occurrenceId') IS NULL OR t.id IS NOT NULL)
      AND (@ids IS NULL OR o.id IN (SELECT value FROM json_each(@ids)))
    ORDER BY json_extract(f.data,'$.updatedAt') DESC,f.id LIMIT 2001`,
    )
    .iterate({ ids: projectIds ? JSON.stringify(projectIds) : null }) as Iterable<{
    session: string;
    task: string | null;
    occurrence: string | null;
  }>;
  let total = 0,
    n = 0;
  const now = new Date();
  for (const row of records) {
    if (++n > 2000) break;
    if (allowed(row.task, row.occurrence))
      total += focusMinutes(JSON.parse(row.session), now, start, end);
  }
  if (!total) return '';
  return (
    '已结束专注时长合计 ' +
    Math.round(total * 10) / 10 +
    ' 分钟' +
    (n > 2000 ? '（限最近更新的 2000 条，统计可能不完整）' : '')
  );
}
