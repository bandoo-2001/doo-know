import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import { canonical, toDooHash } from '../../../packages/core/to-doo/store.js';
import {
  studioUndoStatus,
  undoStudioPlan,
  type StudioUndo,
} from '../../../packages/core/to-doo/studio-undo.js';
import type { ToDooEntityMap, ToDooPlan, ToDooService } from '../../../shared/to-doo-contracts.js';
import type {
  StudioPlanBatch,
  StudioPlanEntry,
  StudioPlanPage,
} from '../../../shared/to-doo-studio-plans.js';

type Saved = Omit<StudioPlanEntry, 'blockId' | 'state'>;
type Batch = {
  seq: number;
  scope: string;
  dataset: string;
  batch: string;
  undo: string;
  fingerprint: string;
  entries: string;
  applied: string;
};

function conflict(): never {
  throw new HttpError(409, '排期回执与当前工作区不一致，请刷新后核对。');
}

export function studioPlanHistory(db: AppDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_plan_batches (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, dataset TEXT NOT NULL,
      batch TEXT NOT NULL, undo TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL,
      entries TEXT NOT NULL, applied TEXT NOT NULL, UNIQUE(scope,dataset,batch)
    );
    CREATE INDEX IF NOT EXISTS studio_plan_scope ON studio_plan_batches(scope,dataset,seq);
  `);
  const byId = db.prepare(
    'SELECT * FROM studio_plan_batches WHERE scope=? AND dataset=? AND batch=?',
  );
  // To Doo initializes its entity tables on first use. Prepare once the
  // workspace has been opened, then reuse across all entries of a history page.
  const readEntity = () =>
    db.prepare('SELECT data FROM todo_entities WHERE kind=? AND id=?').pluck();
  let lookup: ReturnType<typeof readEntity> | undefined;
  function entity<K extends 'timeBlock' | 'occurrence' | 'task'>(kind: K, id: string) {
    const data = (lookup ??= readEntity()).get(kind, id) as string | undefined;
    return data ? (JSON.parse(data) as ToDooEntityMap[K]) : undefined;
  }
  function apply(
    service: ToDooService,
    scope: string,
    dataset: string,
    requestId: string,
    plan: ToDooPlan,
    replay: boolean,
  ) {
    const command = { requestId, action: 'apply_plan', payload: { plan } };
    const fingerprint = toDooHash(canonical(command));
    const prior = byId.get(scope, dataset, requestId) as Batch | undefined;
    if ((replay && !prior) || (prior && prior.fingerprint !== fingerprint)) conflict();
    if (!prior) {
      const entries = plan.changes.map<Saved>((change) => {
        const o = entity('occurrence', change.occurrenceId);
        const block = change.blockId ? entity('timeBlock', change.blockId) : undefined;
        if (
          !o ||
          o.deletedAt ||
          o.revision !== change.expectedRevision ||
          (change.blockId &&
            (!block ||
              block.revision !== change.expectedBlockRevision ||
              block.deletedAt ||
              block.occurrenceId !== o.id ||
              block.allDay ||
              block.start.time !== null))
        )
          conflict();
        const task = entity('task', o.taskId);
        if (!task || task.deletedAt) conflict();
        return {
          occurrenceId: o.id,
          taskId: o.taskId,
          title: o.titleOverride || task.title,
          start: change.start,
          durationMinutes: change.durationMinutes,
          previous: block
            ? {
                start: block.start,
                durationMinutes: block.durationMinutes,
                dateEndExclusive: block.dateEndExclusive,
              }
            : null,
        };
      });
      // The portable To Doo transaction is the commit point. Persist before-images
      // first, and expose only entries with a matching committed receipt. A crash
      // during SQLite replay therefore cannot lose a successful batch's undo data.
      db.prepare(
        `INSERT INTO studio_plan_batches
        (scope,dataset,batch,undo,fingerprint,entries,applied) VALUES (?,?,?,?,?,?,?)`,
      ).run(
        scope,
        dataset,
        requestId,
        randomUUID(),
        fingerprint,
        JSON.stringify(entries),
        new Date().toISOString(),
      );
    }
    const result = service.command(command);
    return { ok: true, replayed: result.replayed, batchId: requestId };
  }

  function review(service: ToDooService, batch: Batch) {
    const receipt = service.getReceipt(batch.batch);
    if (!receipt || receipt.fingerprint !== batch.fingerprint) conflict();
    const saved = JSON.parse(batch.entries) as Saved[];
    if (saved.length !== receipt.ids.length) conflict();
    const revisions = new Map(
      receipt.changed
        .filter((change) => change.kind === 'timeBlock')
        .map((c) => [c.id, c.revision]),
    );
    const input: StudioUndo = {
      scope: batch.scope,
      datasetId: batch.dataset,
      requestId: batch.undo,
      batchId: batch.batch,
      rows: saved.map((row, index) => {
        const blockId = receipt.ids[index],
          writtenRevision = revisions.get(blockId);
        if (!writtenRevision) conflict();
        return {
          blockId,
          writtenRevision,
          taskId: row.taskId,
          occurrenceId: row.occurrenceId,
          previous: row.previous,
        };
      }),
    };
    const undone = service.getReceipt(batch.undo);
    if (
      undone &&
      undone.fingerprint !== toDooHash(canonical({ internalAction: 'studio.undo-plan', ...input }))
    )
      conflict();
    const undoIds = new Set(undone?.ids);
    const entries = saved.map<StudioPlanEntry>((row, i) => {
      const change = input.rows[i];
      const state = undoIds.has(change.blockId)
        ? 'undone'
        : studioUndoStatus(
            change,
            entity('timeBlock', change.blockId),
            entity('occurrence', row.occurrenceId),
            entity('task', row.taskId),
          );
      return {
        ...row,
        blockId: change.blockId,
        state: undone && state === 'ready' ? 'skipped' : state,
      };
    });
    const detail: StudioPlanBatch = {
      id: batch.batch,
      appliedAt: batch.applied,
      undoRequestId: batch.undo,
      undone: !!undone,
      entries,
    };
    return { input, detail };
  }
  function list(
    service: ToDooService,
    scope: string,
    dataset: string,
    before?: number,
  ): StudioPlanPage {
    const limit = 5;
    const found = db
      .prepare(
        `SELECT b.* FROM studio_plan_batches b
      JOIN todo_transactions t ON t.request_id=b.batch AND t.fingerprint=b.fingerprint
      WHERE b.scope=? AND b.dataset=? AND b.seq<? ORDER BY b.seq DESC LIMIT ?`,
      )
      .all(scope, dataset, before ?? Number.MAX_SAFE_INTEGER, limit + 1) as Batch[];
    return {
      batches: found.slice(0, limit).map((batch) => review(service, batch).detail),
      ...(found.length > limit ? { before: found[limit - 1].seq } : {}),
    };
  }
  function undo(
    service: ToDooService,
    scope: string,
    dataset: string,
    id: string,
    requestId: string,
  ) {
    const batch = byId.get(scope, dataset, id) as Batch | undefined;
    if (!batch) throw new HttpError(404, '当前工作区没有此排期批次。');
    if (batch.undo !== requestId) conflict();
    const { input } = review(service, batch);
    const result = undoStudioPlan(service, input);
    return { ok: true, replayed: result.replayed, batch: review(service, batch).detail };
  }
  return { apply, list, undo };
}
