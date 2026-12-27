import type { Studio } from '../../../shared/studio';
import type { TreeEntry } from '../../../shared/contracts';

type Entry = Studio['reading'][number];
type Reference = {
  entry: Entry;
  quote: Entry['quotes'][number];
  doc?: TreeEntry;
  href?: string;
  changed: boolean;
  projects: { name: string }[];
};
export function parseQuoteTags(input: string) {
  const tags = [
    ...new Set(
      input
        .split(/[,，、\n]/u)
        .map((x) => x.trim().replace(/^#/, '').trim())
        .filter(Boolean),
    ),
  ];
  if (tags.length > 20 || tags.some((t) => t.length > 40))
    throw Error('每条摘录最多 20 个标签，每个标签不超过 40 个字符。');
  return tags;
}

function escapeText(text: string) {
  return text.replace(/[\\`*_~\[\]<>#!&$|{}]/g, '\\$&');
}
function block(text: string) {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => '> ' + escapeText(line))
    .join('\n');
}
export function quoteMarkdown(items: Reference[]) {
  return items
    .map(({ entry, quote, doc, href, changed, projects }, i) => {
      const name = escapeText((doc?.path || entry.name).replace(/[\r\n]+/g, ' '));
      const line = quote.line > 0;
      const pdf = doc?.type === 'office' && doc.fileType === 'pdf';
      let link: string | undefined;
      if (doc?.id && doc.type === 'note')
        link =
          '/?note=' + encodeURIComponent(doc.id) + (line && !changed ? '&line=' + quote.line : '');
      if (doc?.id && doc.type === 'office') link = '/?file=' + encodeURIComponent(doc.id);
      if (!doc && href && /^https?:\/\//i.test(href))
        link = href.replace(/[<>\s()]/g, encodeURIComponentSafe);
      const annotation = [
        ...projects.map((p) => escapeText(p.name)),
        ...(quote.tags || []).map((t) => '#' + escapeText(t)),
      ].join(' · ');
      return [
        '## ' + (i + 1) + '　' + name,
        block(quote.text),
        quote.comment ? '批注\n\n' + block(quote.comment) : '',
        annotation,
        '来源 · ' +
          (link ? '[' + name + '](' + link + ')' : name + '（原文暂不可用）') +
          (line ? ' · 第 ' + quote.line + (pdf ? ' 页' : ' 行') : '') +
          (changed ? ' · 原文已变化，请重新核对位置' : ''),
      ]
        .filter(Boolean)
        .join('\n\n');
    })
    .join('\n\n');
}
function encodeURIComponentSafe(s: string) {
  return s === '(' ? '%28' : s === ')' ? '%29' : encodeURIComponent(s);
}
