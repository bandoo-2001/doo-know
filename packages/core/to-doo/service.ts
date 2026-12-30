import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../db.js';
import { readKnowledgeDataFile, writeKnowledgeDataFile } from '../knowledge-data.js';
import type { NoteService } from '../notes.js';
import type { AppConfig } from '../../../shared/contracts.js';
import { validateToDooAnniversaryImage } from './assets.js';
import { registerStudioUndo, studioUndoStatus } from './studio-undo.js';
import {
  toDooCommandSchema,
  toDooEntitySchemas,
  toDooHabitRuleSchema,
  TO_DOO_LIST_MAX_DEPTH,
  resolveToDooStatusSelection,
  type ToDooStatusSelectionInput,
  type ToDooEntityKind,
  type ToDooEntity,
  type ToDooEntityMap,
  type ToDooCommandResult,
  type ToDooQuery,
  type ToDooService,
  type ToDooCheckpoint,
  type ToDooTask,
  type ToDooOccurrence,
  type ToDooPlan,
} from '../../../shared/to-doo-contracts.js';
import {
  createToDooStore,
  parseEntity,
  toDooError,
  toDooHash,
  canonical,
  type PendingEntity,
  type ToDooState,
} from './store.js';
import {
  stableToDooId,
  expandRecurrence,
  addDays,
  addMonths,
  dateTimeInstant,
  localDate,
  scheduleTimeZone,
} from './recurrence.js';
import { validateToDooPlan, previewToDooDependentAdjustment } from './planning.js';
import type { ToDooCommandContext } from '../../../shared/to-doo-contracts.js';
import { buildToDooSnapshot, statistics } from './queries.js';
import { readToDooFocusHistory } from './focus.js';
import { resolveToDooReminderSource } from './reminder-source.js';
import { getHabitGoalMode, getHabitPeriod } from '../../../shared/to-doo-habits.js';
import { habitCheckpointInput, isHabitCheckpointContinuation, registerHabitCheckpointWriter } from './habit-checkpoint.js';

export function interruptImportedToDooFocusSession<T extends Record<string, unknown>>(session: T) {
  if (session.status !== 'running') return session;
  const segments = toDooEntitySchemas.focusSession.shape.segments.parse(session.segments);
  return {
    ...session,
    status: 'interrupted' as const,
    segments: segments.map((part) => (part.end ? part : { ...part, end: part.start })),
  };
}

function validateListRelations(s: ToDooState) {
  for (const list of s.list.values()) {
    if (list.deletedAt) continue;
    const seen = new Set([list.id]);
    let current = list,
      depth = 1;
    while (current.parentId) {
      const parent = s.list.get(current.parentId);
      if (!parent || parent.deletedAt) toDooError('上级清单不存在或已删除，请先移动子清单', 400);
      if (seen.has(parent.id)) toDooError('清单层级存在循环，不能选择自己或子清单作为上级', 400);
      if (!list.archivedAt && parent.archivedAt)
        toDooError('上级清单已归档，请先归档或移动子清单', 400);
      seen.add(parent.id);
      current = parent;
      if (++depth > TO_DOO_LIST_MAX_DEPTH)
        toDooError(`清单层级最多支持 ${TO_DOO_LIST_MAX_DEPTH} 层，请选择其他上级清单`, 400);
    }
  }
}

function validateRelations(s: ToDooState, changedIds?: Set<string>) {
  const affected = changedIds ?? new Set(s.task.keys());
  if (!affected.size) return;
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const task of s.task.values())
      if (task.parentTaskId && affected.has(task.parentTaskId) && !affected.has(task.id)) {
        affected.add(task.id);
        expanded = true;
      }
  }
  const colors = new Map<string, number>();
  function dependencies(id: string, depth = 0) {
    if (colors.get(id) === 1) toDooError('任务依赖存在循环', 400);
    if (colors.get(id) === 2) return;
    if (depth > 1000) toDooError('依赖链过深，请拆分项目', 400);
    const task = s.task.get(id);
    if (!task || task.deletedAt) return;
    colors.set(id, 1);
    for (const dep of task.dependencies) dependencies(dep.taskId, depth + 1);
    colors.set(id, 2);
  }
  for (const id of affected) {
    const task = s.task.get(id);
    if (!task || task.deletedAt) continue;
    const section = task.sectionId ? s.section.get(task.sectionId) : undefined;
    if (section && !section.deletedAt && section.listId !== task.listId)
      toDooError('任务分组不属于当前清单', 400);
    const seen = new Set([id]);
    let current = task,
      depth = 1;
    while (current.parentTaskId) {
      const parent = s.task.get(current.parentTaskId);
      if (!parent || parent.deletedAt) break;
      if (seen.has(parent.id)) toDooError('任务层级存在循环', 400);
      seen.add(parent.id);
      if (parent.listId !== task.listId) toDooError('子树必须位于同一清单', 400);
      current = parent;
      if (++depth > (s.settings.get('settings')?.maxDepth ?? 8))
        toDooError('任务层级超过设置上限', 400);
    }
    dependencies(id);
  }
}

export function createToDooService(
  config: AppConfig,
  db: AppDatabase,
  _notes: NoteService,
): ToDooService {
  const store = createToDooStore(config, db);
  function mutate(
    requestId: string,
    input: unknown,
    operation: (ctx: ReturnType<typeof context>) => string[],
    extra?: {
      workspace?: ToDooCommandContext['workspace'];
      receipts?: ToDooCheckpoint['receipts'];
      transactions?: unknown[];
      adoptDatasetId?: string;
    },
  ): ToDooCommandResult {
    const result = store.execute(requestId, input, (state) => {
      const ctx = context(state, requestId);
      const ids = operation(ctx);
      ctx.completeParents();
      if ([...ctx.changes.values()].some((change) => change.kind === 'list'))
        validateListRelations(state);
      validateRelations(
        state,
        [...ctx.changes.values()].some((c) => c.kind === 'settings')
          ? undefined
          : new Set(
              [...ctx.changes.values()].filter((c) => c.kind === 'task').map((c) => c.entity.id),
            ),
      );
      return {
        changes: [...ctx.changes.values()],
        ids,
        importedReceipts: extra?.receipts,
        importedTransactions: extra?.transactions,
        adoptDatasetId: extra?.adoptDatasetId,
      };
    });
    return {
      transactionId: result.receipt.transactionId,
      replayed: result.replayed,
      changed: result.receipt.changed,
      ids: result.receipt.ids,
      snapshot: snapshot(extra?.workspace?.query, !!extra?.workspace),
    };
  }
  function context(state: ToDooState, requestId: string) {
    const changes = new Map<string, PendingEntity>(),
      now = new Date().toISOString();
    let deletionAt: string | undefined;
    function deletionTimestamp() {
      if (deletionAt) return deletionAt;
      // Restore groups share this timestamp; keep separate deletions distinct
      // even when the clock repeats or moves backwards.
      let instant = Date.parse(now);
      for (const collection of Object.values(state))
        for (const entity of collection.values())
          if (entity.deletedAt) instant = Math.max(instant, Date.parse(entity.deletedAt) + 1);
      deletionAt = new Date(instant).toISOString();
      return deletionAt;
    }
    function get<K extends ToDooEntityKind>(kind: K, id: string): ToDooEntityMap[K] {
      const entity = state[kind].get(id);
      if (!entity) toDooError('项目不存在或尚未同步', 404, 'TO_DOO_NOT_FOUND');
      return entity;
    }
    function check(kind: ToDooEntityKind, id: string, revision: string) {
      const e = get(kind, id);
      if (e.revision !== revision) toDooError('内容版本已变化，请重新核对');
    }
    function put<K extends ToDooEntityKind>(
      kind: K,
      value: Record<string, unknown>,
      expectedRevision?: string | null,
    ): ToDooEntityMap[K] {
      const id = typeof value.id === 'string' ? value.id : randomUUID(),
        current = state[kind].get(id);
      if (expectedRevision !== undefined && (current?.revision ?? null) !== expectedRevision)
        toDooError('内容版本已变化，请重新核对');
      const key = kind + '\0' + id,
        prior = changes.get(key);
      const entity = parseEntity(kind, {
        ...current,
        ...value,
        id,
        revision: randomUUID(),
        createdAt: current?.createdAt ?? value.createdAt ?? now,
        updatedAt: now,
        deletedAt: Object.hasOwn(value, 'deletedAt')
          ? value.deletedAt
          : (current?.deletedAt ?? null),
      });
      (state[kind] as Map<string, ToDooEntity>).set(id, entity);
      changes.set(key, {
        kind,
        entity,
        expectedRevision: prior ? prior.expectedRevision : (current?.revision ?? null),
      });
      return entity;
    }
    function activity(
      action: string,
      entityId: string,
      occurrenceId: string | null = null,
      summary = '',
      reversesId: string | null = null,
    ) {
      return put('activity', {
        id: stableToDooId(requestId, action, entityId, occurrenceId ?? ''),
        action,
        entityId,
        occurrenceId,
        at: now,
        summary,
        reversesId,
        requestId,
      });
    }
    function descendants(ids: string[], include = true): ToDooTask[] {
      const result = new Set(ids);
      if (include) {
        let changed = true;
        while (changed) {
          changed = false;
          for (const t of state.task.values())
            if (t.parentTaskId && result.has(t.parentTaskId) && !result.has(t.id)) {
              result.add(t.id);
              changed = true;
            }
        }
      }
      return [...result].map((id) => get('task', id));
    }
    function setTaskDeleted(task: ToDooTask, restore: boolean) {
      if (restore ? !task.deletedAt : !!task.deletedAt) return;
      const deletedAt = restore ? null : deletionTimestamp();
      put('task', { ...task, deletedAt });
      for (const item of state.occurrence.values())
        if (
          item.taskId === task.id &&
          (restore ? item.deletedAt === task.deletedAt : !item.deletedAt)
        )
          put('occurrence', { ...item, deletedAt });
    }
    function recurrenceOwner(task: ToDooTask): ToDooTask | null {
      let current = task;
      const seen = new Set<string>();
      while (true) {
        if (seen.has(current.id)) toDooError('任务层级存在循环', 400);
        seen.add(current.id);
        if (current.recurrence) return current;
        if (!current.inheritRecurrence || !current.parentTaskId) return null;
        const parent = state.task.get(current.parentTaskId);
        if (!parent) return null;
        current = parent;
      }
    }
    function effectiveRule(task: ToDooTask): ToDooTask['recurrence'] {
      return recurrenceOwner(task)?.recurrence ?? null;
    }
    const workspaceTimeZone = () => state.settings.get('settings')?.timeZone ?? 'UTC';
    function recurringDue(date: string, rule: ToDooTask['recurrence']): ToDooOccurrence['due'] {
      return {
        date,
        time: rule?.time ?? null,
        timeZone: rule?.timeZone ?? workspaceTimeZone(),
        ...(rule?.timeMode ? { timeMode: rule.timeMode } : {}),
      };
    }
    function occurrence(
      task: ToDooTask,
      cycleKey: string,
      date: string | null,
      rule: ToDooTask['recurrence'],
      due?: ToDooOccurrence['due'],
      predecessorId: string | null = null,
    ): ToDooOccurrence {
      const id = stableToDooId(task.id, cycleKey),
        existing = state.occurrence.get(id);
      if (existing) return existing;
      const parent = task.parentTaskId
        ? state.occurrence.get(stableToDooId(task.parentTaskId, cycleKey)) ??
          [...state.occurrence.values()].find(
            (o) => o.taskId === task.parentTaskId && o.cycleKey === cycleKey,
          )
        : undefined;
      const exception = [...state.exception.values()].find(
        (e) => e.taskId === task.id && e.cycleKey === cycleKey && !e.deletedAt,
      );
      return put('occurrence', {
        id,
        taskId: task.id,
        cycleKey,
        seriesSegmentId: rule?.id ?? null,
        parentOccurrenceId: parent?.id ?? null,
        status: exception?.kind === 'skip' ? 'skipped' : 'todo',
        scheduledDate: date,
        due: exception?.due ?? due ?? (date ? recurringDue(date, rule) : null),
        scheduleRevision: randomUUID(),
        titleOverride: exception?.title ?? null,
        predecessorId,
      });
    }
    function materialize(task: ToDooTask, from: string, to: string): string[] {
      const rule = effectiveRule(task);
      if (!rule) {
        const saved = [...state.occurrence.values()].filter(
          (o) => o.taskId === task.id && o.seriesSegmentId === null && !o.deletedAt,
        );
        return saved.length ? saved.map((o) => o.id) : [occurrence(task, 'once', null, null).id];
      }
      if (rule.frequency === 'after_completion') {
        const existing = [...state.occurrence.values()].filter(
          (o) => o.taskId === task.id && o.seriesSegmentId === rule.id,
        );
        return existing.length
          ? existing.map((o) => o.id)
          : [occurrence(task, rule.id + ':sequence:0', rule.anchorDate, rule).id];
      }
      return expandRecurrence(rule, from, to).map(
        (p) => occurrence(task, p.cycleKey, p.date, rule).id,
      );
    }
    function rollRecurringWindow(at: Date) {
      const families = new Map<string, { rule: NonNullable<ToDooTask['recurrence']>; tasks: ToDooTask[] }>();
      const active = (row: { deletedAt: string | null; archivedAt: string | null }) =>
        !row.deletedAt && !row.archivedAt;
      for (const task of state.task.values()) {
        if (!active(task)) continue;
        const list = task.listId ? state.list.get(task.listId) : undefined;
        if (list && !active(list)) continue;
        const owner = recurrenceOwner(task);
        const rule = owner?.recurrence;
        if (!owner || !active(owner) || !rule || rule.endedAt || rule.frequency === 'after_completion')
          continue;
        const family = families.get(owner.id) ?? { rule, tasks: [] };
        family.tasks.push(task);
        families.set(owner.id, family);
      }
      const ids: string[] = [];
      let nextCheck = Infinity;
      const days = new Map<string, string>();
      for (const { rule, tasks } of families.values()) {
        const zone = scheduleTimeZone(rule, workspaceTimeZone());
        const day = days.get(zone) ?? localDate(at, zone);
        if (!days.has(zone)) {
          days.set(zone, day);
          nextCheck = Math.min(nextCheck, dateTimeInstant({ date: addDays(day, 1), time: '00:00', timeZone: zone }).getTime());
        }
        let lookBack = 30, lookAhead = 90;
        for (const task of tasks)
          for (const reminder of task.reminders) {
            lookBack = Math.max(lookBack, 30 + Math.ceil(reminder.offsetMinutes / 1440));
            lookAhead = Math.max(lookAhead, 1 + Math.ceil(-reminder.offsetMinutes / 1440));
          }
        const depth = (task: ToDooTask) => {
          let parent = task.parentTaskId, levels = 0;
          while (parent && levels < 32) {
            levels++;
            parent = state.task.get(parent)?.parentTaskId ?? null;
          }
          return levels;
        };
        tasks.sort((a, b) => depth(a) - depth(b));
        for (const { date, cycleKey } of expandRecurrence(rule, addDays(day, -lookBack), addDays(day, lookAhead)))
          for (const task of tasks) {
            if (state.occurrence.has(stableToDooId(task.id, cycleKey))) continue;
            if (ids.length === 500) return { ids, nextCheck: at.getTime() };
            ids.push(occurrence(task, cycleKey, date, rule).id);
          }
      }
      return { ids, nextCheck };
    }
    function createTask(value: Record<string, unknown>): ToDooTask {
      const { due, plan, initialStatus, ...fields } = value;
      const task = put('task', fields, null);
      const rule = effectiveRule(task);
      let occurrenceId: string;
      if (rule) {
        const ids = materialize(task, rule.anchorDate, addDays(rule.anchorDate, 90));
        occurrenceId = ids[0];
      } else
        occurrenceId = occurrence(task, 'once', (due as any)?.date ?? null, null, due as any).id;
      if (plan && occurrenceId)
        put('timeBlock', {
          occurrenceId,
          start: plan,
          durationMinutes:
            task.estimateMinutes ?? state.settings.get('settings')?.defaultDurationMinutes ?? 30,
        });
      // Creation and the first execution status share one transaction and the normal
      // status guards, including reopening a completed parent when a child starts.
      if (occurrenceId && initialStatus)
        setStatus(occurrenceId, initialStatus as ToDooOccurrence['status'], false);
      if (task.parentTaskId && !initialStatus && task.listId && state.list.get(task.listId)?.autoCompleteParents)
        for (const row of state.occurrence.values())
          if (row.taskId === task.id && row.status === 'todo') reopenParents(row);
      return task;
    }
    function statusSelection(input: ToDooStatusSelectionInput) {
      try {
        return resolveToDooStatusSelection(
          { tasks: [...state.task.values()], occurrences: [...state.occurrence.values()] },
          input,
        );
      } catch (error) {
        toDooError(error instanceof Error ? error.message : '无法核对实例选择');
      }
    }
    function checkStatusSelection(
      selection: ReturnType<typeof resolveToDooStatusSelection>,
      frozenIds: readonly string[] | undefined,
      revisions: Record<string, string> | undefined,
    ) {
      if (!frozenIds || !revisions)
        toDooError('状态批量或级联操作需要冻结实例集合与每个成员的预期版本', 400);
      if (new Set(frozenIds).size !== frozenIds.length) toDooError('冻结实例集合不能重复', 400);
      for (const id of frozenIds) {
        const occurrence = get('occurrence', id);
        const revision = revisions[id];
        if (!revision) toDooError('缺少执行实例预期版本：' + id, 400);
        check('occurrence', id, revision);
        const taskRevision = revisions[occurrence.taskId];
        if (!taskRevision) toDooError('缺少任务预期版本：' + occurrence.taskId, 400);
        check('task', occurrence.taskId, taskRevision);
      }
      for (const id of selection.taskIds) {
        const revision = revisions[id];
        if (!revision) toDooError('缺少任务预期版本：' + id, 400);
        check('task', id, revision);
      }
      const actual = new Set(selection.occurrenceIds);
      if (actual.size !== frozenIds.length || frozenIds.some((id) => !actual.has(id)))
        toDooError('实例选择集合已变化，请重新载入并确认');
      for (const id of selection.occurrenceIds) {
        const revision = revisions[id];
        if (!revision) toDooError('缺少执行实例预期版本：' + id, 400);
        check('occurrence', id, revision);
      }
    }
    function applyStatusSelection(
      selection: ReturnType<typeof resolveToDooStatusSelection>,
      status: ToDooOccurrence['status'],
      rootId?: string,
      summary?: string,
      at?: string,
    ) {
      for (const id of selection.leafFirstOccurrenceIds)
        setStatus(id, status, false, id === rootId ? summary : undefined, at, false);
      if (['todo', 'doing', 'blocked'].includes(status)) {
        const explicit = new Set(selection.leafFirstOccurrenceIds);
        for (const id of selection.occurrenceIds)
          if (!explicit.has(id) && get('occurrence', id).status === 'done')
            setStatus(id, 'todo', false, undefined, at, false);
      }
    }
    // Defer until all explicitly selected occurrences have been written. In a
    // cascade or batch the same parent may itself have an explicit action.
    const finished = new Map<string, string | undefined>();
    function parentOf(child: ToDooOccurrence) {
      const task = state.task.get(child.taskId);
      if (!task?.parentTaskId || task.deletedAt || child.deletedAt) return;
      const parent = state.task.get(task.parentTaskId);
      if (!parent || parent.deletedAt || parent.listId !== task.listId) return;
      const period = child.parentOccurrenceId
        ? state.occurrence.get(child.parentOccurrenceId)
        : !task.recurrence && [...state.occurrence.values()].find(
            (o) => !o.deletedAt && o.taskId === parent.id && o.cycleKey === child.cycleKey,
          );
      if (period && !period.deletedAt && period.taskId === parent.id &&
          period.cycleKey === child.cycleKey) return period;
    }
    function enabled(o: ToDooOccurrence) {
      const task = state.task.get(o.taskId);
      const list = task?.listId && state.list.get(task.listId);
      return list && !list.deletedAt && !list.archivedAt && !task?.archivedAt && list.autoCompleteParents;
    }
    function completeParents() {
      // setStatus can append the newly finished parent, propagating to its
      // own parent. Only the affected cycle participates; never scan other days
      // for completion or mark an entirely skipped/cancelled family done.
      for (const [id, at] of finished) {
        const child = get('occurrence', id);
        if (!enabled(child)) continue;
        const parent = parentOf(child);
        if (!parent || !enabled(parent) || !['todo','doing','blocked'].includes(parent.status)) continue;
        let anyDone = false, pending = false;
        for (const sibling of state.occurrence.values()) {
          if (sibling.deletedAt || sibling.cycleKey !== parent.cycleKey ||
              state.task.get(sibling.taskId)?.parentTaskId !== parent.taskId ||
              parentOf(sibling)?.id !== parent.id) continue;
          if (sibling.status === 'done') anyDone = true;
          else if (sibling.status !== 'skipped' && sibling.status !== 'cancelled') {
            pending = true;
            break;
          }
        }
        if (!pending && anyDone) setStatus(parent.id, 'done', false, undefined, at);
      }
    }
    function setStatus(
      id: string,
      status: ToDooOccurrence['status'],
      cascade: boolean,
      resultSummary?: string,
      at?: string,
      reopenAncestors = true,
    ) {
      let target = get('occurrence', id);
      const task = get('task', target.taskId);
      const execution: ToDooOccurrence[] = [target],
        seen = new Set([target.id]);
      for (const parent of execution)
        for (const candidate of state.occurrence.values()) {
          if (candidate.deletedAt || seen.has(candidate.id)) continue;
          const candidateTask = state.task.get(candidate.taskId);
          const linked = candidate.parentOccurrenceId === parent.id;
          const legacySamePeriod =
            !candidate.parentOccurrenceId &&
            candidateTask?.parentTaskId === parent.taskId &&
            !candidateTask.recurrence &&
            candidate.cycleKey === parent.cycleKey;
          if (linked || legacySamePeriod) {
            seen.add(candidate.id);
            execution.push(candidate);
          }
        }
      const selected = cascade ? execution : [target];
      if (
        !cascade &&
        status === 'done' &&
        execution.slice(1).some((o) => !['done', 'cancelled', 'skipped'].includes(o.status))
      )
        toDooError('父任务仍有未完成子项，请选择完成整棵子树');
      for (const old of selected) {
        if (old.status === status && resultSummary === undefined) continue;
        const completedAt = status === 'done' ? (at ?? now) : null;
        const next = put('occurrence', {
          ...old,
          status,
          completedAt,
          resultSummary: resultSummary ?? old.resultSummary,
          manuallyEdited: true,
        });
        activity(
          status === 'done' ? 'complete' : status === 'todo' ? 'reopen' : status,
          old.taskId,
          old.id,
        );
        if (['done', 'skipped', 'cancelled'].includes(status)) finished.set(old.id, at);
        const ownTask = get('task', old.taskId),
          owner = recurrenceOwner(ownTask),
          rule = owner?.recurrence;
        if (
          status === 'done' &&
          rule?.frequency === 'after_completion' &&
          !rule.endedAt &&
          owner?.id === ownTask.id &&
          old.seriesSegmentId === rule.id
        ) {
          const baseDate = localDate(
              new Date(completedAt!),
              scheduleTimeZone(rule, workspaceTimeZone()),
            ),
            nextDate =
              rule.completionUnit === 'month'
                ? addMonths(baseDate, rule.interval)!
                : addDays(baseDate, rule.interval * (rule.completionUnit === 'week' ? 7 : 1));
          const cycleKey = rule.id + ':after:' + old.id,
            rootSuccessor = state.occurrence.get(stableToDooId(owner.id, cycleKey));
          const count = [...state.occurrence.values()].filter(
            (o) => o.taskId === owner.id && o.seriesSegmentId === rule.id,
          ).length;
          if (
            (!rule.until || nextDate <= rule.until) &&
            (rootSuccessor || !rule.count || count < rule.count)
          ) {
            const family = descendants([owner.id]).filter(
              (t) => !t.deletedAt && recurrenceOwner(t)?.id === owner.id,
            );
            const depth = (task: ToDooTask) => {
              let n = 0,
                current = task;
              while (current.id !== owner.id && current.parentTaskId) {
                n++;
                current = get('task', current.parentTaskId);
              }
              return n;
            };
            family.sort((a, b) => depth(a) - depth(b));
            const familyDate =
              rootSuccessor && (rootSuccessor.manuallyEdited || rootSuccessor.status !== 'todo')
                ? (rootSuccessor.scheduledDate ?? nextDate)
                : nextDate;
            for (const member of family) {
              const previous = [...state.occurrence.values()].find(
                  (o) => o.taskId === member.id && o.cycleKey === old.cycleKey && !o.deletedAt,
                ),
                existing = state.occurrence.get(stableToDooId(member.id, cycleKey));
              if (!existing)
                occurrence(member, cycleKey, familyDate, rule, undefined, previous?.id ?? null);
              else if (!existing.manuallyEdited && existing.status === 'todo')
                put('occurrence', {
                  ...existing,
                  scheduledDate: familyDate,
                  due: recurringDue(familyDate, rule),
                  scheduleRevision: randomUUID(),
                });
            }
          }
        }
      }
      if (reopenAncestors && status !== 'done' && status !== 'cancelled' && status !== 'skipped') {
        reopenParents(target);
      }
    }
    function reopenParents(target: ToDooOccurrence) {
      const seen = new Set<string>();
      for (let p = parentOf(target); p && !seen.has(p.id); p = parentOf(p)) {
        seen.add(p.id);
        if (p.status === 'done')
          put('occurrence', { ...p, status: 'todo', completedAt: null, manuallyEdited: true });
      }
    }
    function changeRule(
      taskId: string,
      ruleInput: ToDooTask['recurrence'],
      scope: 'all' | 'future',
      fromDate?: string,
    ): ToDooTask {
      const task = get('task', taskId),
        from =
          scope === 'future'
            ? (fromDate ?? localDate(
                new Date(now),
                ruleInput ? scheduleTimeZone(ruleInput, workspaceTimeZone()) : 'UTC',
              ))
            : (task.recurrence?.anchorDate ?? '0001-01-01');
      const members = descendants([taskId]).filter((t) => {
        let current = t;
        while (current.id !== taskId) {
          if (current.recurrence || !current.inheritRecurrence || !current.parentTaskId)
            return false;
          const parent = state.task.get(current.parentTaskId);
          if (!parent) return false;
          current = parent;
        }
        return true;
      });
      const memberIds = new Set(members.map((t) => t.id)),
        oldInstances = [...state.occurrence.values()].filter(
          (o) => memberIds.has(o.taskId) && !o.deletedAt,
        );
      const protectedCycles = new Set(
        oldInstances.filter((o) => o.status === 'done' || o.manuallyEdited).map((o) => o.cycleKey),
      );
      const protectedDates = oldInstances
        .filter((o) => protectedCycles.has(o.cycleKey))
        .map((o) => o.scheduledDate ?? o.due?.date)
        .filter((x): x is string => !!x);
      const rule = ruleInput
        ? {
            ...ruleInput,
            id: task.recurrence?.id === ruleInput.id ? randomUUID() : ruleInput.id,
            anchorDate:
              scope === 'future' && ruleInput.anchorDate < from ? from : ruleInput.anchorDate,
            excludedDates: [...new Set([...ruleInput.excludedDates, ...protectedDates])],
          }
        : null;
      const updated = put('task', {
        ...task,
        recurrence: rule,
        recurrenceHistory: [
          ...task.recurrenceHistory,
          ...(task.recurrence ? [{ ...task.recurrence, until: addDays(from, -1) }] : []),
        ],
      });
      for (const o of oldInstances)
        if (
          (!o.scheduledDate || o.scheduledDate >= from) &&
          !protectedCycles.has(o.cycleKey) &&
          ['todo', 'doing', 'blocked'].includes(o.status)
        )
          put('occurrence', {
            ...o,
            status: 'cancelled',
            deletedAt: now,
            scheduleRevision: randomUUID(),
          });
      if (rule)
        for (const member of members)
          materialize(get('task', member.id), rule.anchorDate, addDays(rule.anchorDate, 90));
      else {
        const historicalOnce = oldInstances.some(
          (o) => o.cycleKey === 'once' && o.status === 'done',
        );
        const cycleKey = historicalOnce
          ? 'once:' + stableToDooId(requestId, 'stop-repeat')
          : 'once';
        const depth = (t: ToDooTask) => {
          let n = 0,
            current = t;
          while (current.id !== taskId && current.parentTaskId) {
            n++;
            current = get('task', current.parentTaskId);
          }
          return n;
        };
        members.sort((a, b) => depth(a) - depth(b));
        for (const member of members) {
          const candidate = oldInstances
            .filter(
              (o) => o.taskId === member.id && ['todo', 'doing', 'blocked'].includes(o.status),
            )
            .sort((a, b) => (a.scheduledDate ?? '').localeCompare(b.scheduledDate ?? ''))[0];
          const saved = occurrence(
            get('task', member.id),
            cycleKey,
            candidate?.scheduledDate ?? null,
            null,
            candidate?.due ?? null,
          );
          if (saved.deletedAt)
            put('occurrence', {
              ...saved,
              deletedAt: null,
              status: 'todo',
              completedAt: null,
              seriesSegmentId: null,
              scheduleRevision: randomUUID(),
            });
        }
      }
      activity('change_recurrence', taskId, null, '保留已完成/已编辑实例；更新规则与未来子树');
      return updated;
    }
    function save(
      kind: ToDooEntityKind,
      value: Record<string, unknown>,
      expectedRevision?: string,
    ): ToDooEntity {
      const existing = typeof value.id === 'string' ? state[kind].get(value.id) : undefined;
      if (existing && !expectedRevision) toDooError('修改既有实体需要预期版本', 400);
      if (existing) check(kind, existing.id, expectedRevision!);
      if (kind === 'anniversary' && Object.hasOwn(value, 'appearance')) {
        const image = toDooEntitySchemas.anniversary.shape.appearance.parse(
            value.appearance,
          )?.image,
          previous = (existing as ToDooEntityMap['anniversary'] | undefined)?.appearance?.image;
        if (
          image &&
          (!previous ||
            (['hash', 'name', 'mime', 'size'] as const).some(
              (field) => image[field] !== previous[field],
            ))
        ) {
          const bytes = readKnowledgeDataFile(
            config.knowledgeRoot,
            'apps/to-doo/assets/' + image.hash,
          );
          if (!bytes) toDooError('纪念日图片尚未上传或尚未同步，请重新选择图片', 400);
          if (bytes.length !== image.size || toDooHash(bytes) !== image.hash)
            toDooError('纪念日图片内容损坏或哈希校验失败', 400);
          validateToDooAnniversaryImage(image.name, image.mime, bytes);
        }
      }
      if (kind === 'task' && existing) {
        const task = existing as ToDooTask;
        if (
          Object.hasOwn(value, 'listId') &&
          value.listId !== task.listId &&
          (!Object.hasOwn(value, 'sectionId') || value.sectionId === task.sectionId)
        )
          value = { ...value, sectionId: null };
      }
      if (kind === 'focusSession') {
        const old = existing as ToDooEntityMap['focusSession'] | undefined;
        const merged = { ...old, ...value };
        const topic =
          typeof merged.topicId === 'string' ? state.focusTopic.get(merged.topicId) : undefined;
        const occurrence =
          typeof merged.occurrenceId === 'string'
            ? state.occurrence.get(merged.occurrenceId)
            : undefined;
        const task = occurrence ? state.task.get(occurrence.taskId) : undefined;
        value = {
          ...value,
          topicName:
            (old?.topicId === merged.topicId ? old?.topicName : null) ??
            topic?.name ??
            merged.topicName ??
            null,
          taskTitle:
            (old?.occurrenceId === merged.occurrenceId ? old?.taskTitle : null) ??
            occurrence?.titleOverride ??
            task?.title ??
            merged.taskTitle ??
            null,
          ...(!old && !merged.listId && (topic?.listId || task?.listId)
            ? { listId: task?.listId ?? topic?.listId }
            : {}),
        };
      }
      if (kind === 'habit') {
        const old = existing as ToDooEntityMap['habit'] | undefined;
        const candidate = parseEntity('habit', {
          ...old,
          ...value,
          id: old?.id ?? value.id ?? randomUUID(),
          revision: old?.revision ?? randomUUID(),
          createdAt: old?.createdAt ?? now,
          updatedAt: now,
          deletedAt: Object.hasOwn(value, 'deletedAt') ? value.deletedAt : (old?.deletedAt ?? null),
        });
        const fields = [
          'frequency',
          'goalMode',
          'intervalDays',
          'target',
          'unit',
          'timeZone',
          'weekdays',
          'startDate',
          'endDate',
          'weekStartsOn',
          'skipPolicy',
        ] as const;
        const changed =
          !old || fields.some((field) => canonical(candidate[field]) !== canonical(old[field]));
        const snapshotRule = (
          habit: ToDooEntityMap['habit'],
          effectiveFrom: string,
          estimated: boolean,
        ) =>
          toDooHabitRuleSchema.parse({
            id: randomUUID(),
            effectiveFrom,
            ...Object.fromEntries(fields.map((field) => [field, habit[field]])),
            estimated,
          });
        if (changed) {
          if (old && !Object.hasOwn(value, 'effectiveFrom'))
            toDooError('修改习惯目标或周期需要明确生效日期 effectiveFrom', 400);
          const date = candidate.effectiveFrom ?? candidate.startDate;
          const versions = old
            ? old.ruleVersions.length
              ? [...old.ruleVersions]
              : [snapshotRule(old, old.startDate, true)]
            : [];
          const version = snapshotRule(candidate, date, false);
          return put(
            'habit',
            {
              ...candidate,
              effectiveFrom: date,
              ruleVersions: [...versions.filter((v) => v.effectiveFrom !== date), version].sort(
                (a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom),
              ),
            },
            expectedRevision,
          );
        }
        return put(
          'habit',
          { ...candidate, ruleVersions: old?.ruleVersions ?? [] },
          expectedRevision,
        );
      }

      if (kind === 'task' && !existing) return createTask(value);
      if (
        kind === 'task' &&
        existing &&
        Object.hasOwn(value, 'recurrence') &&
        canonical(value.recurrence) !== canonical((existing as ToDooTask).recurrence)
      ) {
        const { recurrence, recurrenceHistory, ...metadata } = value;
        put('task', metadata, expectedRevision);
        return changeRule(existing.id, recurrence as ToDooTask['recurrence'], 'all');
      }

      if (kind === 'exception') {
        const exception = put('exception', value, expectedRevision);
        const target = [...state.occurrence.values()].find(
          (o) => o.taskId === exception.taskId && o.cycleKey === exception.cycleKey,
        );
        if (target)
          put('occurrence', {
            ...target,
            status: exception.kind === 'skip' ? 'skipped' : target.status,
            due: exception.due ?? target.due,
            titleOverride: exception.title ?? target.titleOverride,
            manuallyEdited: true,
            scheduleRevision: randomUUID(),
          });
        else if (exception.kind === 'additional') {
          const task = get('task', exception.taskId),
            rule = effectiveRule(task);
          occurrence(task, exception.cycleKey, exception.date, rule, exception.due);
        }
        return exception;
      }
      if (kind === 'occurrence' && existing) {
        const o = existing as ToDooOccurrence;
        const statusChanged = !!value.status && value.status !== o.status;
        if (statusChanged)
          setStatus(
            o.id,
            value.status as ToDooOccurrence['status'],
            false,
            value.resultSummary as string | undefined,
            value.completedAt as string | undefined,
          );
        const scheduled = ['due', 'scheduledDate', 'reminders'].some(
          (k) =>
            Object.hasOwn(value, k) && canonical((value as any)[k]) !== canonical((o as any)[k]),
        );
        return put('occurrence', {
          ...value,
          ...(statusChanged ? { completedAt: get('occurrence', o.id).completedAt } : {}),
          manuallyEdited: true,
          ...(scheduled ? { scheduleRevision: randomUUID() } : {}),
        });
      }
      if (kind === 'timeBlock') {
        const block = put('timeBlock', value, expectedRevision);
        if (block.occurrenceId) {
          const o = get('occurrence', block.occurrenceId);
          put('occurrence', { ...o, scheduleRevision: randomUUID(), manuallyEdited: true });
        }
        return block;
      }
      if (
        kind === 'task' &&
        existing &&
        Object.hasOwn(value, 'reminders') &&
        canonical(value.reminders) !== canonical((existing as ToDooTask).reminders)
      ) {
        for (const o of state.occurrence.values())
          if (
            o.taskId === existing.id &&
            !o.deletedAt &&
            !['done', 'cancelled', 'skipped'].includes(o.status)
          )
            put('occurrence', { ...o, scheduleRevision: randomUUID() });
      }
      return put(kind, value, expectedRevision);
    }
    return {
      state,
      changes,
      now,
      get,
      check,
      put,
      activity,
      descendants,
      setTaskDeleted,
      deletionTimestamp,
      materialize,
      rollRecurringWindow,
      createTask,
      setStatus,
      completeParents,
      statusSelection,
      checkStatusSelection,
      applyStatusSelection,
      changeRule,
      save,
    };
  }
  if (!store.entities('settings', 1).length)
    mutate('initialize-settings-' + store.datasetId, { action: 'initialize' }, (c) => [
      c.put('settings', { id: 'settings' }).id,
    ]);
  if (store.newInstance) {
    const running = store
      .entities('focusSession')
      .filter((s) => s.status === 'running' && !s.deletedAt);
    if (running.length)
      mutate(
        'interrupt-restored-focus-' + randomUUID(),
        { action: 'interrupt_restored_focus' },
        (c) =>
          running.map(
            (session) => c.put('focusSession', interruptImportedToDooFocusSession(session)).id,
          ),
      );
  }
  function snapshot(query?: ToDooQuery, workspace = false) {
    store.refresh();
    return db.transaction(() => buildToDooSnapshot(store, query, workspace)).deferred();
  }
  function getVersion() {
    store.refresh();
    return db.transaction(() => {
      const head = db.prepare('SELECT id FROM todo_transactions ORDER BY sequence DESC LIMIT 1')
        .get() as { id: string } | undefined;
      return JSON.stringify([store.datasetId, head?.id ?? 'empty']);
    }).deferred();
  }
  let lastRoll: { version: string; at: number; nextCheck: number } | undefined;
  function advanceRecurringOccurrences(at: Date) {
    const version = getVersion(), time = at.getTime();
    if (lastRoll?.version === version && time >= lastRoll.at && time < lastRoll.nextCheck) return;
    const requestId = randomUUID();
    let { ids, nextCheck } = context(store.state(), requestId).rollRecurringWindow(at);
    if (ids.length)
      store.execute(requestId, { action: 'advance_recurring_window', at: at.toISOString() }, state => {
        const ctx = context(state, requestId);
        ({ ids, nextCheck } = ctx.rollRecurringWindow(at));
        return { ids, changes: [...ctx.changes.values()] };
      });
    lastRoll = { version: ids.length ? getVersion() : version, at: time, nextCheck };
  }
  function command(input: unknown, trustedContext: ToDooCommandContext = {}): ToDooCommandResult {
    const parsed = toDooCommandSchema.safeParse(input);
    if (!parsed.success)
      toDooError(
        '请求格式不正确：' +
          parsed.error.issues
            .slice(0, 3)
            .map((x) => x.path.join('.') + ' ' + x.message)
            .join('; '),
        400,
        'TO_DOO_INVALID',
      );
    const cmd = parsed.data;
    if (cmd.action === 'preview_plan') {
      store.refresh();
      const current = store.state(),
        data = {
          tasks: [...current.task.values()],
          occurrences: [...current.occurrence.values()],
          timeBlocks: [...current.timeBlock.values()],
        };
      const verified = (
        cmd.payload.includeDependents ? previewToDooDependentAdjustment : validateToDooPlan
      )(data, cmd.payload.changes, {
        allowedTaskIds: trustedContext.allowedTaskIds,
        workspaceTimeZone: current.settings.get('settings')?.timeZone,
      });
      const now = new Date().toISOString(),
        preview = parseEntity('plan', {
          id: stableToDooId(cmd.requestId, 'preview'),
          revision: stableToDooId(cmd.requestId, 'preview-revision'),
          createdAt: now,
          updatedAt: now,
          name: cmd.payload.name,
          changes: verified.changes,
          conflicts: verified.conflicts,
          reason: cmd.payload.reason,
          includeDependents: cmd.payload.includeDependents,
          expectedRevisions: verified.expectedRevisions,
        });
      return {
        transactionId: null,
        replayed: false,
        changed: [],
        ids: [preview.id],
        preview,
        snapshot: snapshot(trustedContext.workspace?.query, !!trustedContext.workspace),
      };
    }
    return mutate(cmd.requestId, input, (c) => {
      const { action, payload: p } = cmd;
      switch (action) {
        case 'read_reminders': {
          if (p.datasetId && p.datasetId !== store.datasetId)
            toDooError('数据集已变化，请重新核对提醒');
          const ids: string[] = [];
          for (const id of new Set(p.ids)) {
            const event = c.get('reminderEvent', id);
            if (
              !event.deletedAt &&
              event.userState === 'unread' &&
              (event.firstRaisedAt || Date.parse(event.scheduledAt) <= Date.parse(c.now))
            ) {
              ids.push(
                c.put('reminderEvent', { ...event, userState: 'read', snoozedUntil: null }).id,
              );
            }
          }
          return ids;
        }
        case 'save_entity': {
          if (p.captureMetrics && p.kind !== 'review') toDooError('只有复盘支持自动统计', 400);
          const saved = c.save(p.kind, p.entity, p.expectedRevision);
          if (p.kind === 'review' && p.captureMetrics) {
            const review = saved as ToDooEntityMap['review'];
            const summary = statistics(
              store,
              {
                from: review.from,
                to: review.to,
                ...(review.listId ? { listIds: [review.listId] } : {}),
              },
              trustedContext.statisticsAuthorization,
            );
            return [
              c.put('review', {
                ...review,
                capturedAt: summary.asOf ?? c.now,
                metrics: {
                  completed: summary.completed,
                  focusMinutes: summary.focusMinutes,
                  outcomes: summary.outcomes,
                },
              }).id,
            ];
          }
          return [saved.id];
        }
        case 'save_outcome': {
          c.check('occurrence', p.occurrenceId, p.expectedRevision);
          const occurrence = c.get('occurrence', p.occurrenceId),
            task = c.get('task', occurrence.taskId);
          let evidenceRefs = p.outcome.evidenceRefs;
          if (p.operationId) {
            const op = c.get('operation', p.operationId);
            if (op.occurrenceId !== occurrence.id || op.state === 'completed' || !op.noteId)
              toDooError('成果笔记操作尚未就绪或已经完成');
            if (!evidenceRefs.some((ref) => ref.noteId === op.noteId))
              evidenceRefs = [...evidenceRefs, { noteId: op.noteId, role: 'output' }];
          }
          const statusSelection =
            p.complete && p.cascade
              ? c.statusSelection({ occurrenceId: p.occurrenceId, cascade: true, status: 'done' })
              : null;
          if (statusSelection)
            c.checkStatusSelection(statusSelection, p.expectedOccurrenceIds, p.expectedRevisions);
          const outcome = c.put(
            'outcome',
            {
              ...p.outcome,
              occurrenceId: occurrence.id,
              listId: task.listId,
              evidenceRefs,
            },
            null,
          );
          if (p.complete) {
            if (statusSelection) c.applyStatusSelection(statusSelection, 'done', occurrence.id);
            else c.setStatus(occurrence.id, 'done', false);
          }
          if (p.operationId)
            c.put('operation', {
              ...c.get('operation', p.operationId),
              state: 'completed',
              content: '',
            });
          return [outcome.id];
        }
        case 'attach_asset': {
          c.check('task', p.taskId, p.expectedRevision);
          const task = c.get('task', p.taskId);
          if (task.deletedAt) toDooError('任务已删除', 400);
          const bytes = readKnowledgeDataFile(
            config.knowledgeRoot,
            'apps/to-doo/assets/' + p.attachment.hash,
          );
          if (
            !bytes ||
            toDooHash(bytes) !== p.attachment.hash ||
            bytes.length !== p.attachment.size
          )
            toDooError('附件内容缺失或校验失败', 400);
          return [
            c.put('task', {
              ...task,
              attachments: [
                ...task.attachments.filter((a) => a.hash !== p.attachment.hash),
                p.attachment,
              ],
            }).id,
          ];
        }
        case 'detach_asset': {
          c.check('task', p.taskId, p.expectedRevision);
          const task = c.get('task', p.taskId);
          return [
            c.put('task', {
              ...task,
              attachments: task.attachments.filter((a) => a.hash !== p.hash),
            }).id,
          ];
        }
        case 'create_task':
          return [c.createTask(p as Record<string, unknown>).id];
        case 'update_task':
          c.check('task', p.id, p.expectedRevision);
          return [c.save('task', { ...c.get('task', p.id), ...p.patch }, p.expectedRevision).id];
        case 'set_occurrence_status': {
          c.check('occurrence', p.id, p.expectedRevision);
          if (trustedContext.workspace?.requireLeaf && !p.cascade && p.status === 'done') {
            // A concurrent child must never be silently skipped by the fast path.
            const taskId = c.get('occurrence', p.id).taskId;
            for (const task of c.state.task.values())
              if (task.parentTaskId === taskId && !task.deletedAt)
                toDooError('子任务范围已变化，请刷新后重新确认');
          }
          if (p.cascade) {
            const selection = c.statusSelection({
              occurrenceId: p.id,
              cascade: true,
              status: p.status,
            });
            c.checkStatusSelection(selection, p.expectedOccurrenceIds, p.expectedRevisions);
            c.applyStatusSelection(selection, p.status, p.id, p.resultSummary, p.at);
          } else c.setStatus(p.id, p.status, false, p.resultSummary, p.at);
          return [p.id];
        }
        case 'materialize_occurrences': {
          const root = c.get('task', p.taskId),
            ids: string[] = [];
          for (const task of c.descendants([root.id]).filter((t) => !t.deletedAt))
            ids.push(...c.materialize(task, p.from, p.to));
          return ids;
        }
        case 'change_recurrence': {
          c.check('task', p.taskId, p.expectedRevision);
          return [c.changeRule(p.taskId, p.rule, p.scope, p.from).id];
        }
        case 'batch_tasks': {
          if (p.operation === 'complete' || p.operation === 'cancel') {
            const status = p.operation === 'complete' ? 'done' : 'cancelled',
              selection = c.statusSelection({
                taskIds: p.ids,
                includeDescendants: p.includeDescendants,
                scope: p.scope,
                from: p.from,
                to: p.to,
                status,
              });
            c.checkStatusSelection(selection, p.occurrenceIds, p.expectedRevisions);
            c.applyStatusSelection(selection, status);
            return selection.taskIds;
          }
          const selected = c.descendants(p.ids, p.includeDescendants);
          for (const t of selected) {
            const expected = p.expectedRevisions[t.id];
            if (!expected) toDooError('批量缺少成员预期版本', 400);
            c.check('task', t.id, expected);
          }
          const ids: string[] = [];
          if (p.operation === 'copy') {
            const remap = new Map(selected.map((t) => [t.id, randomUUID()]));
            for (const t of selected) {
              const clone = c.createTask({
                ...t,
                id: remap.get(t.id),
                title: t.title + ' 副本',
                parentTaskId:
                  t.parentTaskId && remap.has(t.parentTaskId) ? remap.get(t.parentTaskId) : null,
                listId: p.listId !== undefined ? p.listId : t.listId,
                deletedAt: null,
              });
              ids.push(clone.id);
            }
            return ids;
          }
          const selectedIds = new Set(selected.map((t) => t.id));
          const restoreMarkers = new Set(p.ids.map((id) => c.get('task', id).deletedAt));
          for (const t of selected) {
            ids.push(t.id);
            if (p.operation === 'delete' || p.operation === 'restore') {
              if (p.operation === 'delete' || restoreMarkers.has(t.deletedAt))
                c.setTaskDeleted(t, p.operation === 'restore');
            } else {
              const moving = p.operation === 'move';
              c.save(
                'task',
                {
                  ...t,
                  ...Object.fromEntries(
                    Object.entries(p.patch ?? {}).filter(([key]) => key !== 'recurrence'),
                  ),
                  ...(moving
                    ? {
                        listId: p.listId ?? null,
                        sectionId: null,
                        parentTaskId:
                          t.parentTaskId && selectedIds.has(t.parentTaskId)
                            ? t.parentTaskId
                            : (p.parentTaskId ?? null),
                      }
                    : {}),
                },
                t.revision,
              );
            }
          }
          if (p.operation === 'patch' && p.patch && Object.hasOwn(p.patch, 'recurrence')) {
            for (const t of selected) {
              if (t.parentTaskId && selectedIds.has(t.parentTaskId)) continue;
              c.changeRule(t.id, p.patch.recurrence as ToDooTask['recurrence'], 'all');
            }
          }
          return ids;
        }
        case 'delete_entity': {
          c.check(p.kind, p.id, p.expectedRevision);
          if (p.kind === 'task') {
            const tasks = c.descendants([p.id], p.cascade);
            if (!p.cascade && c.descendants([p.id]).length > 1) toDooError('请选择同时处理子任务');
            const marker = c.get('task', p.id).deletedAt;
            for (const t of tasks)
              if (!p.restore || t.deletedAt === marker) c.setTaskDeleted(t, p.restore);
            return tasks.map((t) => t.id);
          }
          if (p.kind === 'list') {
            if (
              !p.restore &&
              [...c.state.list.values()].some((list) => list.parentId === p.id && !list.deletedAt)
            )
              toDooError('清单包含子清单，请先移动或移除子清单', 400);
            const tasks = [...c.state.task.values()].filter((t) => t.listId === p.id);
            if (tasks.length && !p.cascade) toDooError('清单包含任务，请选择级联处理或先移动');
            const marker = c.get('list', p.id).deletedAt;
            for (const t of tasks)
              if (!p.restore || t.deletedAt === marker) c.setTaskDeleted(t, p.restore);
          }
          if (p.kind === 'timeBlock') {
            const block = c.get('timeBlock', p.id);
            if (block.occurrenceId) {
              const o = c.get('occurrence', block.occurrenceId);
              c.put('occurrence', { ...o, scheduleRevision: randomUUID(), manuallyEdited: true });
            }
          }
          const entity = c.get(p.kind, p.id);
          return [
            c.put(p.kind, {
              ...entity,
              deletedAt: p.restore ? null : (entity.deletedAt ?? c.deletionTimestamp()),
            }).id,
          ];
        }
        case 'start_focus': {
          const active = [...c.state.focusSession.values()].find(
            (session) =>
              !session.deletedAt &&
              (session.status === 'running' || (p.requireIdle && session.status === 'paused')),
          );
          if (active?.status === 'running') toDooError('已有运行中的专注，请先暂停或接管');
          if (active?.status === 'paused') toDooError('已有暂停的专注，请先继续或结束该会话');
          const occurrence = p.occurrenceId ? c.get('occurrence', p.occurrenceId) : undefined;
          const task = occurrence ? c.get('task', occurrence.taskId) : undefined;
          const topic = p.topicId ? c.get('focusTopic', p.topicId) : undefined;
          if (occurrence?.deletedAt || task?.deletedAt) toDooError('关联任务已移除', 400);
          if (topic?.deletedAt || topic?.archivedAt)
            toDooError('专注项目已归档或移除，请先恢复项目', 400);
          const listId = task ? task.listId : (topic?.listId ?? p.listId);
          if ((p.listId && p.listId !== listId) || (topic?.listId && topic.listId !== listId))
            toDooError('专注项目与任务的清单范围不一致', 400);
          return [
            c.put('focusSession', {
              mode: p.mode,
              occurrenceId: p.occurrenceId,
              listId,
              topicId: p.topicId,
              topicName: topic?.name ?? null,
              taskTitle: occurrence?.titleOverride ?? task?.title ?? null,
              targetMinutes:
                p.targetMinutes ??
                (p.mode === 'pomodoro' ? c.state.settings.get('settings')!.focusMinutes : null),
              status: 'running',
              segments: [{ start: p.at ?? c.now, end: null }],
            }).id,
          ];
        }
        case 'control_focus': {
          c.check('focusSession', p.id, p.expectedRevision);
          const old = c.get('focusSession', p.id),
            at = p.at ?? c.now;
          if (
            p.correctedMinutes !== undefined &&
            ['pause', 'resume', 'takeover'].includes(p.operation)
          )
            toDooError('运行中的计时不能同时修正时长，请先结束专注', 400);
          const segments = old.segments.map((x) => ({ ...x }));
          if (p.operation === 'correct') {
            if (old.status === 'running' || old.status === 'paused')
              toDooError('请先结束专注，再修正时长', 400);
            if (p.correctedMinutes === undefined) toDooError('请填写修正分钟数', 400);
            return [c.put('focusSession', { ...old, correctedMinutes: p.correctedMinutes }).id];
          }
          if (p.operation === 'takeover') {
            if (old.status !== 'running') toDooError('当前专注未在运行', 400);
            const open = [...segments].reverse().find((x) => x.end === null);
            if (open) {
              if (at < open.start) toDooError('接管时间早于开始', 400);
              open.end = at;
            }
            segments.push({ start: at, end: null });
            return [c.put('focusSession', { ...old, segments, status: 'running' }).id];
          }
          if (p.operation === 'resume') {
            if (old.status !== 'paused' && old.status !== 'interrupted')
              toDooError('该专注不能继续', 400);
            if (old.correctedMinutes !== null)
              toDooError('已修正的记录不能继续计时，请保留记录并开始新的专注', 400);
            if (
              [...c.state.focusSession.values()].some(
                (x) => x.id !== old.id && x.status === 'running' && !x.deletedAt,
              )
            )
              toDooError('另一个专注正在运行');
            segments.push({ start: at, end: null });
          } else {
            const open = [...segments].reverse().find((x) => x.end === null);
            if (open) {
              if (at < open.start) toDooError('结束时间早于开始', 400);
              open.end = at;
            } else if (p.operation === 'pause') toDooError('专注已经暂停', 400);
          }
          const finished = c.put('focusSession', {
            ...old,
            segments,
            status:
              p.operation === 'resume'
                ? 'running'
                : p.operation === 'pause'
                  ? 'paused'
                  : p.operation === 'finish'
                    ? 'finished'
                    : 'cancelled',
            correctedMinutes: p.correctedMinutes ?? old.correctedMinutes,
            note: p.note ?? old.note,
          });
          const ids = [finished.id];
          if (p.operation === 'finish' && p.note?.trim()) {
            const occurrence = old.occurrenceId
                ? c.state.occurrence.get(old.occurrenceId)
                : undefined,
              task = occurrence ? c.state.task.get(occurrence.taskId) : undefined;
            ids.push(
              c.put('record', {
                id: stableToDooId(old.id, 'focus-result'),
                taskId: task?.id ?? null,
                occurrenceId: old.occurrenceId,
                listId: old.listId ?? task?.listId ?? null,
                content: p.note,
                minutes: null,
                occurredAt: at,
                sourceSessionId: old.id,
              }).id,
            );
          }
          return ids;
        }
        case 'checkin_habit': {
          const habit = c.get('habit', p.habitId);
          if (habit.deletedAt) toDooError('习惯已删除', 400);
          // store.execute holds the workspace gate and SQLite IMMEDIATE transaction
          // through this proof and the entry commit; a rule writer cannot interleave.
          if (p.expectedHabitRevision && habit.revision !== p.expectedHabitRevision &&
              !isHabitCheckpointContinuation(db, habit, p.expectedHabitRevision))
            c.check('habit', habit.id, p.expectedHabitRevision);
          const period = getHabitPeriod(habit, p.localDate);
          if (p.localDate > localDate(new Date(c.now), period.rule.timeZone))
            toDooError('不能提前记录未来日期的习惯', 400);
          if (p.at && Date.parse(p.at) > Date.parse(c.now))
            toDooError('记录时间不能晚于当前时间', 400);
          if (!period.scheduledDates.includes(p.localDate))
            toDooError('当天无需记录，请选择习惯安排内的日期', 400);
          if (p.sourceSessionId && c.get('focusSession', p.sourceSessionId).deletedAt)
            toDooError('来源专注记录已删除', 400);
          const dayEntries = [...c.state.habitEntry.values()].filter(
            (entry) =>
              entry.habitId === habit.id && entry.localDate === p.localDate && !entry.deletedAt,
          );
          if (p.skipped) {
            if (dayEntries.some((entry) => !entry.skipped && entry.amount > 0))
              toDooError('当天已有记录，请先撤销后再跳过');
            const skipped = dayEntries.find((entry) => entry.skipped);
            if (skipped) return [skipped.id];
          } else if (dayEntries.some((entry) => entry.skipped)) {
            toDooError('当天已跳过，请先撤销跳过记录后再打卡');
          }
          if (!p.skipped && getHabitGoalMode(period.rule) === 'checkin') {
            if (p.amount !== 1) toDooError('普通打卡每次记录一次完成', 400);
            const recorded = dayEntries.find((entry) => !entry.skipped && entry.amount > 0);
            if (recorded) return [recorded.id];
          }
          if (
            p.sourceSessionId &&
            [...c.state.habitEntry.values()].some(
              (e) =>
                e.habitId === p.habitId && e.sourceSessionId === p.sourceSessionId && !e.deletedAt,
            )
          )
            toDooError('该专注已经计入习惯');
          const { at, expectedHabitRevision: _expectedHabitRevision, ...entry } = p;
          return [c.put('habitEntry', { ...entry, occurredAt: at ?? c.now }).id];
        }
        case 'apply_template': {
          const template = c.get('template', p.templateId),
            remap = new Map(template.tasks.map((t) => [t.key, randomUUID()]));
          if (remap.size !== template.tasks.length) toDooError('模板任务key重复', 400);
          const ids: string[] = [];
          for (const t of template.tasks) {
            if (t.parentKey && !remap.has(t.parentKey)) toDooError('模板父项不存在', 400);
            const { key, parentKey, ...fields } = t;
            ids.push(
              c.createTask({
                ...fields,
                id: remap.get(key),
                parentTaskId: parentKey ? remap.get(parentKey) : null,
                listId: p.listId,
                title: p.titlePrefix + fields.title,
              }).id,
            );
          }
          return ids;
        }
        case 'apply_plan': {
          const plan = p.plan,
            data = {
              tasks: [...c.state.task.values()],
              occurrences: [...c.state.occurrence.values()],
              timeBlocks: [...c.state.timeBlock.values()],
            };
          const allowed = trustedContext.allowedTaskIds
            ? new Set(trustedContext.allowedTaskIds)
            : null;
          for (const [key, revision] of Object.entries(plan.expectedRevisions)) {
            const [kind, id] = key.split(':') as ['task' | 'occurrence' | 'timeBlock', string];
            if (allowed) {
              const entity = c.state[kind].get(id);
              const taskId =
                kind === 'task'
                  ? id
                  : kind === 'occurrence'
                    ? (entity as ToDooOccurrence | undefined)?.taskId
                    : (entity as ToDooEntityMap['timeBlock'] | undefined)?.occurrenceId
                      ? c.state.occurrence.get(
                          (entity as ToDooEntityMap['timeBlock']).occurrenceId!,
                        )?.taskId
                      : null;
              if (!taskId || !allowed.has(taskId)) toDooError('计划需要额外授权范围');
            }
            c.check(kind, id, revision);
          }
          const verified = (
            plan.includeDependents ? previewToDooDependentAdjustment : validateToDooPlan
          )(data, plan.changes, {
            allowedTaskIds: trustedContext.allowedTaskIds,
            workspaceTimeZone: c.state.settings.get('settings')?.timeZone,
          });
          if (verified.conflicts.length)
            toDooError('计划存在冲突：' + verified.conflicts.join('；'));
          if (
            canonical(verified.expectedRevisions) !== canonical(plan.expectedRevisions) ||
            canonical(verified.changes) !== canonical(plan.changes)
          )
            toDooError('计划基线或联动范围已变化，请重新预览');
          const originals = new Set(plan.changes.map((change) => change.occurrenceId));
          if (verified.changes.some((change) => !originals.has(change.occurrenceId)))
            toDooError('联动范围已变化，请重新预览');
          const ids: string[] = [];
          for (const change of verified.changes) {
            c.check('occurrence', change.occurrenceId, change.expectedRevision);
            const occurrence = c.get('occurrence', change.occurrenceId);
            let previous: ToDooEntityMap['timeBlock'] | undefined;
            if (change.blockId) {
              if (!change.expectedBlockRevision) toDooError('移动原时间块需要版本');
              c.check('timeBlock', change.blockId, change.expectedBlockRevision);
              previous = c.get('timeBlock', change.blockId);
            }
            const block = c.put('timeBlock', {
              ...previous,
              ...(change.blockId ? { id: change.blockId } : {}),
              occurrenceId: occurrence.id,
              start: change.start,
              durationMinutes: change.durationMinutes,
              ...(change.allDay !== undefined ? { allDay: change.allDay } : {}),
              ...(change.dateEndExclusive !== undefined
                ? { dateEndExclusive: change.dateEndExclusive }
                : {}),
            });
            ids.push(block.id);
            c.put('occurrence', {
              ...occurrence,
              scheduleRevision: randomUUID(),
              manuallyEdited: true,
            });
          }
          c.put('plan', {
            ...plan,
            changes: verified.changes,
            conflicts: [],
            expectedRevisions: verified.expectedRevisions,
            appliedAt: c.now,
          });
          return ids;
        }
        case 'import_entities':
          return p.entities.map((e) => {
            const existing =
              typeof e.entity.id === 'string' ? c.state[e.kind].get(e.entity.id) : undefined;
            if (existing) {
              if (!e.expectedRevision) toDooError('导入修改需要预期版本', 400);
              c.check(e.kind, existing.id, e.expectedRevision);
            }
            const entity =
              e.kind === 'focusSession' ? interruptImportedToDooFocusSession(e.entity) : e.entity;
            return c.put(e.kind, entity, e.expectedRevision).id;
          });
      }
    }, { workspace: trustedContext.workspace });
  }
  function exportCheckpoint() {
    return store.checkpoint();
  }
  function importCheckpoint(
    checkpoint: ToDooCheckpoint,
    requestId: string,
    options?: { expectedRevisions?: Record<string, string> },
  ) {
    if (
      !checkpoint ||
      !Array.isArray(checkpoint.entities) ||
      !Array.isArray(checkpoint.receipts) ||
      !Array.isArray(checkpoint.transactions) ||
      !Array.isArray(checkpoint.assets) ||
      typeof checkpoint.digest !== 'string'
    )
      toDooError('导入包结构无效', 400);
    const { digest, ...payload } = checkpoint;
    if (
      checkpoint.format !== 1 ||
      checkpoint.appId !== 'to-doo' ||
      toDooHash(canonical(payload)) !== digest
    )
      toDooError('导入包校验失败', 400);
    for (const entry of checkpoint.entities) parseEntity(entry.kind, entry.entity);
    // Asset arrival can follow entity synchronization. Validate any available image bytes,
    // while retaining references whose blobs have not arrived yet, as for task attachments.
    const importedAssets = new Map(checkpoint.assets.map((asset) => [asset.hash, asset.data]));
    for (const entry of checkpoint.entities) {
      if (entry.kind !== 'anniversary') continue;
      const image = parseEntity('anniversary', entry.entity).appearance?.image;
      if (!image) continue;
      const encoded = importedAssets.get(image.hash);
      if (
        encoded !== undefined &&
        (typeof encoded !== 'string' || encoded.length > 15 * 1024 * 1024)
      )
        toDooError('附件数据无效', 400);
      const bytes =
        encoded === undefined
          ? readKnowledgeDataFile(config.knowledgeRoot, 'apps/to-doo/assets/' + image.hash)
          : Buffer.from(encoded, 'base64');
      if (!bytes) continue;
      if (bytes.length !== image.size || toDooHash(bytes) !== image.hash)
        toDooError('纪念日图片内容损坏或哈希校验失败', 400);
      validateToDooAnniversaryImage(image.name, image.mime, bytes);
    }
    for (const asset of checkpoint.assets) {
      if (
        !/^[a-f0-9]{64}$/.test(asset.hash) ||
        typeof asset.data !== 'string' ||
        asset.data.length > 15 * 1024 * 1024
      )
        toDooError('附件数据无效', 400);
      const bytes = Buffer.from(asset.data, 'base64');
      if (toDooHash(bytes) !== asset.hash) toDooError('附件校验失败', 400);
      const path = 'apps/to-doo/assets/' + asset.hash,
        existing = readKnowledgeDataFile(config.knowledgeRoot, path);
      if (existing && toDooHash(existing) !== asset.hash) toDooError('已有附件内容冲突');
      if (!existing) writeKnowledgeDataFile(config.knowledgeRoot, path, bytes, null);
    }
    return mutate(
      requestId,
      {
        action: 'import_checkpoint',
        digest,
        ...(options ? { expectedRevisions: options.expectedRevisions ?? {} } : {}),
      },
      (c) =>
        checkpoint.entities.map(({ kind, entity: original }) => {
          const normalized = parseEntity(kind, original);
          const entity =
            kind === 'focusSession' ? interruptImportedToDooFocusSession(normalized) : normalized;
          const existing = c.state[kind].get(entity.id),
            expected = options?.expectedRevisions?.[kind + ':' + entity.id];
          if (expected) {
            c.check(kind, entity.id, expected);
            return c.put(kind, { ...entity }, expected).id;
          }
          if (
            existing &&
            existing.id !== 'settings' &&
            canonical({ ...existing, revision: '', updatedAt: '' }) !==
              canonical({ ...entity, revision: '', updatedAt: '' })
          )
            toDooError('导入包与现有内容冲突，请先预览处理');
          return c.put(kind, { ...entity }).id;
        }),
      {
        receipts: checkpoint.receipts,
        transactions: checkpoint.transactions,
        adoptDatasetId:
          store.entities('task', 1).length === 0 && store.entities('list', 1).length === 0
            ? checkpoint.datasetId
            : undefined,
      },
    );
  }
  const service: ToDooService = {
    snapshot,
    getVersion,
    advanceRecurringOccurrences,
    reminderSource: (id) => resolveToDooReminderSource(snapshot({ all: true }), id),
    focusHistory(query, authorization) {
      store.refresh();
      return readToDooFocusHistory(store, query, authorization);
    },
    statistics(query, authorization) {
      store.refresh();
      return statistics(store, query, authorization);
    },
    command,
    getEntity(kind, id) {
      store.refresh();
      const row = store.db
        .prepare('SELECT data FROM todo_entities WHERE kind=? AND id=?')
        .get(kind, id) as { data: string } | undefined;
      return row ? JSON.parse(row.data) : undefined;
    },
    getReceipt(requestId) {
      store.refresh();
      return store.receipt(requestId);
    },
    exportCheckpoint,
    importCheckpoint,
    close: () => store.close(),
  };
  registerStudioUndo(service, (input) =>
    mutate(input.requestId, { internalAction: 'studio.undo-plan', ...input }, (c) => {
      if (store.datasetId !== input.datasetId) toDooError('任务数据集已切换，请重新核对');
      const original = store.receipt(input.batchId);
      if (!original) toDooError('找不到原排期回执');
      const written = new Map(
        original.changed.filter((e) => e.kind === 'timeBlock').map((e) => [e.id, e.revision]),
      );
      const ids: string[] = [];
      for (const row of input.rows) {
        if (written.get(row.blockId) !== row.writtenRevision) toDooError('无法核对原排期时间块版本');
        const block = c.state.timeBlock.get(row.blockId);
        if (
          studioUndoStatus(
            row,
            block,
            c.state.occurrence.get(row.occurrenceId),
            c.state.task.get(row.taskId),
          ) !== 'ready'
        )
          continue;
        // The studio only moves existing date-only, non-all-day blocks. The
        // ordinary save path updates scheduleRevision and preserves other edits.
        c.save(
          'timeBlock',
          {
            id: row.blockId,
            ...(row.previous
              ? {
                  start: row.previous.start,
                  durationMinutes: row.previous.durationMinutes,
                  allDay: false,
                  dateEndExclusive: row.previous.dateEndExclusive ?? null,
                }
              : { deletedAt: c.deletionTimestamp() }),
          },
          row.writtenRevision,
        );
        ids.push(row.blockId);
      }
      return ids;
    }),
  );
  registerHabitCheckpointWriter(service, input => {
    const normalized = habitCheckpointInput(input);
    return mutate(input.requestId, normalized, c => {
      const habit = c.get('habit', input.habitId);
      c.check('habit', habit.id, input.expectedRevision);
      const after = parseEntity('habit', { ...habit, reminderCheckpoint: input.checkpoint });
      const ids = normalized.events.map(event => c.put('reminderEvent', event, null).id);
      ids.push(c.put('habit', { ...habit, reminderCheckpoint: after.reminderCheckpoint }, habit.revision).id);
      return ids;
    });
  });
  return service;
}
