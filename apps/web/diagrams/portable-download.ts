import { withPortablePreviews } from './portable-previews';
import { api } from '../api';
import type { PortableSelection } from '../../../shared/portable-delivery-contracts';
export function downloadPortableDocument(noteId: string) {
  return downloadPortableSelection({ kind: 'single', noteId });
}
export function downloadPortableFolder(path: string) {
  return downloadPortableSelection({ kind: 'folder', path });
}
/** Download the frozen delivery named by the server; Markdown and archives retain their real formats. */
async function downloadPortableSelection(selection: PortableSelection) {
  const requestId = crypto.randomUUID();
  const result = await withPortablePreviews(() =>
    api<{
      fileName: string;
      downloadUrl: string;
      kind: 'markdown' | 'archive';
      mime: string;
    }>('/api/portable-deliveries', 'POST', {
      selection,
      requestId,
    }, { timeoutMs: 180000 }),
  );
  const response = await fetch(result.downloadUrl, {
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.timeout(180000),
  });
  if (!response.ok) throw Error('便携导出文件未能下载，请重试');
  const { downloadBlob } = await import('../whiteboards/download');
  downloadBlob(await response.blob(), result.fileName);
}
