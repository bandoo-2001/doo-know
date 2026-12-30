import { diffLines } from 'diff';
import type { OutlineHeading } from '../../document-outline';

export type DraftTarget = {
  headings: OutlineHeading[];
  apply: (text: string, position: 'cursor' | 'end' | number) => Promise<boolean>;
};
export type PrepareInsertion = (noteId: string) => Promise<DraftTarget | undefined>;

type Edit = { before: string; after: string; number: number; guarded: boolean };
export function reviewChanges(before: string, after: string): Edit[] {
  const result: Edit[] = [];
  let number = 0;
  const push = (a: string, b: string, guarded = false) => {
    result.push({ before: a, after: b, number: a === b ? 0 : ++number, guarded });
  };
  // Fences, tables and frontmatter must stay together when accepted.
  const structural = /^ {0,3}(?:`{3,}|~{3,}|---\s*$|.*\|.*\|)/m;
  const sensitive =
    /\[\[|\]\s*[(\[]|https?:\/\/|\x60|<\/?[a-z]|^\s*(?:#{1,6}\s|> |[-*+] |\d+[.)] )/im;
  if (structural.test(before) || structural.test(after)) {
    push(before, after, true);
    return result;
  }
  const parts = diffLines(before, after, { timeout: 100, maxEditLength: 1800 });
  if (!parts) {
    push(before, after, true);
    return result;
  }
  let removed = '',
    added = '';
  function flush() {
    if (!removed && !added) return;
    const a = removed.match(/[^\n]*\n|[^\n]+$/g) ?? [],
      b = added.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    if (a.length === b.length && a.length <= 100) {
      for (let i = 0; i < a.length; i++)
        push(a[i], b[i], sensitive.test(a[i]) || sensitive.test(b[i]));
    } else push(removed, added, !added.trim() || sensitive.test(removed) || sensitive.test(added));
    removed = added = '';
  }
  for (const part of parts) {
    if (part.removed) removed += part.value;
    else if (part.added) added += part.value;
    else {
      flush();
      push(part.value, part.value);
    }
  }
  flush();
  return result;
}
export function mergeChanges(changes: Edit[], accepted: number[]) {
  const choices = new Set(accepted);
  return changes
    .map((part) => (part.number && choices.has(part.number) ? part.after : part.before))
    .join('');
}
export function appendAtHeading(
  markdown: string,
  headings: OutlineHeading[],
  position: number | 'end',
  body: string,
) {
  if (position !== 'end' && !headings[position]) return;
  const following =
    position === 'end'
      ? undefined
      : headings.slice(position + 1).find((h) => h.level <= headings[position].level);
  let offset = markdown.length;
  if (following) {
    const lines = markdown.split('\n');
    if (following.line > lines.length || following.line < 1) return;
    offset = lines.slice(0, following.line - 1).join('\n').length + 1;
  }
  const before = markdown.slice(0, offset),
    after = markdown.slice(offset);
  const pad = (s: string) => (s && !s.endsWith('\n\n') ? (s.endsWith('\n') ? '\n' : '\n\n') : '');
  const prefix = before + pad(before);
  return { text: prefix + body + (after ? pad(body) : '') + after, anchor: prefix.length };
}
export function publicationChecks(markdown: string) {
  const alerts: string[] = [];
  if (/\[\[|\]\((?!https?:\/\/|#)|(?:localhost|127\.0\.0\.1|192\.168\.|10\.\d+\.)/i.test(markdown))
    alerts.push('内部链接或本地附件');
  if (
    /(?:password|api[_-]?key|authorization|token|密码|密钥)\s*[:=：]|\b1[3-9]\d{9}\b|[\w.+-]+@[\w.-]+\.[a-z]+/i.test(
      markdown,
    )
  )
    alerts.push('疑似凭据或联系方式');
  return alerts;
}
