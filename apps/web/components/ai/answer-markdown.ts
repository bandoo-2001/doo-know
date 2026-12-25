import MarkdownIt from 'markdown-it';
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
