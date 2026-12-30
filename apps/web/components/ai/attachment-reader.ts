import { api } from '../../api';
import type { AiMaterial } from '../../../../shared/ai-materials';
export type Page = { heading: string; text: string; cells?: [string, string][] };
export type LocalAttachment = {
  id: string;
  file: File;
  kind: 'picture' | 'pdf' | 'office' | 'text';
  page: number;
  zoom: number;
  rotation: number;
  remote?: string;
  scroll?: number;
  textScroll?: number;
  pages?: Page[];
  issue?: string;
};
export const accepted = '.png,.jpg,.jpeg,.webp,.txt,.md,.markdown,.csv,.pdf,.docx,.xlsx,.pptx';
export function attachment(file: File): LocalAttachment {
  const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
  if (!accepted.split(',').includes(ext) || !file.size) throw Error('文件为空或格式暂不支持');
  const kind = /^\.(png|jpg|jpeg|webp)$/.test(ext)
    ? 'picture'
    : ext === '.pdf'
      ? 'pdf'
      : /^\.(docx|pptx|xlsx)$/.test(ext)
        ? 'office'
        : 'text';
  const limit = { picture: 12, pdf: 32, office: 10, text: 2 }[kind];
  if (file.size > limit * 1024 * 1024) throw Error('该格式最大支持 ' + limit + ' MiB');
  return { id: crypto.randomUUID(), file, kind, page: 1, zoom: 1, rotation: 0 };
}
export async function localText(item: LocalAttachment, signal: AbortSignal): Promise<Page[]> {
  if (item.kind === 'office') {
    const form = new FormData();
    form.append('file', item.file);
    const { segments } = await api<{ segments: Page[] }>('/api/ai/document-text', 'POST', form, {
      signal,
      timeoutMs: 35000,
    });
    return segments;
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await item.file.arrayBuffer());
  if (!text.trim() || text.includes(String.fromCharCode(0))) throw Error('请使用 UTF-8 文本');
  const pages: Page[] = [];
  let start = 0,
    line = 1;
  while (start < text.length) {
    let end = Math.min(text.length, start + 12000);
    if (end < text.length) {
      const stop = text.lastIndexOf('\n', end - 1);
      if (stop > start + 6000) end = stop + 1;
      if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    }
    const body = text.slice(start, end);
    pages.push({ heading: '第 ' + line + ' 行起', text: body });
    line += body.split('\n').length - 1;
    start = end;
  }
  return pages;
}
export type Box = { x: number; y: number; w: number; h: number };
export function box(from: { x: number; y: number }, to: { x: number; y: number }): Box {
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    w: Math.abs(from.x - to.x),
    h: Math.abs(from.y - to.y),
  };
}
export function pictureMaterial(
  canvas: HTMLCanvasElement,
  selection: Box | undefined,
  file: LocalAttachment,
  where: string,
): AiMaterial {
  const { x, y, w, h } = selection || { x: 0, y: 0, w: canvas.width, h: canvas.height };
  if (w < 2 || h < 2) throw Error('请扩大选区');
  const out = document.createElement('canvas');
  let scale = Math.min(1, 1536 / Math.max(w, h));
  let image = '';
  do {
    out.width = Math.max(1, Math.floor(w * scale));
    out.height = Math.max(1, Math.floor(h * scale));
    out.getContext('2d')!.drawImage(canvas, x, y, w, h, 0, 0, out.width, out.height);
    image = out.toDataURL('image/png').split(',')[1];
    scale *= 0.75;
  } while (image.length > 2800000 && scale > 0.2);
  const label = where + (selection ? ' · 选区 ' + [x, y, w, h].join(',') : ' · 整图');
  return { title: file.file.name.slice(0, 180), location: label.slice(0, 220), text: label, image };
}
