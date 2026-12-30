// Avoid loading the document engine for unformatted descriptions and board cards.
export function hasTaskMarkdown(text: string) {
  return /^(?: {0,3}(?:#{1,6}|>|[-+*]|\d+[.)])\s|```|~~~)|(\*\*|__|~~|\+\+|==|`)[^\n]+?\1|\*[^\s*][^*\n]*\*|(?:^|\s)_[^_\s][^_\n]*_|\]\(|https?:\/\//m.test(
    text,
  );
}

/** Plain text only. Keep the preview bounded even for very large task bodies. */
export function taskDescriptionExcerpt(source: string) {
  const text = source.slice(0, 512);
  return text
    .replace(/^ {0,3}(?:#{1,6}|>|[-+*] (?:\[[ xX]\] )?|\d+[.)] )\s*/gm, '')
    .replace(/!?\[([^\]]+)\]\([^\n)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|\+\+|==|`|\*)([^\n]+?)\1/g, '$2')
    .replace(/(?:^|\s)_([^_\s][^_\n]*)_/g, ' $1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}
