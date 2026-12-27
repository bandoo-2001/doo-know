import { diffLines } from 'diff';

export interface MergePart {
  local: string;
  remote: string;
  changed: boolean;
}
// Long differing lines may have the same beginning. Keep the changed span
// visible and the complete source available separately.
export function inlineChange(local: string, remote: string, context = 68) {
  let start = 0,
    end = 0;
  const length = Math.min(local.length, remote.length);
  while (start < length && local[start] === remote[start]) start++;
  while (end < length - start && local.at(-end - 1) === remote.at(-end - 1)) end++;
  if (start && /[\uD800-\uDBFF]/.test(local[start - 1])) start--;
  if (end && /[\uDC00-\uDFFF]/.test(local[local.length - end])) end--;
  const prefix = local.slice(0, start);
  const suffix = local.slice(local.length - end);
  return {
    local: local.slice(start, local.length - end),
    remote: remote.slice(start, remote.length - end),
    before: start > context ? '…' + prefix.slice(-context) : prefix,
    after: end > context ? suffix.slice(0, context) + '…' : suffix,
    compact: start > context || end > context,
  };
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
