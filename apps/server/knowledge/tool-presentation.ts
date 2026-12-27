import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import { ownerColumns, formFields, formIssue, type LightSpec } from '../../../shared/light-apps.js';
import type { MiniField, MiniTable } from '../../../shared/studio.js';
import { defaultProfile } from '../../../shared/personal-tools.js';
import {
  restoreDisplay,
  viewIssue,
  toolViewList,
  namedToolView,
  type ToolDisplay,
  type ToolHistory,
  type ToolViewList,
} from '../../../shared/tool-presentation.js';
import type { changeDesign, designRevision } from './personal-tools.js';

const versioned = z.strictObject({
  scope: z.string().min(1).max(128),
  version: z.int().positive(),
  revision: z.int().nonnegative(),
});
const restore = versioned.extend({ id: z.uuid(), styleOnly: z.boolean() });
const viewMutation = z.discriminatedUnion('action', [
  versioned.extend({ action: z.literal('save'), view: namedToolView, overwrite: z.boolean() }),
  versioned.extend({ action: z.literal('default'), id: z.uuid().nullable() }),
  versioned.extend({ action: z.literal('delete'), id: z.uuid() }),
]);
function stale(): never {
  throw new HttpError(409, '工具或视图已更新，请刷新后再核对');
}
function display(spec: LightSpec, fields: MiniField[]): ToolDisplay {
  return {
    title: spec.title,
    fields: fields.map(({ id, name, kind, required }) => ({ id, name, kind, required })),
    profile: spec.tool ?? defaultProfile(fields),
  };
}
export function rememberDesign(
  db: AppDatabase,
  key: string,
  id: string,
  version: number,
  revision: number,
  spec: LightSpec,
  table: MiniTable,
  source: string,
) {
  const fields = formFields(table, { ...spec, fields: ownerColumns(spec) });
  const payload = JSON.stringify(display(spec, fields));
  const saved = db
    .prepare(
      'INSERT OR IGNORE INTO light_tool_history(id,scope,app,target,version,revision,at,source,display) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(randomUUID(), key, id, table.id, version, revision, Date.now(), source, payload);
  if (saved.changes)
    db.prepare(
      `DELETE FROM light_tool_history WHERE scope=? AND app=? AND id IN (
 SELECT id FROM light_tool_history WHERE scope=? AND app=? ORDER BY rowid DESC LIMIT -1 OFFSET 31)`,
    ).run(key, id, key, id);
}
export function readToolViews(
  db: AppDatabase,
  key: string,
  id: string,
  target: string,
): ToolViewList {
  const payload = db
    .prepare('SELECT payload FROM light_tool_views WHERE scope=? AND app=? AND target=?')
    .pluck()
    .get(key, id, target);
  return typeof payload === 'string'
    ? toolViewList.parse(JSON.parse(payload))
    : { version: 0, items: [] };
}

type Current = { version: number; spec: LightSpec; table: MiniTable; fields: MiniField[] };
type Params = { Params: { id: string } };
export function registerPresentation(
  app: FastifyInstance,
  db: AppDatabase,
  scope: (req: FastifyRequest) => string,
  open: (key: string, id: string) => Current,
  revisionOf: typeof designRevision,
  saveDesign: typeof changeDesign,
) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS light_tool_history(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, app TEXT NOT NULL REFERENCES light_forms(id) ON DELETE CASCADE,
  target TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL,
  source TEXT NOT NULL, display TEXT NOT NULL, UNIQUE(scope,app,version,revision));
 CREATE TABLE IF NOT EXISTS light_tool_views(
  scope TEXT NOT NULL, app TEXT NOT NULL REFERENCES light_forms(id) ON DELETE CASCADE,
  target TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(scope,app,target));
 `);
  app.get<Params>('/api/studio/tools/:id/designs', (req) => {
    const key = scope(req),
      id = req.params.id;
    const { spec, version, fields, table } = open(key, id);
    const revision = revisionOf(db, id);
    const current = display(spec, fields);
    const rows = db
      .prepare(
        `SELECT id,version,revision,at,source,display FROM light_tool_history
   WHERE scope=? AND app=? AND target=? AND NOT (version=? AND revision=?) ORDER BY rowid DESC LIMIT 30`,
      )
      .all(key, id, table.id, version, revision) as {
      id: string;
      version: number;
      revision: number;
      at: number;
      source: string;
      display: string;
    }[];
    return {
      scope: key,
      version,
      revision,
      current,
      items: rows.map((row) => {
        const item = { ...row, display: JSON.parse(row.display) as ToolDisplay };
        try {
          restoreDisplay(item.display, fields, current.profile);
          return item;
        } catch (error) {
          return { ...item, incompatible: (error as Error).message };
        }
      }),
    } satisfies ToolHistory;
  });
  app.post<Params>('/api/studio/tools/:id/designs/restore', { bodyLimit: 2048 }, (req) => {
    const key = scope(req),
      id = req.params.id;
    const body = restore.parse(req.body);
    if (body.scope !== key) stale();
    return db
      .transaction(() => {
        const { version, spec, table, fields } = open(key, id);
        if (version !== body.version || revisionOf(db, id) !== body.revision) stale();
        const found = db
          .prepare(
            'SELECT display FROM light_tool_history WHERE id=? AND app=? AND scope=? AND target=?',
          )
          .pluck()
          .get(body.id, id, key, table.id);
        if (typeof found !== 'string') throw new HttpError(404, '设计记录不存在或不属于当前工具');
        let tool;
        try {
          tool = restoreDisplay(
            JSON.parse(found),
            fields,
            spec.tool ?? defaultProfile(fields),
            body.styleOnly,
          );
        } catch (error) {
          throw new HttpError(409, (error as Error).message);
        }
        const next = { ...spec, tool };
        const issue = formIssue(table, next);
        if (issue) throw new HttpError(409, issue);
        if (JSON.stringify(tool) === JSON.stringify(spec.tool ?? defaultProfile(fields)))
          throw new HttpError(409, '所选展示配置与当前设计相同');
        rememberDesign(db, key, id, version, body.revision, spec, table, '恢复前');
        const revision = saveDesign(db, key, id, version, body.revision, next);
        rememberDesign(db, key, id, version, revision, next, table, '恢复设计');
        return { version, revision };
      })
      .immediate();
  });
  app.post<Params>('/api/studio/tools/:id/views', { bodyLimit: 64000 }, (req) => {
    const key = scope(req),
      id = req.params.id;
    const input = viewMutation.parse(req.body);
    if (input.scope !== key) stale();
    return db
      .transaction(() => {
        const { version, table, fields } = open(key, id);
        const views = readToolViews(db, key, id, table.id);
        if (version !== input.version || views.version !== input.revision) stale();
        if (input.action === 'save') {
          const { view } = input,
            index = views.items.findIndex((v) => v.id === view.id);
          if (input.overwrite !== index >= 0) stale();
          const issue = viewIssue(view.config, fields);
          if (issue) throw new HttpError(409, issue);
          const normalize = (s: string) => s.trim().normalize('NFKC').toLowerCase();
          if (
            views.items.some((v) => v.id !== view.id && normalize(v.name) === normalize(view.name))
          )
            throw new HttpError(409, '已有同名视图，请换一个名称');
          if (index >= 0) views.items[index] = view;
          else if (views.items.length >= 30) throw new HttpError(413, '每个工具最多保存 30 个视图');
          else views.items.push(view);
        } else {
          const item = views.items.find((v) => v.id === input.id);
          if (input.id && !item) stale();
          if (input.action === 'default') {
            if (item && viewIssue(item.config, fields))
              throw new HttpError(409, '视图字段已失效，无法设为默认');
            views.defaultId = item?.id;
          } else {
            views.items = views.items.filter((v) => v.id !== input.id);
            if (views.defaultId === input.id) delete views.defaultId;
          }
        }
        views.version++;
        const payload = JSON.stringify(views);
        if (Buffer.byteLength(payload) > 256000)
          throw new HttpError(413, '视图配置过大，请缩短搜索词或删减视图');
        db.prepare(
          'INSERT INTO light_tool_views(scope,app,target,payload) VALUES (?,?,?,?) ON CONFLICT(scope,app,target) DO UPDATE SET payload=excluded.payload',
        ).run(key, id, table.id, payload);
        return views;
      })
      .immediate();
  });
}
