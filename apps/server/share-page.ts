import type { SharePage } from '../../shared/share-contracts.js';

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function date(value: string) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
}

// Only renderMarkdown's sanitized output is inserted as markup. The browser
// takes the body from this DOM, so even long notes travel over the wire once.
export function renderSharePage(template: string, page: SharePage, development: boolean) {
  let title = '分享笔记';
  let body: string;
  let state: string;
  if (page.kind === 'ready') {
    const { html, ...metadata } = page;
    state = JSON.stringify(metadata);
    title = page.title;
    const headings = page.headings.filter((h, i) => i !== 0 || h.text !== title);
    const links = headings.map((h) => `<a href="#${escape(h.id)}">${escape(h.text)}</a>`).join('');
    body = `<div class="reader-layout${links ? ' has-toc' : ''}"><article>
      <h1 class="reader-title">${escape(title)}</h1>
      ${page.expiresAt ? `<p class="reader-expiry">有效期至 ${date(page.expiresAt)}</p>` : ''}
      ${page.editUnavailableReason ? `<p class="reader-edit-limitation" role="note">${escape(page.editUnavailableReason)}</p>` : ''}
      <p class="reader-meta">更新于 ${date(page.updatedAt)}</p>
      ${links ? `<details class="reader-mobile-toc"><summary>本文目录 <span>${headings.length} 个章节</span></summary><nav aria-label="本文目录">${links}</nav></details>` : ''}
      <div class="markdown">${html}</div>
      ${page.nextCursor ? '<noscript>请启用 JavaScript 继续阅读下一片段。</noscript>' : ''}
      </article>${links ? `<nav class="reader-toc" aria-label="本文目录"><b>本文目录</b>${links}</nav>` : ''}</div>`;
  } else {
    state = JSON.stringify(page);
    if (page.kind === 'preparing') {
      body =
        '<div class="reader-loading" role="status">正在读取分享笔记…<noscript>请稍后刷新页面。</noscript></div>';
    } else {
      const missing = page.kind === 'missing';
      title = missing ? '分享不存在或已取消' : '暂时无法读取分享笔记';
      body = `<div class="share-error" role="alert"><h1>${title}</h1><p>${missing ? '请向笔记主人获取有效链接。' : '连接可能暂时中断，请稍后重新加载。'}</p></div>`;
    }
  }
  const reader = `<div id="share-ssr" class="share-page" data-page="${escape(state)}">
    <header class="reader-header"><div class="brand"><strong>DooKnow</strong></div>
    <span>分享笔记</span><span class="read-only">${page.kind === 'ready' && page.canEdit ? '可编辑' : '只读'}</span></header>
    ${body}<footer>由 DooKnow 分享　｜　内容随原笔记保存同步更新</footer></div>`;
  const styles = development
    ? ['style', 'calm', 'share-reader']
        .map((name) => `<link rel="stylesheet" href="/${name}.css?direct">`)
        .join('')
    : '';
  return template
    .replace(/<title>.*?<\/title>/, () => `<title>${escape(title)} · DooKnow 分享</title>${styles}`)
    .replace('<div id="app"></div>', () => reader + '<div id="app"></div>');
}
