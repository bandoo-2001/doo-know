import { pinyin } from 'pinyin-pro';
import type { TreeEntry } from '../../shared/contracts';
import type { WorkspaceSearchResult } from './search-results';
const cached = new Map<string, string[]>();
const segmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh', { granularity: 'word' })
    : undefined;
function spell(name: string) {
  const prior = cached.get(name);
  if (prior) return prior;
  const words = pinyin(name, { toneType: 'none', type: 'array' });
  const result = [words.join(''), words.map((w) => w[0]).join('')];
  if (cached.size >= 12000) cached.delete(cached.keys().next().value!);
  cached.set(name, result);
  return result;
}
export function smartNames(
  entries: TreeEntry[],
  query: string,
  limit: number,
): WorkspaceSearchResult[] {
  const key = query.trim().toLowerCase();
  if (key.length < 2 || key.length > 80 || key.includes('"') || limit <= 0) return [];
  const latin = /^[a-z]{2,}$/i.test(key);
  const tokens = segmenter
    ? [...segmenter.segment(key)].filter((t) => t.isWordLike).map((t) => t.segment)
    : key.split(/\s+/);
  const results: WorkspaceSearchResult[] = [];
  for (const item of entries) {
    if (item.type === 'note' && !item.id) continue;
    const name = item.name.toLowerCase().replace(/\.md$/, '');
    if (item.path.toLowerCase().includes(key)) continue;
    let reason = '';
    if (tokens.length > 1 && tokens.every((t) => name.includes(t))) reason = '分词';
    else if (
      latin &&
      /\p{Script=Han}/u.test(name) &&
      spell(name).some((text) => text.includes(key))
    )
      reason = '拼音';
    else if (key.length >= 3) {
      let pos = 0;
      for (const c of name) if (c === key[pos]) pos++;
      if (pos === key.length) reason = '模糊';
    }
    if (!reason) continue;
    results.push({
      id: item.id || item.type + ':' + item.path,
      type: item.type,
      title: item.name,
      relativePath: item.path,
      snippet: reason + '匹配',
      filenameMatch: true,
      filenameRank: reason === '模糊' ? 7 : 6,
    });
    if (results.length >= limit) break;
  }
  return results.sort((a, b) => a.filenameRank! - b.filenameRank!);
}

export async function rankedNames(
  entries: TreeEntry[],
  query: string,
  limit: number,
  cancelled: () => boolean,
) {
  const result: WorkspaceSearchResult[] = [];
  for (let i = 0; i < entries.length; i += 256) {
    if (cancelled()) return [];
    result.push(...smartNames(entries.slice(i, i + 256), query, limit));
    result.sort((a, b) => a.filenameRank! - b.filenameRank!);
    result.length = Math.min(result.length, limit);
    if (result.length === limit && result.at(-1)?.filenameRank === 6) break;
    if (i + 256 < entries.length) await new Promise<void>((done) => setTimeout(done, 0));
  }
  return result;
}
