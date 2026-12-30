import { sourceAddress, clipText } from './materials.js';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'ask',
      title: '选中文字问 DooKnow',
      contexts: ['selection'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    });
  });
});
chrome.action.onClicked.addListener((tab) => chrome.sidePanel.open({ windowId: tab.windowId }));
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'ask' || !tab || info.editable || !info.selectionText) return;
  const windowId = tab.windowId;
  const open = chrome.sidePanel.open({ windowId });
  let msg;
  try {
    const where = sourceAddress(info.frameUrl || info.pageUrl);
    msg = { material: clipText(tab.title || '选中文字', info.selectionText, where) };
  } catch (e) {
    msg = { error: e.message };
  }
  // Session-only queue covers both an already open panel and its first load.
  const key = 'clip-' + windowId;
  void open.then(() => chrome.storage.session.set({ [key]: msg }));
});
chrome.windows.onRemoved.addListener((id) => chrome.storage.session.remove('clip-' + id));
