export function parseClip(fragment: string) {
  if (!fragment.startsWith('#clip?') || fragment.length > 800000) return;
  const fields = new URLSearchParams(fragment.slice(6));
  const text = (fields.get('text') || '').trim().slice(0, 60000);
  const title = (fields.get('title') || '').trim().slice(0, 220);
  const candidate = fields.get('url') || text.match(/https?:\/\/\S+/i)?.[0] || '';
  let sourceUrl = '';
  try {
    const parsed = new URL(candidate);
    if (
      /^https?:$/.test(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      parsed.href.length <= 4096
    )
      sourceUrl = parsed.href;
  } catch {
    /* Text-only shares do not have a source URL. */
  }
  if (!text && !sourceUrl) return;
  const markdown = (text || sourceUrl).replace(/[\\`*_~\[\]<>#!&$]/g, '\\$&');
  return { title: title || '分享摘录', sourceUrl, markdown };
}
let pending: ReturnType<typeof parseClip>;
export function receiveClip() {
  if (!location.hash.startsWith('#clip?')) return;
  pending = parseClip(location.hash);
  history.replaceState(history.state, '', location.pathname + location.search);
}
export function takeClip() {
  const current = pending;
  pending = undefined;
  return current;
}
