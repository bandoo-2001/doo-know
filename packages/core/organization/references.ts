import { whiteboardReference, whiteboardId } from '../../../shared/whiteboard.js';
import { posix } from 'node:path';
import { markdown } from '../render.js';
import { frontmatterRange } from '../../../shared/frontmatter-range.js';
import { markdownDestinationSpans } from '../../../shared/markdown-destinations.js';
import type { ReferenceIssue } from '../../../shared/organization-contracts.js';
import { KnowledgeError } from '../knowledge/errors.js';

// A scan can visit notes outside the caller's scope. Keep locations out of
// generic error messages/details until the response checks read access.
export class ReferenceRewriteError extends KnowledgeError {
  constructor(readonly reference: ReferenceIssue) {
    super(409, 'UNSUPPORTED_REFERENCE', reference.reason);
  }
}

type Move = { from: string; to: string };
type Edit = { start: number; end: number; text: string };
const escaped = (source: string, at: number) => {
  let count = 0;
  for (let i = at - 1; i >= 0 && source[i] === '\\'; i--) count++;
  return count % 2 === 1;
};
const encodePath = (path: string) =>
  path
    .split('/')
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
      ),
    )
    .join('/');
function unescapeUrl(source: string) {
  let value = '',
    at = 0;
  const offsets: number[] = [];
  for (const match of source.matchAll(
    /\\[^\p{L}\p{N}\s]|&(?:#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/gu,
  )) {
    const start = match.index!;
    for (; at < start; at++) {
      offsets.push(at);
      value += source[at];
    }
    const decoded = markdown.utils.unescapeAll(match[0]);
    for (let i = 0; i < decoded.length; i++) {
      offsets.push(start);
      value += decoded[i];
    }
    at = start + match[0].length;
  }
  for (; at < source.length; at++) {
    offsets.push(at);
    value += source[at];
  }
  return { value, offsets };
}

/** Rewrites syntax destinations only. Offsets index the original JS string, never a rendered document. */
export function rewriteLibraryReferences(
  content: string,
  sourcePath: string,
  targetPath: string,
  moves: Move[],
  whiteboard = false,
  observeNativeLink?: (url: string) => void,
  origin?: string,
): { content: string; changed: boolean } {
  // Every editable Markdown destination needs a link, HTML or fence delimiter.
  // Callers still read and validate the whole file before reaching this parser.
  if (!whiteboard && !/[<\[`~]/.test(content) && !(origin && content.includes('/api/library-files/')))
    return { content, changed: false };
  const ordered = [...moves].sort((a, b) => b.from.length - a.from.length);
  const edits: Edit[] = [];
  const unsupported = (reason: string, offset?: number): never => {
    let line = 1;
    if (offset !== undefined) {
      for (let i = 0; i < offset; i++)
        if (content[i] === '\n' || (content[i] === '\r' && content[i + 1] !== '\n')) line++;
    }
    throw new ReferenceRewriteError({ sourcePath, reason, ...(offset === undefined ? {} : { line }) });
  };
  const sourceDir = posix.dirname(sourcePath), targetDir = posix.dirname(targetPath);
  const rewrite = (url: string, offset?: number, wiki = false) => {
    if (origin && !wiki && /^(?:\/api\/library-files\/|https?:\/\/)/i.test(url)) {
      try {
        const link = new URL(whiteboard ? url : unescapeUrl(url).value, origin);
        if (link.origin === new URL(origin).origin && /^\/api\/library-files\/(download|pdf)$/.test(link.pathname)) {
          const path = link.searchParams.get('path');
          const move = path && ordered.find((item) => path === item.from || path.startsWith(item.from + '/'));
          if (path && move && move.to !== move.from) {
            link.searchParams.set('path', move.to + path.slice(move.from.length));
            return url.startsWith('/') ? link.pathname + link.search + link.hash : link.href;
          }
        }
      } catch {}
    }
    if (!url || url.startsWith('#') || url.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(url))
      return url;
    const parsed = wiki || whiteboard ? { value: url, offsets: undefined } : unescapeUrl(url);
    const suffixAt = parsed.value.search(/[?#]/),
      suffix = suffixAt < 0 ? '' : url.slice(parsed.offsets?.[suffixAt] ?? suffixAt),
      rawPath = suffixAt < 0 ? parsed.value : parsed.value.slice(0, suffixAt);
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      if (sourcePath !== targetPath || ordered.length)
        unsupported('链接中的百分号编码无效。请检查编码，普通百分号请写成 %25。', offset);
      return url;
    }
    if (!decoded || decoded.startsWith('/') || decoded.includes('\\') || /[\u0000-\u001f]/.test(decoded)) {
      if (sourcePath !== targetPath)
        unsupported('链接路径为空或含有无效字符。请使用正斜杠分隔的相对路径。', offset);
      return url;
    }
    const oldPath = posix.join(sourceDir, decoded);
    if (oldPath === '..' || oldPath.startsWith('../')) {
      // A cross-library target is opaque. Change only the climb to the library
      // root, never resolve against the server's cwd or apply in-library moves.
      const depth = (dir: string) => (dir === '.' ? 0 : dir.split('/').length);
      const from = depth(sourceDir), to = depth(targetDir);
      if (from === to) return url;
      if (to > from) return '../'.repeat(to - from) + url;
      const remove = '../'.repeat(from - to);
      if (url.startsWith(remove + '../')) return url.slice(remove.length);
      // Encoded or non-canonical parent segments cannot be sliced by byte count.
      return '../'.repeat(to) + (wiki ? oldPath : encodePath(oldPath)) + suffix;
    }
    const omittedExtension = wiki && !/\.[a-z\d]+$/i.test(decoded);
    const old = omittedExtension ? posix.join(sourceDir, decoded + '.md') : oldPath;
    const mapping = ordered.find((move) => old === move.from || old.startsWith(move.from + '/'));
    const next = mapping ? mapping.to + old.slice(mapping.from.length) : old;
    let relative = posix.relative(targetDir, next);
    if (next === old && sourceDir === targetDir) return url;
    if (!relative) unsupported('链接指向移动后的所在目录。请改为指向具体文件的链接。', offset);
    if (relative === (omittedExtension ? decoded + '.md' : decoded)) return url;
    if (omittedExtension && relative.endsWith('.md')) relative = relative.slice(0, -3);
    return (wiki ? relative : encodePath(relative)) + suffix;
  };

  if (whiteboard) {
    try {
      JSON.parse(content);
    } catch (error) {
      const position = /position (\d+)/.exec((error as Error).message);
      unsupported('白板数据格式有误。请检查白板源文件的 JSON 格式。', position ? Number(position[1]) : undefined);
    }
    let at = 0;
    const whitespace = () => {
      while (/\s/.test(content[at] || '') && at < content.length) at++;
    };
    const string = () => {
      const start = at++;
      while (at < content.length) {
        if (content[at] === '\\') {
          at += 2;
          continue;
        }
        if (content[at++] === '"')
          return { start, end: at, value: JSON.parse(content.slice(start, at)) as string };
      }
      return unsupported('白板中的字符串不完整。请检查引号和转义字符。', start);
    };
    const value = (path: (string | number)[]) => {
      whitespace();
      if (content[at] === '"') {
        const token = string();
        if (
          path.length === 3 &&
          path[0] === 'elements' &&
          typeof path[1] === 'number' &&
          path[2] === 'link'
        ) {
          observeNativeLink?.(token.value);
          const next = rewrite(token.value, token.start);
          if (next !== token.value)
            edits.push({ start: token.start, end: token.end, text: JSON.stringify(next) });
        }
      } else if (content[at] === '{') {
        at++;
        whitespace();
        while (content[at] !== '}') {
          const key = string().value;
          whitespace();
          at++;
          value([...path, key]);
          whitespace();
          if (content[at] !== ',') break;
          at++;
          whitespace();
        }
        at++;
      } else if (content[at] === '[') {
        at++;
        whitespace();
        let index = 0;
        while (content[at] !== ']') {
          value([...path, index++]);
          whitespace();
          if (content[at] !== ',') break;
          at++;
          whitespace();
        }
        at++;
      } else {
        while (at < content.length && !/[\s,\]}]/.test(content[at])) at++;
      }
    };
    value([]);
  } else {
    const excluded = new Uint8Array(content.length);
    const mark = (start: number, end: number) => excluded.fill(1, start, end);
    const front = frontmatterRange(content);
    if (front) mark(0, front.end);
    const lineStarts = [0];
    for (let i = 0; i < content.length; i++) if (content[i] === '\n') lineStarts.push(i + 1);
    const source = front
      ? content.slice(0, front.end).replace(/[^\r\n]/g, ' ') + content.slice(front.end)
      : content;
    const env: { references?: Record<string, { href: string; title: string }> } = {};
    const tokens = markdown.parse(source, env);
    const urls = new Map<string, number | undefined>();
    const visit = (list: typeof tokens, parentOffset?: number) => {
      for (const token of list) {
        if (token.type === 'fence' && token.info.trim() === 'excalidraw' && token.map) {
          const ref = whiteboardReference(token.content);
          if (ref && !whiteboardId(ref)) {
            const from = lineStarts[token.map[0] + 1],
              to = lineStarts[token.map[1] - 1] ?? content.length;
            const raw = content.slice(from, to),
              offset = raw.indexOf(ref),
              next = rewrite(ref, from + Math.max(0, offset));
            if (next !== ref && offset >= 0)
              edits.push({ start: from + offset, end: from + offset + ref.length, text: next });
          }
        }

        if (
          ['fence', 'code_block', 'math_block', 'math_block_eqno'].includes(token.type) &&
          token.map
        )
          mark(lineStarts[token.map[0]] || 0, lineStarts[token.map[1]] ?? content.length);
        const offset = token.map && token.map[1] === token.map[0] + 1
          ? lineStarts[token.map[0]] : parentOffset;
        if (token.type === 'link_open') urls.set(String(token.attrGet('href') || ''), offset);
        if (token.type === 'image') urls.set(String(token.attrGet('src') || ''), offset);
        if (token.children) visit(token.children, offset);
      }
    };
    visit(tokens);
    // Exclude inline code and math before parsing any destination, including reference definitions.
    for (let i = 0; i < content.length; i++) {
      if (excluded[i] || escaped(content, i)) continue;
      if (content[i] === '`') {
        let end = i + 1;
        while (content[end] === '`') end++;
        const delimiter = content.slice(i, end);
        let close = content.indexOf(delimiter, end);
        while (
          close >= 0 &&
          (content[close - 1] === '`' || content[close + delimiter.length] === '`')
        )
          close = content.indexOf(delimiter, close + delimiter.length);
        if (close >= 0) {
          mark(i, close + delimiter.length);
          i = close + delimiter.length - 1;
        }
      } else if (
        content[i] === '$' &&
        content[i + 1] !== '$' &&
        !/\s/.test(content[i + 1] || ' ')
      ) {
        let close = i + 1;
        while (
          close < content.length &&
          content[close] !== '\n' &&
          (content[close] !== '$' || escaped(content, close))
        )
          close++;
        if (content[close] === '$' && !/\s/.test(content[close - 1])) {
          mark(i, close + 1);
          i = close;
        }
      }
    }
    const canonical = (url: string) => markdown.normalizeLink(markdown.utils.unescapeAll(url));
    const covered = new Set<string>();
    const add = (start: number, end: number, wiki = false, force = false) => {
      const raw = content.slice(start, end);
      let normalized = canonical(raw);
      if (wiki) {
        const [path, ...fragment] = raw.split('#');
        const target =
          (path && !/\.[a-z\d]+$/i.test(path) ? path + '.md' : path)
            .split('/')
            .map(encodeURIComponent)
            .join('/') + (fragment.length ? '#' + encodeURIComponent(fragment.join('#')) : '');
        normalized = markdown.normalizeLink(target);
      }
      if (!force && !urls.has(normalized)) return;
      covered.add(normalized);
      const next = rewrite(raw, start, wiki);
      if (next !== raw) edits.push({ start, end, text: next });
    };
    // Definitions use the same destination parser as rendering. Duplicate definitions are not rewritten.
    const definition = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:\r?\n[ \t]*)?/gm;
    for (const match of content.matchAll(definition)) {
      const start = match.index! + match[0].length;
      if (excluded[match.index!]) continue;
      const label = markdown.utils.normalizeReference(match[1]);
      const reference = env.references?.[label];
      if (!reference) continue;
      const destination = markdown.helpers.parseLinkDestination(content, start, content.length);
      if (destination.ok && canonical(destination.str) === reference.href) {
        const angle = content[start] === '<';
        add(start + Number(angle), destination.pos - Number(angle), false, true);
      }
    }
    const closeLabel = (start: number) => {
      let depth = 1;
      for (let i = start + 1; i < content.length; i++) {
        if (excluded[i] || escaped(content, i)) continue;
        if (content[i] === '[') depth++;
        if (content[i] === ']' && --depth === 0) return i;
      }
      return -1;
    };
    for (let i = 0; i < content.length; i++) {
      if (content[i] !== '[' || excluded[i] || escaped(content, i)) continue;
      if (content[i + 1] === '[') {
        const end = content.indexOf(']]', i + 2);
        if (end >= 0 && !/[\r\n]/.test(content.slice(i, end))) {
          const separator = content.indexOf('|', i + 2),
            stop = separator >= 0 && separator < end ? separator : end;
          add(i + 2, stop, true);
          i = end + 1;
          continue;
        }
      }
      const labelEnd = closeLabel(i);
      if (labelEnd < 0 || content[labelEnd + 1] !== '(') continue;
      let start = labelEnd + 2;
      while (/\s/.test(content[start] || '') && start < content.length) start++;
      const destination = markdown.helpers.parseLinkDestination(content, start, content.length);
      if (!destination.ok) continue;
      let end = destination.pos;
      while (/\s/.test(content[end] || '') && end < content.length) end++;
      if (content[end] !== ')') {
        const title = markdown.helpers.parseLinkTitle(content, end, content.length);
        if (!title.ok) continue;
        end = title.pos;
        while (/\s/.test(content[end] || '') && end < content.length) end++;
      }
      if (content[end] !== ')') continue;
      const angle = content[start] === '<';
      add(start + Number(angle), destination.pos - Number(angle));
      // A link may contain an image in its label; scan that label separately via its own iteration.
      mark(labelEnd + 1, end + 1);
    }
    for (const [url, offset] of urls) {
      if (covered.has(url)) continue;
      if (rewrite(url, offset) !== url)
        unsupported('无法在源码中定位链接。请改用标准 Markdown 链接后重试。', offset);
    }
    if (origin)
      for (const span of markdownDestinationSpans(content))
        if (span.html && !excluded[span.start]) add(span.start, span.end, false, true);
  }
  let output = content;
  let nextStart = content.length;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    if (edit.end > nextStart) unsupported('多个链接的范围重叠。请拆分这些链接后重试。', edit.start);
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
    nextStart = edit.start;
  }
  return { content: output, changed: output !== content };
}
