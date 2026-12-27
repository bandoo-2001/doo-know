import type { AppDatabase } from '../../../packages/core/db.js';
import { lightSchema, ownerColumns } from '../../../shared/light-apps.js';
import type { StudioDependencies } from '../../../shared/studio-integrity.js';

export function studioDependencies(db: AppDatabase, scope: string): StudioDependencies {
  const forms = db.prepare('SELECT id,data FROM light_forms WHERE scope=?').all(scope) as {
    id: string;
    data: string;
  }[];
  const tools = forms.map(({ id, data }) => {
    const spec = lightSchema.parse(JSON.parse(data));
    const { title, table, published, hook } = spec,
      fields = ownerColumns(spec);
    return { id, title, table, fields, published, hook };
  });
  const pendingRows = db
    .prepare(
      `SELECT e.row FROM light_events e WHERE e.scope=? AND e.steps<>e.done
 AND NOT EXISTS (SELECT 1 FROM light_event_cancellations x WHERE x.scope=e.scope AND x.id=e.id)`,
    )
    .pluck()
    .all(scope) as string[];
  return { scope, tools, pendingRows };
}

import { createHash } from 'node:crypto';
import { emptyStudio, studioSchema } from '../../../shared/studio.js';
import type { StudioCatalog, StudioTarget } from '../../../shared/studio-targets.js';
// Supply destinations, never table cells, view filters, scripts or workflow credentials.
export function studioCatalog(db: AppDatabase, scope: string): StudioCatalog {
  const raw = db.prepare('SELECT payload FROM personal_studio WHERE scope=?').pluck().get(scope);
  const data = typeof raw === 'string' ? studioSchema.parse(JSON.parse(raw)) : emptyStudio();
  const items: StudioTarget[] = [];
  for (const project of data.projects) {
    if (!project.archivedAt)
      items.push({
        id: 'project:' + project.id,
        title: project.name,
        kind: '项目',
        detail: '项目空间',
        destination: { app: 'projects', project: project.id },
      });
  }
  for (const database of data.databases) {
    items.push({
      id: 'db:' + database.id,
      title: database.name,
      kind: '数据库',
      detail: 'Mini 数据库',
      destination: { app: 'database', database: database.id },
    });
    for (const table of database.tables) {
      const destination = { app: 'database' as const, database: database.id, table: table.id };
      items.push({
        id: 'table:' + table.id,
        title: table.name,
        kind: '数据表',
        detail: database.name,
        destination,
      });
      for (const view of table.views) {
        const savedView = createHash('sha256')
          .update(JSON.stringify([table.id, view.name]))
          .digest('hex');
        items.push({
          id: 'view:' + savedView,
          title: view.name,
          kind: '保存视图',
          detail: database.name + ' / ' + table.name,
          destination: { ...destination, savedView },
        });
      }
    }
  }
  const tools = studioDependencies(db, scope).tools;
  const viewTitles = db.prepare(`
    SELECT t.app,t.target,json_extract(v.value,'$.id') id,json_extract(v.value,'$.name') name
    FROM light_tool_views t, json_each(t.payload,'$.items') v
    WHERE t.scope=?
  `).all(scope) as { app: string; target: string; id: string; name: string }[];
  for (const tool of tools) {
    if (!data.databases.some((d) => d.tables.some((t) => t.id === tool.table))) continue;
    items.push({
      id: 'tool:' + tool.id,
      title: tool.title,
      kind: '个人工具',
      detail: '轻应用',
      destination: { app: 'light-apps', run: tool.id },
    });
    for (const view of viewTitles) {
      if (view.app !== tool.id || view.target !== tool.table) continue;
      items.push({
        id: 'tool-view:' + tool.id + ':' + view.id,
        title: view.name,
        kind: '工具视图',
        detail: tool.title,
        destination: { app: 'light-apps', run: tool.id, toolView: view.id },
      });
    }
  }
  return { scope, items };
}
