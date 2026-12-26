import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { parseClip } from '../apps/web/incoming-clip';

const source = readFileSync('apps/clipper/popup.js', 'utf8');
async function popup(
  mode: string,
  origin = 'https://notebook.example.org',
  url = 'https://source.example.org/post',
) {
  const target = { value: origin },
    status = { textContent: '' },
    button = { disabled: false };
  const form = {
    onsubmit: undefined as unknown as (e: { preventDefault(): void }) => Promise<void>,
  };
  const fields: Record<string, unknown> = {
    '#target': target,
    '#mode': { value: mode },
    '[role=status]': status,
    form,
    button,
    'article,main': { innerText: '正文内容' },
  };
  const set = vi.fn(),
    create = vi.fn(),
    close = vi.fn();
  const window = { close, getSelection: () => ({ toString: () => '已选文字' }) };
  const images = [
    { src: 'javascript:invalid' },
    { src: 'https://user@example.org/private' },
    { src: 'https://example.org/1.png' },
    { src: 'https://example.org/1.png' },
    { currentSrc: 'https://example.org/2.png' },
  ];
  const chrome = {
    storage: { local: { get: async () => ({}), set } },
    tabs: { query: async () => [{ id: 9, title: '本周记录', url }], create },
    scripting: {
      executeScript: async ({
        func,
        args,
        target,
      }: {
        func: (kind: string) => string;
        args: string[];
        target: { tabId: number };
      }) => {
        expect(target.tabId).toBe(9);
        return [{ result: func(args[0]) }];
      },
    },
  };
  runInNewContext(source, {
    chrome,
    window,
    URL,
    URLSearchParams,
    document: { querySelector: (name: string) => fields[name], images },
    location: { href: url },
  });
  const submit = () => form.onsubmit({ preventDefault() {} });
  await Promise.all([submit(), submit()]);
  return { create, set, status, close, button };
}
it.each([
  ['page', '正文内容'],
  ['text', '已选文字'],
  ['url', 'https://source.example.org/post'],
  ['images', 'https://example.org/1.png\n\nhttps://example.org/2.png'],
])('hands %s to a single local preview without persisting clipped text', async (mode, markdown) => {
  const { create, close, set } = await popup(mode);
  expect(create).toHaveBeenCalledOnce();
  expect(set).toHaveBeenCalledWith({ target: 'https://notebook.example.org' });
  expect(close).toHaveBeenCalledOnce();
  const location = new URL(create.mock.calls[0][0].url);
  expect(location.origin).toBe('https://notebook.example.org');
  expect(location.search).toBe('');
  expect(parseClip(location.hash)).toEqual({
    sourceUrl: 'https://source.example.org/post',
    title: '本周记录',
    markdown,
  });
});
it.each([
  ['http://example.org', 'https://source.example.org'],
  ['https://notebook.example.org', 'https://user@example.org/private'],
  ['https://notebook.example.org', 'chrome://settings/'],
])('rejects invalid handoffs without retaining a draft', async (origin, url) => {
  const { create, set, status, button } = await popup('page', origin, url);
  expect(create).not.toHaveBeenCalled();
  expect(set).not.toHaveBeenCalled();
  expect(button.disabled).toBe(false);
  expect(status.textContent).toMatch(/剪藏|HTTPS/);
});
