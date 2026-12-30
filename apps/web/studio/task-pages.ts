import {
  TO_DOO_COLLECTIONS,
  type ToDooEntityKind,
  type ToDooSnapshot,
} from '../../../shared/to-doo-contracts';

type Kind = keyof typeof TO_DOO_COLLECTIONS;
type Options = {
  kinds?: readonly ToDooEntityKind[];
  isCurrent?: () => boolean;
  progress?: (loaded: number, total: number) => void;
};

export function missingTaskPages(data: ToDooSnapshot, kinds?: readonly ToDooEntityKind[]) {
  return (Object.keys(TO_DOO_COLLECTIONS) as Kind[]).filter(
    (kind) => (!kinds || kinds.includes(kind)) && data.collectionPages?.[kind]?.truncated,
  );
}

/** Complete a first page from the Studio multi-kind query. Never mix snapshots from different revisions. */
export async function completeTaskPages(
  current: ToDooSnapshot,
  request: (url: string) => Promise<ToDooSnapshot>,
  options: Options = {},
): Promise<ToDooSnapshot> {
  const needed = missingTaskPages(current, options.kinds);
  if (!needed.length) {
    if (!current.page || (current.page.truncated && !current.collectionPages))
      throw Error('当前数据缺少分页信息，请刷新当前页面');
    return current;
  }
  const next = { ...current, collectionPages: { ...current.collectionPages } };
  const changed = () => Error('任务或日程已变化，请刷新后重试');
  const incomplete = () => Error('部分记录未核对完，请刷新后重试');
  const total = needed.reduce((sum, k) => sum + next.collectionPages[k]!.total, 0);
  let loaded = needed.reduce((sum, k) => sum + current[TO_DOO_COLLECTIONS[k]].length, 0);
  options.progress?.(loaded, total);
  for (const kind of needed) {
    const name = TO_DOO_COLLECTIONS[kind];
    const records = [...current[name]];
    const first = next.collectionPages[kind]!;
    const seen = new Set<string>();
    let page = first;
    while (page.nextCursor) {
      if (options.isCurrent && !options.isCurrent()) return current;
      if (seen.has(page.nextCursor) || !page.truncated || records.length >= first.total)
        throw incomplete();
      seen.add(page.nextCursor);
      const params = new URLSearchParams({
        kind,
        limit: String(first.limit),
        cursor: page.nextCursor,
      });
      const result = await request('/api/to-doo/state?' + params);
      if (options.isCurrent && !options.isCurrent()) return current;
      page = result.page;
      if (
        result.version !== current.version ||
        result.datasetId !== current.datasetId ||
        page.kind !== kind ||
        page.total !== first.total ||
        page.from !== first.from ||
        page.to !== first.to
      )
        throw changed();
      const part = result[name];
      if (!part.length || records.length + part.length > first.total) throw incomplete();
      records.push(...part);
      loaded += part.length;
      options.progress?.(loaded, total);
    }
    if (page.truncated || new Set(records.map((row) => row.id)).size !== first.total)
      throw incomplete();
    Object.assign(next, { [name]: records });
    next.collectionPages[kind] = page;
  }
  next.page = {
    ...current.page,
    truncated: !!missingTaskPages(next).length,
    nextCursor: next.collectionPages[current.page.kind ?? 'task']?.nextCursor ?? null,
  };
  return next;
}
