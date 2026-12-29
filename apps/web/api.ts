import { PASSWORD_POLICY_MESSAGE } from '../../shared/password-policy';

// Capture before client-side navigation replaces the query string.
export const inDesk = typeof window !== 'undefined' && window.self !== window.top &&
  new URLSearchParams(window.location.search).get('workspace') === '1';
const deskHeaders: Record<string,string> = inDesk ? {'x-dooknow-workspace':'1'} : {};
let csrfToken = '';
export class ApiError extends Error {
  constructor(
    public status: number,
    public data: Record<string, unknown>,
  ) {
    super(
      String(
        data.code === 'PASSWORD_TOO_SHORT'
          ? PASSWORD_POLICY_MESSAGE
          : data.code === 'INVALID_USERNAME_OR_PASSWORD'
            ? '用户名或密码不正确，请核对后重试'
            : typeof data.error === 'object' && data.error
              ? (data.error as any).message || (data.error as any).code
              : data.error || (typeof data.message === 'string' && data.message) || '请求失败',
      ),
    );
  }
}
export async function refreshCsrf() {
  const r = await fetch('/api/security/csrf', {
    headers: deskHeaders,
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new ApiError(r.status, await r.json());
  csrfToken = (await r.json()).token;
}
export async function api<T = any>(
  url: string,
  method = 'GET',
  body?: unknown,
  options: { treeTag?: string; onTreeTag?:(value:string)=>void; studioTables?: string; studioWindow?: boolean; transcriptionOrigin?:string; notifySessionExpired?: boolean; uploadRequestId?: string; timeoutMs?: number; signal?: AbortSignal; ifMatch?: string; readStream?:(stream:ReadableStream<Uint8Array>)=>Promise<T> } = {},
): Promise<T> {
  const headers: Record<string, string> = url.startsWith('/api/auth/') ? { ...deskHeaders } : {};
  if (url === '/api/tree' && method === 'GET' && options.treeTag)
    headers['If-None-Match'] = options.treeTag;
  if (options.studioTables && url === '/api/studio' && method === 'GET')
    headers['x-dooknow-studio-tables'] = options.studioTables;
  if (options.studioWindow && options.studioTables && url === '/api/studio' && method === 'GET')
    headers['x-dooknow-studio-window'] = '1';
  if (options.transcriptionOrigin && url==='/api/studio/transcription') headers['x-confirm-transcription']=options.transcriptionOrigin;
  if (options.ifMatch) headers['If-Match'] = options.ifMatch;
  if (options.uploadRequestId) headers['x-dooknow-upload-id'] = options.uploadRequestId;
  if (method !== 'GET') {
    if (!csrfToken && !url.startsWith('/api/auth/') && !url.startsWith('/api/public/'))
      await refreshCsrf();
    headers['x-csrf-token'] = csrfToken;
    if (body !== undefined && !(body instanceof FormData))
      headers['Content-Type'] = 'application/json';
  }
  const timeout = AbortSignal.timeout(
    Number.isFinite(options.timeoutMs) && options.timeoutMs! > 0
      ? Math.min(options.timeoutMs!, 180000)
      : 15000,
  );
  const r = await fetch(url, {
    method,
    headers,
    cache: 'no-store',
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
  });
  if (r.status === 304 && headers['If-None-Match']) return null as T;
  if (r.ok && url === '/api/tree') options.onTreeTag?.(r.headers.get('etag') || '');
  if (r.ok && r.body && options.readStream) return options.readStream(r.body);
  const data = await r.json().catch(() => {
    throw new ApiError(0, { error: '响应未完成，请重试；保存操作请先核对结果' });
  });
  if (!r.ok) {
    if (r.status === 401 && !url.startsWith('/api/auth/') && options.notifySessionExpired !== false)
      window.dispatchEvent(new Event('dooknow-session-expired'));
    if (r.status === 503 && (data.code === 'SOURCE_UNAVAILABLE' || data.code === 'CONFIGURATION_CONFLICT') && !url.startsWith('/api/public/'))
      window.dispatchEvent(new Event('dooknow-source-unavailable'));
    throw new ApiError(r.status, data);
  }
  return data;
}
export function resetCsrf() {
  csrfToken = '';
}
