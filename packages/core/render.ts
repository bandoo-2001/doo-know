import {markdownTasks} from '../../shared/markdown-tasks.js';
import {knowledgeMarkdown} from '../../shared/knowledge-markdown.js';
import {diagramFences} from '../../shared/diagram-fences.js';
import {whiteboardReference} from '../../shared/whiteboard.js';
import MarkdownIt from 'markdown-it';
import { createRequire } from 'node:module';
import { dirname, posix } from 'node:path';
import { markdownStyles } from '../../shared/markdown-styles.js';
const require = createRequire(import.meta.url);
// The CommonJS sanitizer requires the same ESM parser used by web capture.
// Load it after the server graph has linked that parser.
export function loadHtmlSanitizer(): typeof import('sanitize-html') {
  return require('sanitize-html');
}
export const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false }).use(
  markdownStyles,
).use(markdownTasks).use(knowledgeMarkdown).use(diagramFences);
export function renderMarkdownReferences(content: string): string[] {
  return markdown.parse(content, {}).filter(t => t.type === 'fence' && t.info.trim() === 'excalidraw')
    .map(t => whiteboardReference(t.content)).filter((id): id is string => !!id);
}
export function rewriteWhiteboardReferences(content: string, map: (ref: string) => string | undefined) {
  const lines = content.split('\n');
  for (const token of markdown.parse(content, {}).reverse()) {
    if (token.type !== 'fence' || token.info.trim() !== 'excalidraw' || !token.map) continue;
    const ref = whiteboardReference(token.content), replacement = ref && map(ref);
    if (replacement) lines.splice(token.map[0] + 1, token.map[1] - token.map[0] - 2, replacement);
  }
  return lines.join('\n');
}
export function localReference(notePath: string, url: string): string | undefined {
  try {
    const decoded = decodeURIComponent(url.split('#')[0].split('?')[0]);
    if (
      !decoded ||
      decoded.startsWith('/') ||
      decoded.includes('\\') ||
      /^[a-z][a-z0-9+.-]*:/i.test(decoded)
    )
      return;
    const path = posix.normalize(posix.join(dirname(notePath), decoded));
    if (path.startsWith('../') || path.split('/').some((p) => p.startsWith('.'))) return;
    return path;
  } catch {
    return;
  }
}
export function references(content: string): string[] {
  const urls: string[] = [];
  const visit = (tokens: ReturnType<typeof markdown.parse>) => {
    for (const token of tokens) {
      if (token.type === 'image') {
        const u = String(token.attrGet('src') || '');
        if (u) urls.push(u);
      }
      if (token.type === 'link_open') {
        const u = String(token.attrGet('href') || '');
        if (u) urls.push(u);
      }
      if (token.children) visit(token.children);
    }
  };
  visit(markdown.parse(content, {}));
  return urls;
}
export function renderMarkdown(
  content: string,
  mapUrl: (url: string) => string | undefined = () => undefined,
  options: { deferImages?: boolean } = {},
) {
  const tokens = markdown.parse(content, {});
  const headings: { id: string; text: string }[] = [];
  let headingIndex = 0;
  const visit = (list: typeof tokens) => {
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.type === 'heading_open') {
        const id = `heading-${headingIndex++}`;
        t.attrSet('id', id);
        const inline = list[i + 1];
        const text = inline?.children?.some((child) => child.type === 'span_open')
          ? inline.children
              .map((child) =>
                ['text', 'code_inline', 'image'].includes(child.type)
                  ? child.content
                  : ['softbreak', 'hardbreak'].includes(child.type)
                    ? ' '
                    : '',
              )
              .join('')
          : inline?.content || '';
        headings.push({ id, text });
      }
      if (t.type === 'image' || t.type === 'link_open') {
        const attr = t.type === 'image' ? 'src' : 'href',
          url = String(t.attrGet(attr) || '');
        const mapped = mapUrl(url);
        if (options.deferImages && t.type === 'image') {
          t.attrs = t.attrs?.filter(([name]) => name !== 'src') ?? null;
          if (mapped) t.attrSet('data-dooknow-image-src', mapped);
        } else if (mapped) t.attrSet(attr, mapped);
        else if (url.startsWith('#') && t.type === 'link_open') {
        } else if (/^https?:\/\//i.test(url) && t.type === 'link_open') {
          t.attrSet('rel', 'noopener noreferrer');
          t.attrSet('target', '_blank');
        } else t.attrSet(attr, '');
      }
      if (t.children) visit(t.children);
    }
  };
  visit(tokens);
  const sanitizeHtml = loadHtmlSanitizer();
  const html = sanitizeHtml(markdown.renderer.render(tokens, markdown.options, {}), {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, 'img'],
    allowedAttributes: {
      a: ['href', 'rel', 'target', 'id', 'class'],
      img: [options.deferImages ? 'data-dooknow-image-src' : 'src', 'alt', 'title'],
      td: ['style'],
      th: ['style'],
      div: ['style', 'class', 'data-diagram', 'data-code', 'data-math-source', 'data-math-display', 'data-source-line', 'data-preview-code-hash', 'data-preview-source-hash'],
      span: ['style', 'class', 'data-math-source', 'data-math-display'],
      sup: ['class'], ol: ['class'], li: ['class', 'id'], section: ['class'], p: ['class'], hr: ['class'],
      h1: ['id'],
      h2: ['id'],
      h3: ['id'],
      h4: ['id'],
      h5: ['id'],
      h6: ['id'],
    },
    allowedStyles: {
      td: { 'text-align': [/^(?:left|center|right)$/] },
      th: { 'text-align': [/^(?:left|center|right)$/] },
      div: { 'text-align': [/^(?:left|center|right)$/] },
      span: { color: [/^#[0-9a-fA-F]{6}$/] },
    },
    allowedSchemes: ['https', 'http'],
    allowProtocolRelative: false,
  });
  return { html, headings };
}
