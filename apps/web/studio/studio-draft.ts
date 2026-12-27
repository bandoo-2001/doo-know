import { studioSchema, type Studio } from '../../../shared/studio';
import { applyChanges, studioDelta } from '../../../shared/studio-changes';
import type { DeferredTables } from '../../../shared/studio';

type Item = { id: string };
type Target =
  | { kind: 'databases' | 'projects' | 'reading' | 'edges' }
  | { kind: 'tables'; database: string }
  | { kind: 'rows'; database: string; table: string };
type Edit = {
  id: string;
  before?: Item;
  after?: Item;
  // Only the parent metadata changed. Both sides inherit unchanged children.
  metadata?: boolean;
};
type Change = {
  target: Target;
  edits: Edit[];
  order?: { before: string[]; after: string[] };
};
export type PendingStudio = {
  format: 2;
  scope: string;
  version: number;
  changes: Change[];
  layout?: { before: Studio['layout']; after: Studio['layout'] };
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const invalid = (): never => {
  throw Error('草稿中的目标已变化，无法直接套用。');
};

export function makePending(
  scope: string,
  version: number,
  base: Studio,
  data: Studio,
): PendingStudio {
  const changes: Change[] = [];
  function collect<T extends Item>(
    target: Target,
    prev: T[],
    next: T[],
    split?: (a: T, b: T) => [Item, Item],
  ) {
    const left = new Map(prev.map((item) => [item.id, item]));
    const right = new Map(next.map((item) => [item.id, item]));
    const edits: Edit[] = [];
    for (const [id, current] of right) {
      const old = left.get(id);
      if (!old) {
        edits.push({ id, after: current });
        continue;
      }
      const [before, after] = split ? split(old, current) : [old, current];
      if (!same(before, after))
        edits.push({ id, before, after, ...(split ? { metadata: true } : {}) });
    }
    for (const [id, old] of left) if (!right.has(id)) edits.push({ id, before: old });
    const before = [...left.keys()],
      after = [...right.keys()];
    // Appending a single record must not save all the other record IDs.
    const simple = before.length <= after.length && before.every((id, i) => id === after[i]);
    if (edits.length || !simple)
      changes.push({ target, edits, ...(simple ? {} : { order: { before, after } }) });
  }
  collect({ kind: 'databases' }, base.databases, data.databases, (old, db) => {
    collect({ kind: 'tables', database: db.id }, old.tables, db.tables, (prior, table) => {
      collect({ kind: 'rows', database: db.id, table: table.id }, prior.rows, table.rows);
      const { rows: _a, ...a } = prior,
        { rows: _b, ...b } = table;
      return [a, b];
    });
    return [
      { id: old.id, name: old.name },
      { id: db.id, name: db.name },
    ];
  });
  for (const kind of ['projects', 'reading', 'edges'] as const)
    collect<Item>({ kind }, base[kind], data[kind]);
  return {
    format: 2,
    scope,
    version,
    changes,
    ...(!same(base.layout, data.layout)
      ? { layout: { before: base.layout, after: data.layout } }
      : {}),
  };
}

function entries(studio: Studio, target: Target): Item[] {
  switch (target.kind) {
    case 'projects':
    case 'edges':
    case 'reading':
    case 'databases':
      return studio[target.kind];
    case 'tables':
    case 'rows': {
      const tables = studio.databases.find((item) => item.id === target.database)?.tables;
      if (!tables) return invalid();
      if (target.kind === 'tables') return tables;
      return tables.find((item) => item.id === target.table)?.rows ?? invalid();
    }
    default:
      return invalid();
  }
}

// Overlay only the touched records on a freshly read server snapshot. Untouched
// rows, including remotely inserted ones, are identical on both sides of rebase.
function restore(server: Studio, saved: PendingStudio, side: 'before' | 'after'): Studio {
  const data = structuredClone(server);
  if (saved.layout) data.layout = saved.layout[side];
  for (const { target, edits, order } of saved.changes) {
    const dest = entries(data, target);
    const map = new Map(dest.map((item) => [item.id, item]));
    for (const edit of edits) {
      const item = edit[side];
      if (!item) {
        map.delete(edit.id);
        continue;
      }
      if (item.id !== edit.id) return invalid();
      if (edit.metadata) {
        const original = map.get(item.id);
        if (!original) return invalid();
        map.set(item.id, { ...original, ...item });
      } else map.set(item.id, item);
    }
    const result: Item[] = [];
    for (const id of order?.[side] || []) {
      const item = map.get(id);
      if (item) {
        result.push(item);
        map.delete(id);
      }
    }
    dest.splice(0, dest.length, ...result, ...map.values());
  }
  return studioSchema.parse(data);
}
export function restorePending(scope: string, server: Studio, raw: string) {
  const saved = JSON.parse(raw);
  if (!saved || !Number.isSafeInteger(saved.version) || saved.version < 0) return invalid();
  if (saved.format === 2) {
    if (saved.scope !== scope || !Array.isArray(saved.changes)) return invalid();
    return {
      version: saved.version as number,
      original: restore(server, saved, 'before'),
      draft: restore(server, saved, 'after'),
      deferred: undefined,
    };
  }
  // Read the preceding full-snapshot format once and upgrade on the next write.
  const original = studioSchema.parse(saved.baseline);
  return {
    version: saved.version as number,
    original,
    draft: applyChanges(original, studioDelta.parse(saved.changes)),
    deferred: saved.deferred as DeferredTables | undefined,
  };
}
