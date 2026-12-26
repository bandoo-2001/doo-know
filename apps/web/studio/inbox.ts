import type { TreeEntry } from '../../../shared/contracts';
import type { Studio } from '../../../shared/studio';
import type { ToDooSnapshot } from '../../../shared/to-doo-contracts';

type Section = 'notes' | 'tasks' | 'files';
export type InboxItem = {
  key: string;
  section: Section;
  title: string;
  path: string;
  id?: string;
  updatedAt: string;
  reference: string;
  projectNames: string[];
  inReading: boolean;
  canRead: boolean;
};

export function collectInbox(
  entries: TreeEntry[],
  data: Studio,
  todo?: ToDooSnapshot,
): InboxItem[] {
  const links = new Map<string, string[]>();
  const readings = new Set(data.reading.map((r) => r.source));
  for (const p of data.projects)
    for (const field of ['notes', 'tasks', 'files'] as const) {
      for (const target of p[field]) {
        const key = field + ':' + target;
        if (!links.has(key)) links.set(key, []);
        links.get(key)!.push(p.name);
      }
    }
  const result: InboxItem[] = [];
  for (const entry of entries) {
    if (entry.type === 'folder' || !entry.path.startsWith('00-Inbox/')) continue;
    const section = entry.type === 'note' ? 'notes' : 'files';
    const reference = section === 'notes' ? entry.id : entry.path;
    if (!reference) continue;
    const key = section + ':' + reference;
    result.push({
      key,
      section,
      reference,
      title: entry.name,
      path: entry.path,
      id: entry.type === 'file' ? undefined : entry.id,
      updatedAt: entry.updatedAt || '',
      projectNames: links.get(key) ?? [],
      canRead:
        entry.type === 'office' ||
        (entry.type === 'note' && (!entry.documentType || entry.documentType === 'markdown')),
      inReading: !!entry.id && readings.has(entry.id),
    });
  }
  for (const t of todo?.tasks ?? []) {
    if (t.deletedAt || t.archivedAt || t.listId) continue;
    const key = 'tasks:' + t.id;
    result.push({
      key,
      section: 'tasks',
      reference: t.id,
      title: t.title,
      path: '',
      id: t.id,
      updatedAt: t.updatedAt,
      projectNames: links.get(key) ?? [],
      inReading: false,
      canRead: false,
    });
  }
  return result.sort(
    (a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title),
  );
}
