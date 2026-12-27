import type { ToolData } from '../../../../shared/personal-tools';
import type { MiniRow } from '../../../../shared/studio';

export type CellDispute = { id: string; name: string; base: string; mine: string; server: string };

/** A refreshed snapshot never grants permission to send a stale draft to a new schema. */
export function reconcileRecord(
  previous: ToolData,
  latest: ToolData,
  action: 'update' | 'create',
  id: string,
  original: MiniRow['cells'],
  changes: MiniRow['cells'],
) {
  if (
    previous.scope !== latest.scope ||
    previous.id !== latest.id ||
    previous.database !== latest.database ||
    previous.table !== latest.table ||
    previous.version !== latest.version ||
    previous.partial !== latest.partial ||
    JSON.stringify(previous.fields) !== JSON.stringify(latest.fields)
  )
    throw Error('知识库、表结构或授权已变化。未提交本页内容，请复制所需信息并重新核对。');
  const record = latest.rows.find((r) => r.id === id);
  if (action === 'update' && !record)
    throw Error('服务器上的记录已移除，本页输入已保留，不能覆盖或自动重建。');
  if (action === 'create' && record)
    throw Error('服务器已存在同一编号的记录。请先核对原提交结果，避免重复新增。');
  const disputes: CellDispute[] = [];
  const merged: MiniRow['cells'] = {};
  const baseline: MiniRow['cells'] = {};
  const pulled: string[] = [];
  for (const field of latest.fields) {
    const key = field.id;
    const base = original[key] ?? '';
    const mine = changes[key] ?? '';
    const server = record ? (record.cells[key] ?? '') : base;
    baseline[key] = server;
    merged[key] = mine;
    if (server === base || server === mine) continue;
    if (mine === base) {
      merged[key] = server;
      pulled.push(field.name);
    } else disputes.push({ id: key, name: field.name, base, mine, server });
  }
  return { merged, baseline, pulled, disputes };
}
