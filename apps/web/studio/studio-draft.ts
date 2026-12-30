import { studioSchema, type Studio } from '../../../shared/studio';
import { applyChanges, studioDelta } from '../../../shared/studio-changes';

type Item = { id: string };
type Target = { kind: 'projects' | 'reading' | 'edges' };
type Edit = {
  id: string;
  before?: Item;
  after?: Item;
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
  function collect(target: Target, prev: Item[], next: Item[]) {
    const left = new Map(prev.map((item) => [item.id, item]));
    const right = new Map(next.map((item) => [item.id, item]));
    const edits: Edit[] = [];
    for (const [id, current] of right) {
      const old = left.get(id);
      if (!same(old, current)) edits.push({ id, before: old, after: current });
    }
    for (const [id, old] of left) if (!right.has(id)) edits.push({ id, before: old });
    const before = [...left.keys()],
      after = [...right.keys()];
    // Appending a single record must not save all the other record IDs.
    const simple = before.length <= after.length && before.every((id, i) => id === after[i]);
    if (edits.length || !simple)
      changes.push({ target, edits, ...(simple ? {} : { order: { before, after } }) });
  }
  for (const kind of ['projects', 'reading', 'edges'] as const)
    collect({ kind }, base[kind], data[kind]);
  return {
    format: 2,
    scope,
    version,
    changes,
  };
}

function entries(studio: Studio, target: Target): Item[] {
  switch (target.kind) {
    case 'projects':
    case 'edges':
    case 'reading':
      return studio[target.kind];
    default:
      return invalid();
  }
}

// Overlay only the touched records on a freshly read server snapshot. Untouched
// items, including remotely inserted ones, are identical on both sides of rebase.
function restore(server: Studio, saved: PendingStudio, side: 'before' | 'after'): Studio {
  const data = structuredClone(server);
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
      map.set(item.id, item);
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
    };
  }
  // Read the preceding full-snapshot format once and upgrade on the next write.
  // Only the active sections belong in a restored baseline. Changes themselves
  // stay strict so edits to a retired section remain available for download.
  const original = studioSchema.strip().parse(saved.baseline);
  return {
    version: saved.version as number,
    original,
    draft: applyChanges(original, studioDelta.parse(saved.changes)),
  };
}
