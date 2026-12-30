// Shared by the extension service worker, panel and plain JS tests.
export function siteAddress(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    !(
      url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
    )
  )
    throw Error('请在已登录的 HTTPS DooKnow 主页上连接');
  return url.origin;
}
export function sourceAddress(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw Error('当前页面不支持取材');
  url.search = '';
  url.hash = '';
  return url.href.length <= 2048 ? url.href : url.origin;
}
export function clipText(title, text, where = '') {
  const trimmed = text.trim();
  if (!trimmed) throw Error('没有读取到正文，请先选中文字，或粘贴一段材料。');
  if (trimmed.length > 24000) throw Error('超过 24,000 字，请缩小选段后重试。');
  return {
    title: (title.trim() || '网页摘录').slice(0, 180),
    text: trimmed,
    location: where.slice(0, 220),
  };
}
export function cropBox(a, b, width, height) {
  const bound = (n, max) => Math.max(0, Math.min(Math.round(n), max));
  const x = bound(Math.min(a.x, b.x), width),
    y = bound(Math.min(a.y, b.y), height);
  const w = bound(Math.max(a.x, b.x), width) - x,
    h = bound(Math.max(a.y, b.y), height) - y;
  return w > 2 && h > 2 ? { x, y, w, h } : null;
}
export function buildInput(materials, question, model, scope, library, conversation) {
  if (!question.trim() || !model) throw Error('请填写问题并选择模型。');
  if (!materials.length && !library) throw Error('请先添加资料，或勾选检索知识库。');
  if (materials.length > 8 || materials.reduce((n, m) => n + m.text.length, 0) > 24000)
    throw Error('本轮最多 8 份材料、24,000 字，请移除部分内容。');
  return {
    job: 'ask',
    model,
    scope: library ? 'library' : 'none',
    question: question.trim(),
    materials,
    includeMemory: false,
    includeTasks: false,
    includeHistory: !!conversation,
    temporary: false,
    conversation,
    expectedScope: scope,
  };
}
