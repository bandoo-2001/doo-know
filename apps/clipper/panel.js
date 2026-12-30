import { present, applyPanelTheme } from './present.js';
import { siteAddress, sourceAddress, clipText, cropBox, buildInput } from './materials.js';

const $ = (id) => document.getElementById(id);
const node = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });
const main = document.querySelector('main');
const systemTheme = matchMedia('(prefers-color-scheme:dark)');
let connectedTheme;
function setPalette() {
  const choice = $('palette').value;
  const theme =
    choice === 'auto' ? (connectedTheme ?? (systemTheme.matches ? 'dark' : 'light')) : choice;
  document.documentElement.dataset.theme = theme;
  applyPanelTheme(document.documentElement, theme);
}
$('palette').value = ['dark', 'light'].includes(localStorage.getItem('chat-theme'))
  ? localStorage.getItem('chat-theme')
  : 'auto';
$('palette').onchange = () => {
  localStorage.setItem('chat-theme', $('palette').value);
  setPalette();
};
systemTheme.addEventListener('change', setPalette);
setPalette();
$('pick').onclick = () => {
  $('attachmentTools').open = true;
  $('attachmentTools').scrollIntoView({ block: 'nearest' });
};
const win = (await chrome.windows.getCurrent()).id;
const inbox = 'clip-' + win;
let connection,
  preview,
  conversation,
  busy = false,
  shot,
  anchor,
  region;
let materials = [];
let receiving;
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (
    !receiving ||
    msg?.type !== 'dooknow.delta' ||
    sender.id !== chrome.runtime.id ||
    sender.tab?.id !== connection?.tabId ||
    sender.documentId !== connection?.documentId ||
    msg.id !== receiving.id ||
    typeof msg.delta !== 'string'
  )
    return;
  receiving.text = (receiving.text + msg.delta).slice(0, 48000);
  receiving.out.textContent = receiving.text;
  main.scrollTop = main.scrollHeight;
  reply(true);
});
function inform(text = '') {
  $('status').textContent = text;
}
function update() {
  document.body.classList.toggle('has-answers', !!conversation);
  $('compose').hidden = !!preview;
  $('actions').hidden = !preview;
  $('review').hidden = !preview;
  $('connection').open = !connection;
  $('state').textContent = connection ? '已连接 · ' + connection.origin : '连接 DooKnow';
  $('disconnect').hidden = !connection;
  $('connect').hidden = !!connection;
  for (const el of document.querySelectorAll('button,input,textarea,select')) {
    el.disabled = busy || (!!preview && !el.closest('#actions,#review') && el.id !== 'disconnect');
  }
  $('useCrop').disabled = busy || !!preview || !region;
  $('preview').disabled = busy || !connection || !$('model').value || !!shot;
  $('full').disabled = busy || !connection;
  $('topics').disabled = $('resume').disabled = busy || !connection || !!preview;
  $('cancelAnswer').hidden = !receiving;
  $('cancelAnswer').disabled = !receiving;
  const keep = selected();
  $('send').disabled =
    busy ||
    !preview?.sources.some(
      (s) => keep.includes(s.index) && !['memory', 'history'].includes(s.kind),
    );
  if (preview?.tokenParts) {
    const { base, sources } = preview.tokenParts,
      rates = preview.pricing;
    const units = preview.tokenParts.units;
    const n = units
      ? Math.ceil(
          preview.sources.reduce(
            (a, s, i) => a + (keep.includes(s.index) ? units.sources[i] : 0),
            units.bases[0] + Math.max(0, keep.length - 1),
          ) / 2,
        )
      : preview.sources.reduce(
          (sum, s, i) => sum + (keep.includes(s.index) ? sources[i] : 0),
          base,
        );
    $('cost').textContent =
      '约 ' +
      n.toLocaleString('zh-CN') +
      ' 输入 Token · ' +
      (rates?.inputPrice && rates?.outputPrice
        ? '输入约 ¥' +
          ((n * rates.inputPrice) / 1e6).toFixed(5) +
          ' · 预留约 ¥' +
          (((2 * n + 128) * rates.inputPrice + 4096 * rates.outputPrice) / 1e6).toFixed(5)
        : preview.local
          ? '本机模型'
          : '单价不完整，费用未知');
  }
}
async function run(fn) {
  if (busy) return;
  busy = true;
  inform();
  update();
  try {
    await fn();
  } catch (e) {
    inform(e.message || '请重新连接知识库。');
  } finally {
    busy = false;
    update();
    if (!preview) void incoming();
  }
}
function button(id, fn) {
  $(id).onclick = () => run(fn);
}
async function current() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: win });
  if (!tab?.id || !tab.url) throw Error('请在目标网页点击一次工具栏中的 DooKnow 图标授权。');
  sourceAddress(tab.url);
  return tab;
}
// Runs only in the isolated world of the exact, explicitly connected document.
// The session cookie and CSRF token never leave this tab. No arbitrary request API.
async function requestInTab(origin, action, body, expected) {
  if (location.origin !== origin || location.pathname !== '/' || window.top !== window)
    return { error: '请在已登录的 DooKnow 首页连接。' };
  async function get(path) {
    const res = await fetch(path, {
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
    if (!res.ok) throw Error('请登录支持侧栏的 DooKnow 后重新连接。');
    return res.json();
  }
  try {
    const info = await get('/api/ai/companion');
    if (info.protocol !== 1 || !info.scope || !Array.isArray(info.options))
      throw Error('DooKnow 版本不支持侧栏。');
    if (action === 'connect') return { data: info, theme: document.documentElement.dataset.theme };
    if (info.scope !== expected) throw Error('账号、登录会话或知识库已变化，请断开后重新连接。');
    if (action === 'topics') {
      const [topics, threads] = await Promise.all([
        get('/api/ai/topics'),
        get('/api/ai/conversations'),
      ]);
      return {
        data: {
          topics: topics.map((t) => ({ id: t.id, path: t.path })),
          threads: threads.map((t) => ({ id: t.id, title: t.title })),
        },
      };
    }
    if (action === 'resume' && /^[a-f0-9-]{36}$/.test(body.id)) {
      const page = await get('/api/ai/conversations/' + body.id);
      if (page.turns.some((t) => t.project)) throw Error('项目会话请在主站打开');
      return {
        data: page.turns.slice(-4).map((t) => ({ question: t.question, answer: t.answer })),
      };
    }
    if (action === 'cancel') {
      globalThis.__dooAssistantCalls?.get(body.id)?.abort();
      return { data: true };
    }
    const path =
      action === 'preview' ? '/api/ai/preview' : action === 'send' ? '/api/ai/answer' : '';
    const { token } = await get('/api/security/csrf');
    async function write(url, payload) {
      const response = await fetch(url, {
        method: 'PUT',
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-csrf-token': token },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw Error('写入未确认，请回到 DooKnow 核对版本和结果。');
      return response.json();
    }
    if (action === 'later') {
      const url = new URL(body.source);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.search ||
        url.hash ||
        url.username ||
        url.password
      )
        throw Error('链接不可用');
      const { scope, version, data } = await get('/api/studio');
      if (data.reading.some((r) => r.source === url.href)) return { data: '阅读列表已有此链接。' };
      const entry = {
        id: crypto.randomUUID(),
        source: url.href,
        name: body.title.slice(0, 120),
        progress: 0,
        quotes: [],
      };
      if ((await get('/api/ai/companion')).scope !== expected) throw Error('账号已变更。');
      await write('/api/studio', {
        scope,
        version,
        changes: [{ collection: 'reading', put: [entry] }],
      });
      return { data: '已加入稍后读。' };
    }
    if (
      (action === 'topicPreview' || action === 'append') &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(body.id)
    ) {
      const addr = '/api/notes/' + body.id;
      const topic = await get(addr);
      if (topic.documentType && topic.documentType !== 'markdown')
        throw Error('请选择 Markdown 笔记');
      if (action === 'topicPreview')
        return {
          data: {
            version: topic.modifiedAt,
            path: topic.relativePath,
            last: topic.content.slice(-140),
          },
        };
      if (topic.modifiedAt !== body.version || (await get('/api/ai/companion')).scope !== expected)
        throw Error('专题或账号已变化。');
      const result = await write(addr, {
        requestId: body.request,
        content: topic.content + '\n\n' + body.text + '\n',
        expectedModifiedAt: topic.modifiedAt,
      });
      if (result.kind === 'accepted') return { data: '专题更新已提交，请在主站核对结果。' };
      return { data: '已追加到专题。' };
    }
    if (!path) throw Error('请核对操作');
    const ctrl = new AbortController();
    if (action === 'send') {
      globalThis.__dooAssistantCalls ??= new Map();
      globalThis.__dooAssistantCalls.set(body.id, ctrl);
    }
    const res = await fetch(path, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(146000)]),
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'x-csrf-token': token },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { error: (await res.json()).error || '请求失败，请重新预览' };
    if (action === 'preview') return { data: await res.json() };
    const reader = res.body.getReader(),
      decode = new TextDecoder();
    let buffer = '',
      last;
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decode.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = done ? '' : lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const part = JSON.parse(line);
        if (part.error || part.done) last = part;
        if (part.delta)
          void chrome.runtime
            .sendMessage({ type: 'dooknow.delta', id: body.id, delta: part.delta })
            .catch(() => {});
      }
      if (done) break;
    }
    if (!last) throw Error('回答中断，请检查会话历史。');
    if (last.error) return { error: last.error };
    if (!last.done || !last.conversation) throw Error('回答中断，请检查会话历史。');
    return { data: last };
  } catch (e) {
    return {
      error: e.name === 'AbortError' ? '已停止生成。' : '请核对连接和会话记录。' + e.message,
    };
  } finally {
    if (action === 'send') globalThis.__dooAssistantCalls?.delete(body.id);
  }
}
async function call(action, body = null) {
  const c = connection;
  const [reply] = await chrome.scripting.executeScript({
    target: { tabId: c.tabId, documentIds: [c.documentId] },
    func: requestInTab,
    args: [c.origin, action, body, c.scope],
  });
  if (connection !== c || !reply?.result) throw Error('已断开，请重新连接。');
  if (reply.result.error) throw Error(String(reply.result.error));
  return reply.result.data;
}
function clear() {
  conversation = undefined;
  $('attachmentTools').open = true;
  dismiss();
  $('cost').textContent = '';
  materials = [];
  closeCrop();
  renderBasket();
  $('chat').replaceChildren();
  $('refs').replaceChildren();
  $('question').value = $('manual').value = '';
  $('library').checked = false;
  $('topic').value = '';
  $('recent').value = '';
}
function disconnect() {
  connection = undefined;
  connectedTheme = undefined;
  setPalette();
  clear();
  $('topic').replaceChildren(new Option('不带专题', ''));
  $('recent').replaceChildren(new Option('新对话', ''));
  $('model').replaceChildren(new Option('请先连接', ''));
  update();
}
button('disconnect', disconnect);
$('cancelAnswer').onclick = async () => {
  const id = receiving?.id;
  if (!id) return;
  $('cancelAnswer').disabled = true;
  try {
    await call('cancel', { id });
  } catch (e) {
    inform(e.message);
  }
};
button('topics', async () => {
  if (!connection) throw Error('请先连接已登录的标签页');
  const { topics, threads } = await call('topics');
  $('topic').replaceChildren(
    new Option('不带专题', ''),
    ...topics.map((v) => new Option(v.path, v.id)),
  );
  $('recent').replaceChildren(
    new Option('新对话', ''),
    ...threads.map((v) => new Option(v.title, v.id)),
  );
  $('recent').value = conversation || '';
  inform('已读取 ' + topics.length + ' 个关联专题、' + threads.length + ' 个最近会话。');
});
button('resume', async () => {
  const id = $('recent').value;
  if (!id) {
    if (confirm('开始新对话并清空当前材料？')) clear();
    return;
  }
  if (!confirm('切换会话并清空当前材料、问题和专题选择？')) return;
  const items = await call('resume', { id });
  clear();
  conversation = id;
  $('attachmentTools').open = false;
  $('recent').value = id;
  for (const item of items) {
    const card = node('article');
    card.append(node('b', item.question), present(item.answer));
    $('chat').append(card);
  }
  $('libraryOptions').open = false;
  inform('已打开最近 ' + items.length + ' 轮，旧附件需重新选择。');
  main.scrollTop = main.scrollHeight;
});
for (const [id, prompt] of Object.entries({
  explain: '请结合选中的内容，分步讲解原理，举一个例子，用表格或公式说明容易混淆的地方。',
  compare: '请逐项对照所选资料，整理共识、分歧和各自的前提，标明引用。',
  quiz: '请根据所选资料出一道自测题，先不要透露答案。',
})) {
  button(id, () => {
    const value = [$('question').value.trim(), prompt].filter(Boolean).join('\n');
    if (value.length > 4000) throw Error('问题过长，请先缩短内容。');
    $('question').value = value;
  });
}
button('new', () => {
  if (confirm('清空侧栏的材料与草稿，开始新对话？已保存的会话仍保留。')) clear();
});
button('connect', async () => {
  const tab = await current();
  const origin = siteAddress(tab.url);
  if (
    !confirm('连接此 DooKnow 站点？请核对你的实例地址。仅本侧栏有效，关闭连接页后失效。 ' + origin)
  )
    return;
  const [reply] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: requestInTab,
    args: [origin, 'connect', null, null],
  });
  const info = reply?.result?.data;
  if (!info || !reply.documentId)
    throw Error(reply?.result?.error || '请先打开 DooKnow 主页并登录');
  connection = { origin, tabId: tab.id, documentId: reply.documentId, scope: info.scope };
  connectedTheme = ['light', 'dark'].includes(reply.result.theme) ? reply.result.theme : undefined;
  setPalette();
  $('model').replaceChildren(
    ...info.options.map((m) => new Option(m.label, m.value, false, m.value === info.preferred)),
  );
  renderBasket();
  await chrome.storage.local.set({ target: origin });
  inform(
    info.options.length
      ? '已连接。切换网页后可用右键菜单添加选段。'
      : '请在 AI 设置中启用模型，再重新连接。',
  );
});
chrome.tabs.onRemoved.addListener((id) => {
  if (id === connection?.tabId) disconnect();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (id === connection?.tabId && change.status === 'loading') disconnect();
});
button('full', async () => {
  const url =
    connection.origin +
    '/?view=apps&app=assistant' +
    (conversation ? '#assistant-thread=' + encodeURIComponent(conversation) : '');
  await chrome.tabs.create({ url });
});
button('legacy', () => {
  $('old').hidden = !$('old').hidden;
  main.scrollTop = 0;
});
function renderBasket() {
  $('basket').replaceChildren();
  if (materials.length) $('basket').append(node('h2', '本轮材料 · ' + materials.length));
  for (const item of materials) {
    const box = node('details');
    box.append(
      node('summary', item.title + ' · ' + (item.image ? '图片' : item.text.length + ' 字')),
      node('small', item.location),
      node('p', item.text),
    );
    if (item.image) box.append(image(item.image));
    const remove = node('button', '移除材料');
    remove.onclick = () => {
      if (!busy && !preview) {
        materials = materials.filter((x) => x !== item);
        renderBasket();
      }
    };
    const later = node('button', '稍后读');
    later.onclick = () =>
      run(async () => {
        const source = sourceAddress(item.location);
        if (confirm('将标题和原链接加入阅读中心？\n' + source))
          inform(await call('later', { source, title: item.title }));
      });
    if (connection && /^https?:\/\//.test(item.location || '')) box.append(later);
    if (connection && !item.image) {
      const add = node('button', '加入专题');
      add.onclick = () =>
        run(async () => {
          const id = $('topic').value;
          if (!id) {
            $('libraryOptions').open = true;
            throw Error('请先读取并选择已关联的专题。');
          }
          const prev = await call('topicPreview', { id });
          const clean = (v) => v.replace(/[\r\n]+/g, ' ');
          const text = [
            '### 网页摘录 · ' + new Date().toLocaleDateString(),
            '> ' + clean(item.title),
            item.location ? '> ' + clean(item.location) : '',
            ...item.text.split(/\r?\n/).map((s) => '> ' + s),
          ].join('\n');
          if (
            confirm('追加至 ' + prev.path + '？\n原文末尾\n' + prev.last + '\n\n准备追加\n' + text)
          )
            inform(
              await call('append', {
                id,
                version: prev.version,
                text,
                request: crypto.randomUUID(),
              }),
            );
        });
      box.append(add);
    }
    box.append(remove);
    $('basket').append(box);
  }
}
function image(data) {
  const img = node('img');
  img.alt = '确认发送的图片区域';
  img.src = 'data:image/png;base64,' + data;
  return img;
}
function append(item) {
  if (materials.length >= 8) throw Error('最多添加 8 份材料。');
  if (
    materials.some(
      (m) => m.text === item.text && m.image === item.image && m.location === item.location,
    )
  )
    throw Error('相同内容已经添加。');
  materials.push(item);
  renderBasket();
  inform('已添加材料，尚未发送。');
}
button('add', () => {
  append(clipText('手动摘录', $('manual').value));
  $('manual').value = '';
});
async function incoming() {
  if (busy || preview) return;
  const msg = (await chrome.storage.session.get(inbox))[inbox];
  if (!msg || busy || preview) return;
  await chrome.storage.session.remove(inbox);
  if (msg.error) inform(msg.error);
  else
    try {
      append(msg.material);
    } catch (e) {
      inform(e.message);
    }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[inbox]?.newValue) void incoming();
});
async function read(mode) {
  const tab = await current();
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    args: [mode],
    func: (kind) => {
      const media = [...document.querySelectorAll('video,audio')];
      const video = media.find((v) => !v.paused && !v.ended) || media[0];
      const captions =
        kind === 'video' && video
          ? [...video.textTracks]
              .flatMap((track) =>
                ['subtitles', 'captions'].includes(track.kind)
                  ? Array.from(track.activeCues || []).map((cue) => cue.text || '')
                  : [],
              )
              .join(' ')
              .slice(0, 3000)
          : '';
      const text =
        kind === 'page'
          ? (document.querySelector('article,main') || document.body).innerText
          : kind === 'selection'
            ? getSelection()?.toString()
            : '';
      return {
        href: location.href,
        title: document.title,
        text: text?.slice(0, 24001),
        captions,
        seconds: kind === 'video' && video ? Math.floor(video.currentTime) : null,
      };
    },
  });
  if (result.href !== tab.url) throw Error('页面已变化，请重新取材。');
  const where = sourceAddress(result.href);
  if (mode === 'video') {
    if (!Number.isFinite(result.seconds)) throw Error('未找到可读取位置的播放器，请手动摘录。');
    const at = [
      Math.floor(result.seconds / 3600),
      Math.floor(result.seconds / 60) % 60,
      result.seconds % 60,
    ]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
    const note = prompt(
      '当前时间 ' +
        at +
        (result.captions ? '，请核对当前字幕。' : '，未读到可用字幕，请补充笔记。') +
        '不会上传音视频。',
      result.captions,
    );
    if (note) append(clipText(result.title, at + ' · ' + note, where));
  } else append(clipText(result.title, result.text || '', where));
}
for (const mode of ['page', 'selection', 'video']) button(mode, () => read(mode));
const canvas = $('canvas'),
  ctx = canvas.getContext('2d');
function closeCrop() {
  if (shot) shot.bitmap.close();
  shot = region = anchor = undefined;
  canvas.width = canvas.height = 0;
  $('crop').hidden = true;
}
button('screen', async () => {
  closeCrop();
  const tab = await current();
  const data = await chrome.tabs.captureVisibleTab(win, { format: 'png' });
  const check = await current();
  if (tab.id !== check.id || tab.url !== check.url) throw Error('页面已变化，请重新截图。');
  const img = new Image();
  img.src = data;
  await img.decode();
  const bitmap = await createImageBitmap(img);
  shot = { bitmap, title: tab.title || '网页截图', location: sourceAddress(tab.url) };
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  ctx.drawImage(bitmap, 0, 0);
  $('crop').hidden = false;
  canvas.scrollIntoView({ block: 'nearest' });
});
function point(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) * canvas.width) / r.width,
    y: ((e.clientY - r.top) * canvas.height) / r.height,
  };
}
canvas.onpointerdown = (e) => {
  if (!shot) return;
  anchor = point(e);
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
  if (!anchor || !shot) return;
  region = cropBox(anchor, point(e), canvas.width, canvas.height);
  ctx.drawImage(shot.bitmap, 0, 0);
  if (region) {
    const { x, y, w, h } = region;
    ctx.strokeStyle = '#3182fb';
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, w, h);
  }
  update();
};
canvas.onpointerup = (e) => {
  canvas.onpointermove(e);
  anchor = undefined;
};
canvas.onpointercancel = () => {
  anchor = undefined;
};
button('cancelCrop', closeCrop);
button('useCrop', () => {
  const { x, y, w, h } = region;
  const out = document.createElement('canvas'),
    scale = Math.min(1, 1536 / Math.max(w, h));
  out.width = Math.max(1, Math.round(w * scale));
  out.height = Math.max(1, Math.round(h * scale));
  out.getContext('2d').drawImage(shot.bitmap, x, y, w, h, 0, 0, out.width, out.height);
  const data = out.toDataURL('image/png').split(',')[1];
  if (data.length > 2800000) throw Error('截图过大，请缩小选区。');
  append({ ...clipText(shot.title, '网页截图选区', shot.location), image: data });
  closeCrop();
});
function selected() {
  return Array.from($('refs').querySelectorAll('input:checked'), (el) => Number(el.value));
}
button('preview', async () => {
  const req = buildInput(
    materials,
    $('question').value,
    $('model').value,
    connection.scope,
    $('library').checked || !!$('topic').value,
    conversation,
  );
  if ($('topic').value) {
    req.scope = 'picked';
    req.noteIds = [$('topic').value];
  }
  const data = await call('preview', req);
  $('refs').replaceChildren();
  for (const ref of data.sources) {
    const check = Object.assign(node('input'), {
      type: 'checkbox',
      value: String(ref.index),
      checked: true,
      onchange: update,
    });
    const label = node('label');
    label.append(check, node('b', '[' + ref.index + '] ' + ref.title));
    const detail = node('details');
    detail.append(node('summary', '查看内容 · ' + ref.text.length + ' 字'), node('p', ref.text));
    if (ref.location) detail.append(node('small', ref.location));
    if (ref.image) detail.append(image(ref.image));
    $('refs').append(label, detail);
  }
  $('destination').textContent = (data.local ? '本机 · ' : '远端 · ') + data.destination;
  $('questionText').textContent = data.question;
  $('notice').textContent = '本轮保存到 DooKnow 会话历史。' + data.warning;
  preview = data;
  update();
  $('review').scrollIntoView();
});
function dismiss() {
  preview = undefined;
  $('refs').replaceChildren();
  $('destination').textContent = $('questionText').textContent = $('notice').textContent = '';
}
button('back', dismiss);
button('send', async () => {
  const target = preview;
  const indices = selected();
  inform('正在生成回答…');
  try {
    const out = node('article', '正在生成…');
    $('chat').append(out);
    receiving = { id: target.id, out, text: '' };
    $('review').hidden = true;
    $('actions').hidden = true;
    $('cancelAnswer').disabled = false;
    $('cancelAnswer').hidden = false;
    main.scrollTop = main.scrollHeight;
    const { done, conversation: id } = await call('send', { id: target.id, selected: indices });
    conversation = id;
    $('attachmentTools').open = false;
    const card = node('article');
    card.append(node('b', done.question), present(done.answer));
    for (const ref of target.sources.filter(
      (r) => indices.includes(r.index) && done.citations.includes(r.index),
    )) {
      const detail = node('details');
      detail.append(node('summary', '[' + ref.index + '] ' + ref.title), node('p', ref.text));
      if (ref.image) detail.append(image(ref.image));
      if (/^https?:\/\//.test(ref.location || '')) {
        const open = node('button', '返回原网页');
        open.onclick = () => chrome.tabs.create({ url: sourceAddress(ref.location) });
        detail.append(open);
      }
      card.append(detail);
    }
    if (done.warning) card.append(node('small', done.warning));
    $('chat').append(card);
    inform('');
    $('question').value = '';
    materials = materials.filter((_, i) =>
      indices.includes(target.sources.filter((r) => r.kind === 'material')[i]?.index),
    );
    renderBasket();
  } finally {
    receiving?.out.remove();
    receiving = undefined;
    dismiss();
    main.scrollTop = main.scrollHeight;
  }
});
update();
await incoming();
