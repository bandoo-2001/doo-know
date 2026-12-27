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
  for (const tool of studioDependencies(db, scope).tools) {
    if (data.databases.some((d) => d.tables.some((t) => t.id === tool.table)))
      items.push({
        id: 'tool:' + tool.id,
        title: tool.title,
        kind: '个人工具',
        detail: '轻应用',
        destination: { app: 'light-apps', run: tool.id },
      });
  }
  return { scope, items };
}
