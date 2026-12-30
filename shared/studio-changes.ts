import { z } from 'zod';
import { studioSchema, type Studio } from './studio.js';

// Operations only address known collections and UUIDs. Never apply arbitrary property paths.
const keys = ['projects', 'edges', 'reading'] as const;
type Item = { id: string };
const patch = z.strictObject({
  collection: z.enum(keys),
  put: z.array(z.unknown()).optional(),
  remove: z.array(z.uuid()).optional(),
  order: z.array(z.uuid()).optional(),
});
export const studioDelta = z.array(patch).max(1000);
type Delta = z.infer<typeof studioDelta>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const index = (list: Item[]) => new Map(list.map((item) => [item.id, item]));
function fail(): never {
  throw Error('修改与原记录不匹配，请刷新核对');
}

/** Only send changed records. Existing full snapshot writes remain supported by the API. */
export function studioChanges(base: Studio, data: Studio): Delta {
  const out: Delta = [];
  function diff(a: Item[], b: Item[], scope: Delta[number]) {
    const left = index(a),
      right = index(b);
    const put = b.filter((item) => !same(item, left.get(item.id)));
    const remove = a.filter((item) => !right.has(item.id)).map((item) => item.id);
    const order = b.map((item) => item.id);
    const changed = !same(
      a.map((item) => item.id),
      order,
    );
    if (put.length || changed) out.push({ ...scope, put, remove, ...(changed ? { order } : {}) });
  }
  for (const collection of keys) diff(base[collection], data[collection], { collection });
  return out;
}
export function applyChanges(data: Studio, edits: Delta): Studio {
  const next = structuredClone(data);
  for (const op of edits) {
    const dest: Item[] = next[op.collection];
    const items = index(dest);
    for (const id of op.remove || []) if (!items.delete(id)) fail();
    for (const value of op.put || []) {
      if (!value || typeof value !== 'object' || !('id' in value) || typeof value.id !== 'string')
        fail();
      items.set(value.id, value as Item);
    }
    const order = op.order || [...items.keys()];
    if (order.length !== items.size || new Set(order).size !== items.size) fail();
    dest.splice(0, dest.length, ...order.map((id) => items.get(id) ?? fail()));
  }
  return studioSchema.parse(next);
}

export type StudioConflict = { path: string; local: string; remote: string; editable: boolean };
export type StudioChoice = 'local' | 'remote' | { text: string };
export type StudioResolution = 'local' | 'remote' | StudioChoice[];
// Merge independent project, reading and relation edits. A concurrent delete and edit of the
// same object is a conflict. Never resurrect an object without an explicit choice.
export function rebaseStudio(
  base: Studio,
  local: Studio,
  remote: Studio,
  prefer: StudioResolution = 'local',
) {
  const conflicts: StudioConflict[] = [];
  const labels: Record<string, string> = {
    projects: '项目',
    reading: '阅读',
    edges: '关系',
    listIds: '关联清单',
    journal: '日志',
    quotes: '摘录',
    name: '名称',
    progress: '进度',
    text: '正文',
    comment: '批注',
    relation: '关系',
    at: '记录时间',
  };
  function view(v: unknown): string {
    if (v === undefined) return '已移除';
    if (Array.isArray(v)) return v.length ? v.map(view).join('\n\n') : '（空列表）';
    if (v && typeof v === 'object')
      return Object.entries(v)
        .map(([k, value]) => (labels[k] || k) + '　' + view(value))
        .join('\n');
    return String(v);
  }
  function conflict(l: unknown, r: unknown, path: string, field: string) {
    const editable =
      typeof l === 'string' &&
      typeof r === 'string' &&
      ['text', 'comment', 'name', 'relation'].includes(field);
    const choice = Array.isArray(prefer) ? prefer[conflicts.length] : prefer;
    conflicts.push({ path, local: view(l), remote: view(r), editable });
    if (choice === 'remote') return r;
    if (choice === 'local') return l;
    if (!choice || !editable || typeof choice.text !== 'string') fail();
    return choice.text;
  }
  function merge(b: any, l: any, r: any, path: string, field: string): any {
    if (same(l, r) || same(r, b)) return l;
    if (same(l, b)) return r;
    // Projects saved before list links existed have no listIds field.
    if (field === 'listIds' && b === undefined && Array.isArray(l) && Array.isArray(r)) b = [];
    const all = [b, l, r];
    if (all.every(Array.isArray)) {
      if (field === 'journal') {
        // Editing a log preserves its timestamp. Ambiguous legacy timestamps must
        // stay together, never collapse two entries into a single map key.
        type Log = Studio['projects'][number]['journal'][number];
        const logs = [b, l, r].map((items: Log[]) => new Map(items.map((item) => [item.at, item])));
        if (logs.every((items, i) => items.size === all[i].length)) {
          const [old, left, right] = logs;
          return [...new Set([...left.keys(), ...right.keys()])]
            .sort()
            .reverse()
            .map((at) => merge(old.get(at), left.get(at), right.get(at), path + ' / ' + at, field))
            .filter((item) => item !== undefined);
        }
      }
      if (
        ['notes', 'tasks', 'listIds', 'files', 'calendar'].includes(field) &&
        all.every((v) => v.every((x: any) => typeof x === 'string'))
      ) {
        const left = new Set(l),
          right = new Set(r),
          old = new Set(b);
        return [...new Set([...l, ...r])].filter(
          (x) => !old.has(x) || (left.has(x) && right.has(x)),
        );
      }
      if (all.every((items) => items.every((v: any) => v && typeof v.id === 'string'))) {
        const [old, left, right] = all.map(index);
        const sequence = l.map((v: Item) => v.id);
        const order = same(sequence, [...old.keys()])
          ? [...right.keys(), ...sequence]
          : [...sequence, ...right.keys()];
        return [...new Set<string>(order)]
          .map((id: string) => {
            const item: any = left.get(id) || right.get(id);
            return merge(
              old.get(id),
              left.get(id),
              right.get(id),
              path + ' / ' + (item.name || item.title || id.slice(0, 8)),
              field,
            );
          })
          .filter((v) => v !== undefined);
      }
    } else if (all.every((o) => o && typeof o === 'object' && !Array.isArray(o))) {
      const pairs = [];
      for (const key of new Set(all.flatMap((o) => Object.keys(o)))) {
        const value = merge(
          b[key],
          l[key],
          r[key],
          (path ? path + ' / ' : '') + (labels[key] || key),
          key,
        );
        if (value !== undefined) pairs.push([key, value]);
      }
      return Object.fromEntries(pairs);
    }
    return conflict(l, r, path, field);
  }
  const data = structuredClone(merge(base, local, remote, '', '') as Studio);
  if (Array.isArray(prefer)) {
    if (prefer.length !== conflicts.length) fail();
    const result = studioSchema.safeParse(data);
    if (!result.success) throw Error('合并内容不符合字段长度或格式要求，请检查名称及正文。');
    return { data: result.data, conflicts };
  }
  return { data, conflicts };
}
