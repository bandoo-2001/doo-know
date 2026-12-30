import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { officeDigest } from '../../../packages/core/office/notebook-files.js';
import { studioSchema } from '../../../shared/studio.js';
import type { AiInput, AiPreferences, AiSource } from '../../../shared/ai-contracts.js';
import {
  toDooDate,
  type ToDooTask,
  type ToDooOccurrence,
  type ToDooEntityMap,
} from '../../../shared/to-doo-contracts.js';
import { allowed, hash } from './evidence.js';
import { scheduleDisplayDate, dateTimeInstant } from '../../../packages/core/to-doo/recurrence.js';
import { focusReport } from './focus.js';
import { projectPeriod } from '../../../shared/ai-contracts.js';

export const projectSchema = z.strictObject({
  id: z.uuid(),
  period: z.enum(['all', 'day', 'week', 'month']),
  date: toDooDate.refine((d) => d >= '0100-01-01' && d <= '9998-12-31'),
  journal: z.boolean(),
  timeZone: z
    .string()
    .min(1)
    .max(100)
    .refine((timeZone) => {
      try {
        new Intl.DateTimeFormat('sv-SE', { timeZone });
        return true;
      } catch {
        return false;
      }
    })
    .optional(),
});

type ProjectSnapshot = { revision: string; sources: Omit<AiSource, 'index'>[]; warnings: string[] };
export function projectEvidence(
  db: AppDatabase,
  owner: string,
  binding: (() => string) | undefined,
  input: AiInput,
  prefs: AiPreferences,
  local: boolean,
): ProjectSnapshot | undefined {
  const focus = input.project;
  if (!focus) return;
  if (!binding) fail(409, 'AI_PROJECT', '当前知识库未关联项目空间');
  if (
    !['picked', 'none'].includes(input.scope) ||
    input.includeMemory ||
    input.noteId ||
    input.selection ||
    input.folder ||
    !!input.noteIds?.length !== (input.scope === 'picked') ||
    !['ask', 'organize', 'tasks', 'review'].includes(input.job)
  )
    fail(400, 'AI_PROJECT_SCOPE', '项目问答只允许指定资料、本项目的任务和工作日志');
  const scope = hash(JSON.stringify([owner, binding()]));
  const json = db.prepare('SELECT payload FROM personal_studio WHERE scope=?').pluck().get(scope);
  const project =
    typeof json === 'string'
      ? studioSchema.parse(JSON.parse(json)).projects.find((item) => item.id === focus.id)
      : undefined;
  if (!project) fail(409, 'AI_PROJECT', '项目已移除或知识库已更换');
  const ids = new Set(project.notes.filter((id) => !id.startsWith('file-')));
  for (const path of project.files) ids.add('file-' + officeDigest(path));
  if (input.noteIds?.some((id) => !ids.has(id)))
    fail(403, 'AI_PROJECT_SCOPE', '资料已脱离项目，请重新选择');
  const period = projectPeriod(focus);
  const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: focus.timeZone });
  const calendarDay = (date: Date) => dateFormat.format(date);
  const timeZone = dateFormat.resolvedOptions().timeZone;
  const clocks = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const window = period ? period.first + ' 至 ' + period.last : '全部日期';
  const includes = (date?: string | null) =>
    !period || (!!date && date >= period.first && date <= period.last);
  const sources: ProjectSnapshot['sources'] = [];
  const warnings: string[] = [];
  const paths = new Map<string, string | undefined>();
  const getPath = db.prepare('SELECT path FROM notes WHERE active=1 AND id=?').pluck();
  function activeAllowed(id: string) {
    if (!paths.has(id)) paths.set(id, getPath.get(id) as string | undefined);
    const path = paths.get(id);
    return !!path && allowed(path, prefs, local);
  }
  function add(title: string, lines: string[], budget: number) {
    if (!lines.length) return;
    const text = lines.join('\n');
    if (text.length > budget) warnings.push('项目资料较多，仅显示和发送预览中列出的部分');
    const excerpt = text.slice(0, budget).replace(/[\uD800-\uDBFF]$/, '');
    sources.push({
      kind: 'project',
      title: title + ' · ' + window,
      text: excerpt,
      hash: hash(excerpt),
    });
  }
  if (focus.journal) {
    if (
      !local &&
      (project.notes.some((id) => !activeAllowed(id)) ||
        project.files.some((path) => !allowed(path, prefs, local)))
    )
      fail(403, 'AI_PROJECT_PRIVATE', '项目包含私人或失效资料，请关闭日志选项或使用本地模型');
    add(
      '项目日志',
      project.journal
        .filter((log) => includes(calendarDay(new Date(log.at))))
        .map((log) => calendarDay(new Date(log.at)) + ' · ' + log.text),
      5000,
    );
  }
  if (input.includeTasks && project.tasks.length) {
    const linked = JSON.stringify(project.tasks);
    const rows = db
      .prepare(
        `SELECT t.data task,o.data occurrence
     FROM todo_entities o JOIN todo_entities t ON t.kind='task' AND t.id=json_extract(o.data,'$.taskId')
     WHERE o.kind='occurrence' AND t.id IN (SELECT value FROM json_each(?))
       AND json_extract(o.data,'$.deletedAt') IS NULL AND json_extract(t.data,'$.deletedAt') IS NULL
       AND json_extract(t.data,'$.archivedAt') IS NULL
     ORDER BY json_extract(o.data,'$.updatedAt') DESC,o.id LIMIT 1001`,
      )
      .all(linked) as { task: string; occurrence: string }[];
    const permitted = new Map<string, string>();
    const lines: string[] = [];
    const states = {
      done: '完成',
      todo: '待办',
      doing: '进行中',
      blocked: '受阻',
      cancelled: '取消',
      skipped: '跳过',
    };
    let omitted = false;
    for (const row of rows.slice(0, 1000)) {
      const t = JSON.parse(row.task) as ToDooTask,
        o = JSON.parse(row.occurrence) as ToDooOccurrence;
      const refs = [t.source?.noteId, ...t.noteRefs.map((n) => n.noteId)].filter(
        (id): id is string => !!id,
      );
      if (!local && refs.some((id) => !activeAllowed(id))) {
        omitted = true;
        continue;
      }
      const title = o.titleOverride || t.title;
      permitted.set(o.id, title);
      const completed = o.completedAt ? calendarDay(new Date(o.completedAt)) : undefined;
      const due = o.due ? scheduleDisplayDate(o.due, timeZone) : null;
      const days = completed
        ? [completed]
        : [o.scheduledDate, due, calendarDay(new Date(o.updatedAt))];
      if (!days.some(includes)) continue;
      lines.push(
        [
          states[o.status],
          title,
          o.scheduledDate && '计划 ' + o.scheduledDate,
          due && '到期 ' + due,
          completed && '完成 ' + completed,
        ]
          .filter(Boolean)
          .join(' · '),
      );
    }
    if (rows.length > 1000) warnings.push('任务较多，仅检查最近更新的 1000 期');
    if (omitted) warnings.push('已排除关联私人或失效笔记的任务与时间块');
    add('项目任务', lines, 5000);
    if (permitted.size) {
      if (input.includeFocus) {
        const summary = focusReport(db, period, timeZone, () => true, [...permitted.keys()]);
        if (summary) add('项目专注', [summary], 300);
        else warnings.push('未找到可计入项目的已结束专注记录');
      }
      const blocks = db
        .prepare(
          `SELECT data FROM todo_entities
     WHERE kind='timeBlock' AND json_extract(data,'$.occurrenceId') IN (SELECT value FROM json_each(?))
       AND json_extract(data,'$.deletedAt') IS NULL AND json_extract(data,'$.start.date') BETWEEN date(?,'-2 days') AND date(?,'+2 days')
     ORDER BY json_extract(data,'$.start.date') DESC,json_extract(data,'$.start.time'),id LIMIT 501`,
        )
        .pluck()
        .all(
          JSON.stringify([...permitted.keys()]),
          period?.first ?? '0001-01-01',
          period?.last ?? '9998-12-31',
        ) as string[];
      if (blocks.length > 500) warnings.push('时间块较多，仅检查最近 500 个');
      add(
        '项目时间块',
        blocks
          .slice(0, 500)
          .map((raw) => {
            const b = JSON.parse(raw) as ToDooEntityMap['timeBlock'];
            const fixed =
              b.start.time && b.start.timeMode !== 'floating' ? dateTimeInstant(b.start) : null;
            const when = fixed ? calendarDay(fixed) : b.start.date;
            if (!includes(when)) return '';
            return [
              when,
              fixed ? clocks.format(fixed) : b.start.time,
              b.title || permitted.get(b.occurrenceId!),
              b.durationMinutes + ' 分钟',
            ]
              .filter(Boolean)
              .join(' · ');
          })
          .filter(Boolean),
        2400,
      );
    }
  }
  if (period)
    warnings.push(
      '任务和日志按 ' +
        dateFormat.resolvedOptions().timeZone +
        ' 的日期 ' +
        window +
        ' 筛选。所选文档为背景材料，请核对文中日期',
    );
  if (input.includeTasks && !sources.some((s) => s.title.startsWith('项目任务')))
    warnings.push('此范围内未找到可用项目任务');
  // Private workspace metadata remains on the server. It is only used as an invalidation key.
  return { revision: hash(JSON.stringify([scope, focus, project, sources])), sources, warnings };
}
