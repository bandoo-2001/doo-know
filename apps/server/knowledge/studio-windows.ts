import type { AppDatabase } from '../../../packages/core/db.js';
import {
  emptyStudio,
  studioSchema,
  type DeferredTables,
  type StudioSnapshot,
} from '../../../shared/studio.js';
import { miniPageSize } from '../../../shared/mini-query.js';
import { HttpError } from '../../../packages/core/errors.js';

type Header = { version: number; core: string };
type Metadata = {
  databaseId: string;
  name: string;
  tableJson: string | null;
  count: number;
  bytes: number;
};

// Keep SQLite's single canonical snapshot. Materialize table definitions and byte
// counts here, without passing unrelated record arrays through JS or the browser.
export function studioWindow(db: AppDatabase, scope: string, requested: string): StudioSnapshot {
  return db.transaction(() => {
    const header = db
      .prepare(
        `
      SELECT version,json_remove(payload,'$.databases') core
      FROM personal_studio WHERE scope=?
    `,
      )
      .get(scope) as Header | undefined;
    if (!header) return { scope, version: 0, data: emptyStudio() };
    const items = db
      .prepare(
        `
      SELECT json_extract(d.value,'$.id') databaseId, json_extract(d.value,'$.name') name,
        CASE WHEN json_extract(t.value,'$.id') = ?
              AND json_array_length(t.value,'$.rows') <= ?
              AND NOT EXISTS (SELECT 1 FROM json_each(t.value,'$.fields') f
                WHERE json_extract(f.value,'$.kind') = '关联')
          THEN t.value ELSE json_set(t.value,'$.rows', json('[]')) END tableJson,
        json_array_length(t.value,'$.rows') count,
        length(cast(json_extract(t.value,'$.rows') AS blob)) - 2 bytes
      FROM personal_studio s JOIN json_each(s.payload,'$.databases') d
      LEFT JOIN json_each(d.value,'$.tables') t ON true
      WHERE s.scope=? ORDER BY d.key,t.key
    `,
      )
      .all(requested, miniPageSize, scope) as Metadata[];
    const map = new Map<string, StudioSnapshot['data']['databases'][number]>();
    const deferred: DeferredTables = {};
    for (const item of items) {
      let database = map.get(item.databaseId);
      if (!database) {
        database = { id: item.databaseId, name: item.name, tables: [] };
        map.set(item.databaseId, database);
      }
      if (!item.tableJson) continue;
      const table = JSON.parse(item.tableJson);
      database.tables.push(table);
      if (item.count && !table.rows.length)
        deferred[table.id] = { count: item.count, bytes: item.bytes };
    }
    return {
      scope,
      version: header.version,
      data: studioSchema.parse({ ...JSON.parse(header.core), databases: [...map.values()] }),
      ...(Object.keys(deferred).length ? { deferred } : {}),
    };
  })();
}

/** Pin the table query to one transactional version. Never mix two revisions in a page. */
export function studioTable(db: AppDatabase, scope: string, table: string, version: number) {
  const row = db
    .prepare(
      `
    SELECT s.version, (
      SELECT t.value FROM json_each(s.payload, '$.databases') d
      JOIN json_each(d.value, '$.tables') t
      WHERE json_extract(t.value,'$.id') = ? LIMIT 1
    ) tableJson FROM personal_studio s WHERE s.scope=?
  `,
    )
    .get(table, scope) as { version: number; tableJson: string | null } | undefined;
  if (!row || row.version !== version) throw new HttpError(409, '表格已更新，请刷新后重新查询');
  if (!row.tableJson) throw new HttpError(404, '找不到数据表');
  return studioSchema.shape.databases.element.shape.tables.element.parse(JSON.parse(row.tableJson));
}
