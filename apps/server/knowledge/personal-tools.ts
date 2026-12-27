import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDatabase } from '../../../packages/core/db.js';
import { HttpError } from '../../../packages/core/errors.js';
import {
  applies,
  formIssue,
  formFields,
  formRecord,
  lightSchema,
  tableSignature,
  targetTable,
  type LightSpec,
} from '../../../shared/light-apps.js';
import {
  emptyStudio,
  studioSchema,
  type Studio,
  type MiniRow,
  type MiniTable,
} from '../../../shared/studio.js';
import {
  defaultProfile,
  preparePlan,
  toolPlanSchema,
  type ToolData,
  type RecordResult,
} from '../../../shared/personal-tools.js';
import { miniDataIssue, validateCell } from '../../../shared/mini-fields.js';
import type { publicationScope } from './publication-scope.js';

const identity = z.strictObject({
  scope: z.string().min(1).max(128),
  studioVersion: z.int().nonnegative(),
  id: z.uuid(),
});
const creation = identity.extend({ plan: toolPlanSchema });
const revisions = identity.extend({ version: z.int().positive() });
const mutation = z.discriminatedUnion('action', [
  revisions.extend({ action: z.literal('delete') }),
  revisions.extend({
    action: z.enum(['create', 'update']),
    values: z.record(z.uuid(), z.string().max(16384)),
  }),
]);
const conflict = () => new HttpError(409, '数据已在其他页面更新。请刷新后核对最新内容。');
const invalid = () => new HttpError(409, '应用授权或表结构已变化，请在设计页重新核对字段和授权。');
const missing = () => new HttpError(404, '工具不存在或不属于当前知识库');
const encode = (data: Studio) => {
  const payload = JSON.stringify(data);
  if (Buffer.byteLength(payload) > 1800000)
    throw new HttpError(413, '工作台容量不足，请精简数据后重试');
  return payload;
};
const project = (fields: MiniTable['fields'], row: MiniRow): MiniRow => ({
  id: row.id,
  cells: Object.fromEntries(fields.map((f) => [f.id, row.cells[f.id] ?? ''])),
});

export function registerPersonalTools(
  app: FastifyInstance,
  db: AppDatabase,
  scope: (req: FastifyRequest) => string,
  authority: ReturnType<typeof publicationScope>,
  digest: (text: string) => string,
  queue: (
    id: string,
    app: string,
    key: string,
    record: string,
    spec: LightSpec,
    version: number,
    cells: MiniRow['cells'],
    receipt: string,
  ) => number,
) {
  function snapshot(key: string) {
    const stored = db
      .prepare('SELECT version,payload FROM personal_studio WHERE scope=?')
      .get(key) as { version: number; payload: string } | undefined;
    return {
      version: stored?.version ?? 0,
      data: stored ? studioSchema.parse(JSON.parse(stored.payload)) : emptyStudio(),
    };
  }
  function update(key: string, version: number, data: Studio) {
    const payload = encode(data);
    const result =
      version === 0
        ? db.prepare('INSERT OR IGNORE INTO personal_studio VALUES (?,1,?)').run(key, payload)
        : db
            .prepare(
              'UPDATE personal_studio SET payload=?,version=version+1 WHERE scope=? AND version=?',
            )
            .run(payload, key, version);
    if (!result.changes) throw conflict();
  }
  function open(key: string, id: string) {
    const epoch = authority();
    const config = db
      .prepare(
        'SELECT f.data,f.version,f.signature,g.stamp FROM light_forms f LEFT JOIN light_app_grants g ON g.id=f.id WHERE f.id=? AND f.scope=? AND f.binding=?',
      )
      .get(id, key, epoch.binding) as
      | { data: string; version: number; signature: string; stamp?: string }
      | undefined;
    if (!config) throw missing();
    const { data, version: studioVersion } = snapshot(key);
    const spec = lightSchema.parse(JSON.parse(config.data));
    let table: MiniTable;
    try {
      table = targetTable(data, spec);
    } catch {
      throw invalid();
    }
    if (
      config.stamp !== epoch.stamp ||
      config.signature !== digest(tableSignature(table)) ||
      formIssue(table, spec)
    )
      throw invalid();
    const fields = formFields(table, spec);
    return { data, studioVersion, spec, version: config.version, table, fields };
  }

  // Install both objects or neither. No model-selected IDs, scripts, grants or initial records.
  app.post('/api/studio/tools', { bodyLimit: 128000 }, async (req) => {
    const key = scope(req);
    const body = creation.parse(req.body);
    if (body.scope !== key) throw conflict();
    let plan;
    try {
      plan = preparePlan(body.plan);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const { title, fields, ...tool } = plan;
    return db
      .transaction(() => {
        const epoch = authority();
        const { data, version } = snapshot(key);
        if (version !== body.studioVersion) throw conflict();
        if (
          data.databases.length >= 100 ||
          Number(db.prepare('SELECT count(*) FROM light_forms WHERE scope=?').pluck().get(key)) >=
            100
        )
          throw new HttpError(413, '最多支持 100 个数据库和 100 个轻应用');
        const table: MiniTable = {
          id: randomUUID(),
          name: title,
          fields: fields.map((f) => ({ ...f, id: randomUUID() })),
          rows: [],
          views: [],
        };
        const spec: LightSpec = {
          title,
          tool,
          table: table.id,
          fields: table.fields.map((f) => f.id),
          published: false,
          hook: false,
          sandboxAppend: false,
          html: '',
          rule: { field: '', contains: '', steps: [] },
        };
        data.databases.push({ id: randomUUID(), name: title, tables: [table] });
        const issue = formIssue(table, spec) || miniDataIssue(data.databases);
        if (issue) throw new HttpError(400, issue);
        update(key, version, data);
        if (
          !db
            .prepare('INSERT OR IGNORE INTO light_forms VALUES(?,?,?,1,?,?,?)')
            .run(
              body.id,
              key,
              epoch.binding,
              JSON.stringify(spec),
              digest(tableSignature(table)),
              digest(''),
            ).changes
        )
          throw conflict();
        db.prepare('INSERT INTO light_app_grants(id,stamp) VALUES(?,?)').run(body.id, epoch.stamp);
        return { id: body.id, studioVersion: version + 1 };
      })
      .immediate();
  });
  app.get<{ Params: { id: string } }>('/api/studio/tools/:id', async (req) => {
    const key = scope(req),
      id = req.params.id;
    const { data, studioVersion, spec, version, table, fields } = open(key, id);
    const database = data.databases.find((d) => d.tables.includes(table))!;
    return {
      id,
      title: spec.title,
      profile: spec.tool ?? defaultProfile(fields),
      fields,
      rows: table.rows.map((row) => project(fields, row)),
      table: table.id,
      database: database.id,
      version,
      scope: key,
      studioVersion,
      partial: table.fields.some((f) => f.kind !== '公式' && !spec.fields.includes(f.id)),
    } satisfies ToolData;
  });
  app.post<{ Params: { id: string } }>(
    '/api/studio/tools/:id/records',
    { bodyLimit: 256000 },
    async (req) => {
      const key = scope(req),
        appId = req.params.id;
      const input = mutation.parse(req.body);
      if (input.scope !== key) throw conflict();
      return db
        .transaction((): RecordResult => {
          const { data, studioVersion, spec, version, table, fields } = open(key, appId);
          if (input.version !== version || input.studioVersion !== studioVersion) throw conflict();
          const index = table.rows.findIndex((r) => r.id === input.id);
          if (input.action !== 'create' && index < 0) throw conflict();
          let row: MiniRow | undefined,
            queued = 0;
          if (input.action === 'delete') {
            if (table.fields.some((f) => f.kind !== '公式' && !spec.fields.includes(f.id)))
              throw new HttpError(
                409,
                '这张表还有未展示的字段，请到 Mini 数据库核对完整记录后删除。',
              );
            if (
              data.databases.some((d) =>
                d.tables.some((t) => {
                  const links = t.fields.filter((f) => f.kind === '关联');
                  return (
                    links.length &&
                    t.rows.some((r) => links.some((f) => r.cells[f.id] === 'row:' + input.id))
                  );
                }),
              )
            )
              throw new HttpError(409, '其他记录仍在引用这一行，请先解除关联');
            if (
              db
                .prepare('SELECT 1 FROM light_events WHERE scope=? AND row=? AND steps<>done')
                .get(key, input.id)
            )
              throw new HttpError(409, '该记录仍有未完成的流程，请先处理流程收件箱');
            table.rows.splice(index, 1);
          } else if (input.action === 'create') {
            if (table.rows.length >= 10000) throw new HttpError(413, '单表最多 10000 条记录');
            if (
              data.databases.some((d) =>
                d.tables.some((t) => t.rows.some((r) => r.id === input.id)),
              )
            )
              throw conflict();
            let cells;
            try {
              cells = formRecord(table, spec, input.values);
            } catch (e) {
              throw new HttpError(400, (e as Error).message);
            }
            row = { id: input.id, cells };
            table.rows.push(row);
            if (spec.rule.steps.length && applies(spec.rule, cells))
              queued = queue(
                digest(randomUUID()),
                appId,
                key,
                row.id,
                spec,
                version,
                cells,
                'owner',
              );
          } else {
            row = table.rows[index];
            if (Object.keys(input.values).some((id) => !spec.fields.includes(id)))
              throw new HttpError(400, '只能修改工具已选择的字段');
            for (const f of fields) {
              const value = input.values[f.id] ?? row.cells[f.id] ?? '';
              const issue = validateCell(f, value);
              if (issue) throw new HttpError(400, f.name + ' · ' + issue);
              row.cells[f.id] = value;
            }
            if (!fields.some((f) => row!.cells[f.id].trim()))
              throw new HttpError(400, '请填写至少一项内容');
          }
          update(key, studioVersion, data);
          return { studioVersion: studioVersion + 1, row: row && project(fields, row), queued };
        })
        .immediate();
    },
  );
}
