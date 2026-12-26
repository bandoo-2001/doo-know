import { Unzip, UnzipInflate, strFromU8 } from 'fflate';
// Read text only. Never attach author-provided markup, scripts or network resources to the page.
function parse(raw: string) {
  if (/<!ENTITY/i.test(raw)) throw Error('不支持自定义 XML 实体');
  const xml = new DOMParser().parseFromString(raw, 'application/xml');
  if (xml.querySelector('parsererror')) throw Error('电子书 XML 格式无法识别');
  return xml;
}
export async function readBook(file: File) {
  if (file.size > 32000000) throw Error('请选择 32 MB 以内的 EPUB');
  const parts = new Map<string, string>();
  let total = 0,
    count = 0;
  const zip = new Unzip((item) => {
    if (++count > 4000) throw Error('文件条目过多');
    if (!/\.(x?html?|opf|xml)$/i.test(item.name)) return;
    const chunks: Uint8Array[] = [];
    item.ondata = (e, bytes, final) => {
      if (e) throw e;
      total += bytes.length;
      if (total > 24000000) throw Error('电子书正文过大');
      chunks.push(bytes);
      if (final) {
        const raw = new Uint8Array(chunks.reduce((n, b) => n + b.length, 0));
        let pos = 0;
        for (const b of chunks) {
          raw.set(b, pos);
          pos += b.length;
        }
        parts.set(item.name, strFromU8(raw));
      }
    };
    item.start();
  });
  zip.register(UnzipInflate);
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (let i = 0; i < bytes.length; i += 8192)
    zip.push(bytes.subarray(i, i + 8192), i + 8192 >= bytes.length);
  const path = parse(parts.get('META-INF/container.xml') || '')
    .querySelector('rootfile')
    ?.getAttribute('full-path');
  if (!path) throw Error('找不到电子书目录');
  const opf = parse(parts.get(path) || '');
  const manifest = new Map(
    Array.from(opf.querySelectorAll('manifest item'), (e) => [
      e.getAttribute('id'),
      e.getAttribute('href'),
    ]),
  );
  const output: { title: string; text: string }[] = [];
  for (const ref of opf.querySelectorAll('spine itemref')) {
    const href = manifest.get(ref.getAttribute('idref'));
    if (!href) continue;
    const key = decodeURIComponent(new URL(href, 'https://book.invalid/' + path).pathname.slice(1));
    const raw = parts.get(key);
    if (!raw) continue;
    const xml = parse(raw);
    xml.querySelectorAll('script,style,iframe').forEach((e) => e.remove());
    const title =
      xml.querySelector('h1,h2,title')?.textContent?.trim() || '第 ' + (output.length + 1) + ' 节';
    const text =
      Array.from(xml.querySelectorAll('h1,h2,h3,p,li,pre'), (e) => e.textContent?.trim())
        .filter(Boolean)
        .join('\n\n') ||
      xml.querySelector('body')?.textContent ||
      '';
    if (text) output.push({ title, text });
  }
  if (!output.length) throw Error('未找到可读文字章节');
  return output;
}
