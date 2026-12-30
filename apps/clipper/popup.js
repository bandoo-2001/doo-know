const input = document.querySelector('#target');
const submit = document.querySelector('button');
chrome.storage.local.get('target').then(({ target }) => {
  if (!input.value) input.value = target || '';
});
document.querySelector('form').onsubmit = async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  try {
    const dest = new URL(input.value);
    if (
      (dest.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(dest.hostname)) ||
      !/^https?:$/.test(dest.protocol) ||
      dest.username ||
      dest.password
    )
      throw Error('请使用 HTTPS 站点或本机开发地址');
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !/^https?:\/\//.test(tab.url)) throw Error('当前页面不支持剪藏');
    const source = new URL(tab.url);
    if (source.username || source.password || source.href.length > 4096)
      throw Error('网页地址含账号信息或超过长度限制，无法剪藏');
    const mode = document.querySelector('#mode').value;
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [mode],
      func: (kind) => {
        if (kind === 'text') return window.getSelection()?.toString();
        if (kind === 'images')
          return [
            ...new Set(
              Array.from(document.images, (i) => i.currentSrc || i.src).filter((url) => {
                try {
                  const image = new URL(url);
                  return /^https?:$/.test(image.protocol) && !image.username && !image.password;
                } catch {
                  return false;
                }
              }),
            ),
          ]
            .slice(0, 20)
            .join('\n\n');
        if (kind === 'url') return location.href;
        return (document.querySelector('article,main') || document.body).innerText;
      },
    });
    if (!result?.trim()) throw Error('没有可剪藏的内容，请检查选区或图片');
    if (result.length > 60000) throw Error('内容超过 6 万字符，请选择部分正文');
    const fragment = new URLSearchParams({
      title: (tab.title || source.hostname).slice(0, 200),
      url: source.href,
      text: result,
    });
    await chrome.storage.local.set({ target: dest.origin });
    await chrome.tabs.create({ url: dest.origin + '/#clip?' + fragment });
    if (window.self === window.top) window.close();
    else document.querySelector('[role=status]').textContent='已打开剪藏预览页。';
  } catch (e) {
    document.querySelector('[role=status]').textContent = e.message;
    submit.disabled = false;
  }
};
