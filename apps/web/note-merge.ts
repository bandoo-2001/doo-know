import { diffLines } from 'diff';

export interface MergePart {
  local: string;
  remote: string;
  changed: boolean;
}
export function mergeParts(local: string, remote: string): MergePart[] {
  const changes = diffLines(local, remote, { timeout: 100, maxEditLength: 1500 });
  if (!changes || changes.length > 600) return [{ local, remote, changed: true }];
  const parts: MergePart[] = [];
  for (const change of changes) {
    if (!change.added && !change.removed) {
      parts.push({ local: change.value, remote: change.value, changed: false });
      continue;
    }
    if (!parts.at(-1)?.changed) parts.push({ local: '', remote: '', changed: true });
    parts.at(-1)![change.added ? 'remote' : 'local'] += change.value;
  }
  return parts;
}
