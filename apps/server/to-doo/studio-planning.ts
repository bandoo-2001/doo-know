import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import type { AppDatabase } from '../../../packages/core/db.js';
import { workspaceWriteSync } from '../../../packages/core/workspace/gate.js';
import { studioPlanHistory } from './studio-plan-history.js';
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
  scope: z.string().max(128).optional(),
  datasetId: z.string().min(1).max(128),
  version: z.string().min(1).max(128),
  requestId: z.uuid(),
};
const previewInput = z.strictObject({
  ...identity,
  changes: z.array(toDooScheduleChangeSchema).min(1).max(96),
});
const applyInput = z.strictObject({ ...identity, plan: toDooEntitySchemas.plan });
const historyQuery = z.strictObject({
  scope: identity.scope,
  datasetId: identity.datasetId,
  before: z.coerce.number().int().positive().optional(),
});
const undoInput = z.strictObject({
  scope: identity.scope,
  datasetId: identity.datasetId,
  batchId: z.uuid(),
  requestId: z.uuid(),
});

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

export function registerStudioPlanning(
  app: FastifyInstance,
  service: () => ToDooService,
  db: AppDatabase,
  binding: () => string,
) {
  const history = studioPlanHistory(db);
  function scopeOf(req: FastifyRequest, expected?: string) {
    const owner = (req as FastifyRequest & { ownerId?: string }).ownerId;
    if (!owner) throw new HttpError(401, '需要登录');
    const scope = createHash('sha256')
      .update(JSON.stringify([owner, binding()]))
      .digest('hex');
    if (expected !== undefined && expected !== scope)
      throw new HttpError(409, '工作区已切换，请重新打开排期与统计。');
    return scope;
  }
  function inDataset(datasetId: string) {
    const todo = service();
    if (todo.snapshot({ kind: 'settings', limit: 1 }).datasetId !== datasetId)
      throw new HttpError(409, '任务数据集已切换，请重新核对。');
    return todo;
  }
  app.post('/api/studio/planning/preview', async (req) => {
    const { datasetId, version, requestId, changes, scope } = previewInput.parse(req.body);
    scopeOf(req, scope);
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
    const { datasetId, version, requestId, plan, scope } = applyInput.parse(req.body);
    if (plan.includeDependents || plan.conflicts.length || plan.appliedAt)
      throw new HttpError(409, '排期尚未完成核对');
    return workspaceWriteSync(db, { kind: 'to-doo.studio-plan' }, () => {
      const key = scopeOf(req, scope);
      const todo = service();
      const replay = !!todo.getReceipt(requestId);
      validate(todo, datasetId, version, plan.changes, replay);
      return history.apply(todo, key, datasetId, requestId, plan, replay);
    });
  });
  app.get('/api/studio/planning/history', async (req, reply) => {
    const { datasetId, scope, before } = historyQuery.parse(req.query);
    const key = scopeOf(req, scope);
    reply.header('cache-control', 'private, no-store');
    return history.list(inDataset(datasetId), key, datasetId, before);
  });
  app.post('/api/studio/planning/undo', async (req) => {
    const { datasetId, scope, batchId, requestId } = undoInput.parse(req.body);
    return workspaceWriteSync(db, { kind: 'to-doo.studio-undo' }, () => {
      const key = scopeOf(req, scope);
      return history.undo(inDataset(datasetId), key, datasetId, batchId, requestId);
    });
  });
}
