import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import {
  type MiniField,
  type MiniTable,
  type Studio,
  studioSchema,
} from '../../../shared/studio.js';
import {
  type BatchReceipt,
  type BatchUndoResult,
  canFill,
  fillRows,
} from '../../../shared/mini-batch.js';
import { miniDataIssue, validateCell } from '../../../shared/mini-fields.js';
import { studioLimit } from '../../../shared/studio-integrity.js';

type Context = {
  data: Studio;
  table: MiniTable;
  fields: MiniField[];
  studioVersion: number;
  version?: number;
};
type Scope = (req: FastifyRequest) => string;
type Recovery = {
  stamp: string;
  changed: { id: string; index: number; prior?: string; after: string }[];
};
const period = 30 * 86400000;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const outdated = () => new HttpError(409, '数据、字段或授权已变化。请刷新后重新核对。');
const scopeFields = z.strictObject({
  scope: z.string().min(1).max(128),
  version: z.int().positive().optional(),
});
const request = scopeFields.extend({
  studioVersion: z.int().nonnegative(),
  ids: z.array(z.uuid()).min(1).max(10000),
  field: z.uuid(),
  value: z.string().max(16384),
});
const undo = scopeFields.extend({ receipt: z.uuid() });

function stamp(target: Context) {
  return digest([
    target.version,
    target.table.id,
    target.table.fields,
    target.fields.map((f) => f.id),
  ]);
}

function applyUndo(ctx: Context, receipt: BatchReceipt, recovery: Recovery): BatchUndoResult {
  const field = ctx.fields.find((f) => f.id === receipt.field);
  if (
    !field ||
    !canFill(field) ||
    stamp(ctx) !== recovery.stamp ||
    ctx.table.id !== receipt.table ||
    ctx.studioVersion < receipt.version
  )
    throw outdated();
  const rows = new Map(ctx.table.rows.map((row) => [row.id, row]));
  const result: BatchUndoResult = { restored: 0, skipped: [] };
  for (const item of recovery.changed) {
    const row = rows.get(item.id);
    if (!row || digest(row) !== item.after) {
      result.skipped.push({
        id: item.id,
        index: item.index,
        reason: row ? '后续已编辑' : '已删除',
      });
      continue;
    }
    if (validateCell(field, item.prior ?? '')) throw outdated();
    if (item.prior === undefined) delete row.cells[field.id];
    else row.cells[field.id] = item.prior;
    result.restored++;
  }
  return result;
}

// The undo values never leave the server. All reads/writes are bound to the
// current account + library + entry point; restoring repeats the tool grant check.
export function registerBatch(
  app: FastifyInstance,
  db: AppDatabase,
  scope: Scope,
  channel: 'tables' | 'tools',
  open: (key: string, id: string) => Context,
  save: (key: string, version: number, data: Studio) => void,
) {
  const url = '/api/studio/' + channel + '/:id/batch';
  const keyOf = (id: string) => channel + ':' + z.uuid().parse(id);
  type Params = { Params: { id: string } };
  app.get<Params>(url, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const raw = db
      .prepare('SELECT summary FROM studio_batch_undo WHERE scope=? AND entry=? AND created>=?')
      .pluck()
      .get(scope(req), keyOf(req.params.id), Date.now() - period);
    return { receipt: typeof raw === 'string' ? JSON.parse(raw) : null };
  });
  app.post<Params>(url, { bodyLimit: 512_000 }, async (req) => {
    const key = scope(req),
      entry = keyOf(req.params.id);
    const input = request.parse(req.body);
    if (input.scope !== key) throw outdated();
    return db
      .transaction(() => {
        const ctx = open(key, req.params.id);
        if (input.version !== ctx.version || input.studioVersion !== ctx.studioVersion)
          throw outdated();
        const { table, fields, data, studioVersion } = ctx;
        let result;
        try {
          result = fillRows(table.rows, fields, input, channel === 'tools');
        } catch (e) {
          throw new HttpError(400, (e as Error).message);
        }
        const recovery: Recovery = { stamp: stamp(ctx), changed: [] };
        result.rows.forEach((row, index) => {
          const prior = table.rows[index];
          if (row !== prior)
            recovery.changed.push({
              id: row.id,
              index: index + 1,
              prior: prior.cells[input.field],
              after: digest(row),
            });
        });
        table.rows = result.rows;
        save(key, studioVersion, data);
        const receipt: BatchReceipt = {
          id: randomUUID(),
          table: table.id,
          field: input.field,
          at: Date.now(),
          count: result.count,
          version: studioVersion + 1,
        };
        db.prepare('DELETE FROM studio_batch_undo WHERE created < ?').run(receipt.at - period);
        db.prepare(
          'INSERT OR REPLACE INTO studio_batch_undo(scope,entry,created,summary,recovery) VALUES (?,?,?,?,?)',
        ).run(key, entry, receipt.at, JSON.stringify(receipt), JSON.stringify(recovery));
        return { studioVersion: receipt.version, count: result.count };
      })
      .immediate();
  });
  app.post<Params>(url + '/undo', { bodyLimit: 2048 }, async (req) => {
    const key = scope(req),
      entry = keyOf(req.params.id);
    const input = undo.parse(req.body);
    if (input.scope !== key) throw outdated();
    return db
      .transaction(() => {
        const prior = db
          .prepare(
            'SELECT summary,recovery FROM studio_batch_undo WHERE scope=? AND entry=? AND created>=?',
          )
          .get(key, entry, Date.now() - period) as
          | { summary: string; recovery: string | null }
          | undefined;
        if (!prior) throw new HttpError(409, '未找到可撤销的填写记录。');
        const receipt: BatchReceipt = JSON.parse(prior.summary);
        if (receipt.id !== input.receipt)
          throw new HttpError(409, '有更新的批量填写，请刷新后核对。');
        const ctx = open(key, req.params.id);
        if (ctx.version !== input.version || ctx.table.id !== receipt.table) throw outdated();
        if (receipt.result) return receipt;
        if (!prior.recovery) throw outdated();
        const result = applyUndo(ctx, receipt, JSON.parse(prior.recovery));
        if (result.restored) save(key, ctx.studioVersion, ctx.data);
        receipt.result = result;
        db.prepare(
          'UPDATE studio_batch_undo SET summary=?, recovery=NULL WHERE scope=? AND entry=?',
        ).run(JSON.stringify(receipt), key, entry);
        return receipt;
      })
      .immediate();
  });
}

export function registerMiniBatch(app: FastifyInstance, db: AppDatabase, scope: Scope) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_batch_undo(
    scope TEXT NOT NULL,entry TEXT NOT NULL,created INTEGER NOT NULL,
    summary TEXT NOT NULL,recovery TEXT,PRIMARY KEY(scope,entry))`);
  registerBatch(
    app,
    db,
    scope,
    'tables',
    (key, id) => {
      const stored = db
        .prepare('SELECT version,payload FROM personal_studio WHERE scope=?')
        .get(key) as { version: number; payload: string } | undefined;
      if (!stored) throw outdated();
      const data = studioSchema.parse(JSON.parse(stored.payload));
      const table = data.databases.flatMap((d) => d.tables).find((t) => t.id === id);
      if (!table) throw new HttpError(404, '找不到数据表');
      return { data, table, fields: table.fields, studioVersion: stored.version };
    },
    (key, version, data) => {
      const issue = miniDataIssue(data.databases);
      if (issue) throw new HttpError(400, issue);
      const payload = JSON.stringify(data);
      if (Buffer.byteLength(payload) > studioLimit)
        throw new HttpError(413, '工作台容量不足，请先精简记录。');
      if (
        !db
          .prepare(
            'UPDATE personal_studio SET payload=?,version=version+1 WHERE scope=? AND version=?',
          )
          .run(payload, key, version).changes
      )
        throw outdated();
    },
  );
}
