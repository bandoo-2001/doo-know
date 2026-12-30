import MarkdownIt from 'markdown-it';
import { tex } from '@mdit/plugin-tex';
import type { AiCitation } from '../../../../shared/ai-contracts';

// Only the host can create buttons. Keep model-written HTML, links, image URLs
// and diagram markup inert, including after importing an untrusted archive.
const md = new MarkdownIt('zero', { html: false, linkify: false, breaks: true }).enable([
  'heading',
  'lheading',
  'list',
  'blockquote',
  'emphasis',
  'strikethrough',
  'code',
  'fence',
  'backticks',
  'table',
  'newline',
  'hr',
  'escape',
]);
md.use(tex, {
  delimiters: 'all',
  mathFence: true,
  render: (value: string, display: boolean) => {
    const tag = display ? 'div' : 'span';
    const safe = md.utils.escapeHtml(value);
    if (value.length > 8000) return safe;
    const encoded = encodeURIComponent(value.replace(/[\uD800-\uDFFF]/gu, '�'));
    return (
      '<' +
      tag +
      ' class="ai-math" data-math-display="' +
      (display ? 'block' : 'inline') +
      '" data-math-source="' +
      md.utils.escapeHtml(encoded) +
      '">' +
      safe +
      '</' +
      tag +
      '>'
    );
  },
});
md.renderer.rules.table_open = () =>
  '<div class="ai-data-block"><div class="ai-data-actions"><button type="button" data-copy-block title="复制表格" aria-label="复制表格">复制表格</button><button type="button" data-expand-block title="放大" aria-label="放大">放大</button></div><div class="ai-table-scroll"><table>';
md.renderer.rules.table_close = () => '</table></div></div>';
const renderFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const body = renderFence(tokens, index, options, env, renderer);
  if (tokens[index].info.trim() === 'math') return body;
  return (
    '<div class="ai-data-block"><div class="ai-data-actions"><button type="button" data-copy-block title="复制代码" aria-label="复制代码">复制代码</button></div>' +
    body +
    '</div>'
  );
};
md.renderer.rules.text = (tokens, i, _options, env) =>
  md.utils.escapeHtml(tokens[i].content).replace(/\[(\d{1,2})\]/g, (match, num) => {
    const value = (env?.refs as Map<number, AiCitation> | undefined)?.get(Number(num));
    if (!value) return match;
    const label = md.utils.escapeHtml('查看来源 ' + num + ' · ' + value.title);
    return (
      '<button type="button" class="ai-ref" data-source="' +
      num +
      '" title="' +
      label +
      '" aria-label="' +
      label +
      '">' +
      match +
      '</button>'
    );
  });
export function answerMarkdown(text: string, sources: AiCitation[]) {
  return md.render(text, { refs: new Map(sources.map((s) => [s.index, s])) });
}
