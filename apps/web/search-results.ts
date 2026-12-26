import type { TreeEntry } from '../../shared/contracts';
import { CONTENT_MATCH_RANK, filenameMatchRank, searchNeedle } from '../../shared/search-matching';
export type WorkspaceSearchResult = {
  id: string;
  type?: TreeEntry['type'];
  title: string;
  relativePath: string;
  snippet: string;
  line?: number;
  headingPath?: string[];
  matches?: unknown[];
  filenameMatch?: boolean;
  filenameRank?: number;
};

export function searchHighlightPattern(query: string): RegExp | undefined {
  const needle = searchNeedle(query);
  if (!needle || needle.length > 1024) return;
  const terms = query.trim().startsWith('"') && query.trim().endsWith('"')
    ? [needle]
    : needle.split(/\s+/u);
  const escaped = [...new Set(terms.filter(Boolean))].slice(0, 12)
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (escaped.length) return new RegExp(escaped.join('|'), 'giu');
}
export function filenameResults(
  entries: TreeEntry[],
  query: string,
  directory = '',
  limit = 20,
): WorkspaceSearchResult[] {
  const needle = searchNeedle(query);
  if (!needle || !Number.isSafeInteger(limit) || limit <= 0) return [];
  // Inspect all entries, retaining only the best bounded candidates per rank.
  // A directory encountered first cannot exhaust the budget before an exact name.
  const buckets: WorkspaceSearchResult[][] = Array.from({ length: 6 }, () => []);
  for (const entry of entries) {
    if (directory && entry.path !== directory && !entry.path.startsWith(directory + '/')) continue;
    if (entry.type === 'note' && !entry.id) continue;
    const path = entry.type === 'office' ? entry.relativePath ?? entry.name : entry.path;
    const rank = filenameMatchRank(path, query, entry.type === 'office' ? 'file' : entry.type);
    if (rank === undefined || buckets[rank].length >= limit) continue;
    buckets[rank].push({
      id: entry.type === 'note' || entry.type === 'office' ? entry.id! : entry.type + ':' + entry.path,
      type: entry.type,
      title: entry.type === 'note' ? entry.name.replace(/\.md$/i, '') : entry.name,
      relativePath: path,
      snippet: entry.type === 'folder' ? '文件夹 · 打开查看内容' : '文件名与目录位置匹配',
      line: 1,
      filenameMatch: true,
      filenameRank: rank,
    });
  }
  return buckets.flat().slice(0, limit);
}
export function mergeSearchResults(...groups: WorkspaceSearchResult[][]): WorkspaceSearchResult[] {
  const results = new Map<string, WorkspaceSearchResult>();
  for (const group of groups)
    for (const result of group) {
      const previous = results.get(result.id);
      if (!previous) {
        results.set(result.id, result);
        continue;
      }
      // A later indexed hit refines a filename fallback; another fallback must
      // never overwrite its excerpt, match line or indexed-result status.
      const best = previous.filenameMatch && !result.filenameMatch ? result : previous;
      const rank = Math.min(
        previous.filenameRank ?? CONTENT_MATCH_RANK,
        result.filenameRank ?? CONTENT_MATCH_RANK,
      );
      results.set(result.id, best.filenameRank === rank ? best : { ...best, filenameRank: rank });
    }
  return [...results.values()].sort(
    (a, b) => (a.filenameRank ?? CONTENT_MATCH_RANK) - (b.filenameRank ?? CONTENT_MATCH_RANK),
  );
}
