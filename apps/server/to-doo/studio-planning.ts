import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  toDooEntitySchemas,
  toDooScheduleChangeSchema,
  type ToDooEntityMap,
  type ToDooScheduleChange,
  type ToDooService,
} from '../../../shared/to-doo-contracts.js';
import { addDays, dateTimeInstant } from '../../../packages/core/to-doo/recurrence.js';
import { HttpError } from '../../../packages/core/errors.js';

const identity = {
  datasetId: z.string().min(1).max(128),
  version: z.string().min(1).max(128),
  requestId: z.uuid(),
};
const previewInput = z.strictObject({
  ...identity,
  changes: z.array(toDooScheduleChangeSchema).min(1).max(96),
});
const applyInput = z.strictObject({ ...identity, plan: toDooEntitySchemas.plan });

type CalendarEvent = ToDooEntityMap['calendarEvent'];

/** The normal plan validator covers task blocks, while these independent calendar
 * events can change after a preview. Both checks run again just before applying. */
export function studioCalendarConflict(
  changes: ToDooScheduleChange[],
  events: CalendarEvent[],
  zone: string,
) {
  const reserved = events
    .filter(
      (event) => !event.deletedAt && !event.seriesMaster && event.sourceStatus !== 'CANCELLED',
    )
    .map((event) => {
      const start = event.allDay
        ? dateTimeInstant({ date: event.start.date, time: null, timeZone: zone }, '00:00').getTime()
        : dateTimeInstant(event.start, '00:00', zone).getTime();
      const end = event.allDay
        ? dateTimeInstant(
            {
              date: event.end?.date || addDays(event.start.date, 1),
              time: null,
              timeZone: zone,
            },
            '00:00',
          ).getTime()
        : event.end
          ? dateTimeInstant(event.end, '00:00', zone).getTime()
          : start + 30 * 60_000;
      return { start, end };
    });
  return changes.some((change) => {
    const start = dateTimeInstant(change.start, '00:00', zone).getTime();
    const end = start + change.durationMinutes * 60_000;
    return reserved.some((event) => event.start < end && start < event.end);
  });
}

function validate(
  service: ToDooService,
  datasetId: string,
  version: string,
  changes: ToDooScheduleChange[],
  replay: boolean,
) {
  const day = changes[0]?.start.date;
  if (
    !day ||
    day < '0001-01-02' ||
    day > '9998-12-31' ||
    changes.length > 96 ||
    changes.some((c) => c.start.date !== day || !c.start.time || c.allDay || c.dateEndExclusive)
  )
    throw new HttpError(400, '请选择同一天的有效时间段');
  const state = service.snapshot({ kind: 'calendarEvent', from: day, to: day, limit: 500 });
  if (state.datasetId !== datasetId) throw new HttpError(409, '工作区已切换，请刷新后重试');
  // An interrupted write can be replayed only with its exact original command;
  // the domain checks the receipt's immutable fingerprint before returning it.
  if (replay) return;
  if (state.version !== version) throw new HttpError(409, '待办或日程已变化，请刷新后重新预览');
  if (state.page.truncated) throw new HttpError(409, '当日日程未完全载入，请先在日历核对');
  // The workspace intentionally limits its calendar window. A distant block
  // must not be mistaken for an unscheduled task by a client viewing today.
  const scheduled = service.snapshot({ all: true, kind: 'timeBlock' });
  if (scheduled.datasetId !== datasetId || scheduled.version !== version)
    throw new HttpError(409, '任务时间块已变化，请刷新后重试');
  const selected = new Map(changes.map((c) => [c.occurrenceId, c.blockId]));
  if (selected.size !== changes.length) throw new HttpError(400, '同一期任务只能安排一次');
  for (const block of scheduled.timeBlocks) {
    if (block.deletedAt || !block.occurrenceId || !selected.has(block.occurrenceId)) continue;
    if (block.id !== selected.get(block.occurrenceId) || block.allDay || block.start.time !== null)
      throw new HttpError(409, '该任务已有其他时间安排，请到日历核对');
  }
  const zone = state.settings.timeZone;
  const until = dateTimeInstant(
    { date: addDays(day, 1), time: null, timeZone: zone },
    '00:00',
  ).getTime();
  if (
    changes.some(
      (c) =>
        c.start.timeZone !== zone ||
        dateTimeInstant(c.start, '00:00', zone).getTime() + c.durationMinutes * 60000 > until,
    )
  )
    throw new HttpError(400, '排期超出所选日期或时区');
  if (studioCalendarConflict(changes, state.calendarEvents, zone))
    throw new HttpError(409, '存在日程冲突，请刷新后重新安排');
}

export function registerStudioPlanning(app: FastifyInstance, service: () => ToDooService) {
  app.post('/api/studio/planning/preview', async (req) => {
    const { datasetId, version, requestId, changes } = previewInput.parse(req.body);
    const todo = service();
    validate(todo, datasetId, version, changes, false);
    const result = todo.command({
      requestId,
      action: 'preview_plan',
      payload: {
        name: '工作台排期',
        changes,
        includeDependents: false,
        reason: '按截止时间、优先级和可用时段安排',
      },
    });
    return { preview: result.preview };
  });
  app.post('/api/studio/planning/apply', async (req) => {
    const { datasetId, version, requestId, plan } = applyInput.parse(req.body);
    if (plan.includeDependents || plan.conflicts.length || plan.appliedAt)
      throw new HttpError(409, '排期尚未完成核对');
    const todo = service();
    validate(todo, datasetId, version, plan.changes, !!todo.getReceipt(requestId));
    const result = todo.command({ requestId, action: 'apply_plan', payload: { plan } });
    return { ok: true, replayed: result.replayed };
  });
}
