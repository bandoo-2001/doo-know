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
type AssistantTransfer = { files?: File[]; threadId?: string; error?: string; text?: string };
let transfer: Promise<AssistantTransfer> | undefined;
export function takeAssistantTransfer() {
  const result = transfer;
  transfer = undefined;
  return result;
}
export function receiveClip() {
  const target = /^#(share-files|assistant-thread)=([a-f0-9-]{36})$/i.exec(location.hash);
  if (target && new URLSearchParams(location.search).get('app') === 'assistant') {
    history.replaceState(history.state, '', location.pathname + location.search);
    if (target[1] === 'assistant-thread') transfer = Promise.resolve({ threadId: target[2] });
    else
      transfer = new Promise((resolve) => {
        const channel = new MessageChannel();
        const empty = { error: '未能接收分享或分享已过期，请重新选择文件。' };
        const timer = setTimeout(() => {
          channel.port1.close();
          resolve(empty);
        }, 4000);
        channel.port1.onmessage = (e) => {
          clearTimeout(timer);
          channel.port1.close();
          resolve(e.data || empty);
        };
        navigator.serviceWorker?.controller?.postMessage(
          { type: 'dooknow-take-share', id: target[2] },
          [channel.port2],
        );
      });
    const ticket = transfer;
    setTimeout(() => {
      if (transfer === ticket) transfer = Promise.resolve({ error: '接收已过期，请重新选择。' });
    }, 60000);
    return;
  }
  if (!location.hash.startsWith('#clip?')) return;
  pending = parseClip(location.hash);
  history.replaceState(history.state, '', location.pathname + location.search);
}
export function takeClip() {
  const current = pending;
  pending = undefined;
  return current;
}
