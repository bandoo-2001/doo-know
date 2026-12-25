import type { AiVendor, CatalogItem, ModelCatalog } from '../../../shared/ai-contracts.js';
import { fail, KnowledgeError } from '../../../packages/core/knowledge/errors.js';
import { providerHeaders } from './providers.js';
import { describeModel, rank, record } from './model-info.js';

function invalid(): never {
  return fail(502, 'AI_CATALOG_FORMAT', '没有识别到模型列表，请检查接口协议，或手动填写模型 ID。');
}
const tooLarge = (): never =>
  fail(502, 'AI_CATALOG_SIZE', '模型列表过大，请使用服务商提供的精简接口，或手动填写模型。');

async function readJson(response: Response, limit: number) {
  const reader = response.body?.getReader() ?? invalid();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > limit) tooLarge();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) tooLarge();
      parts.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  } catch {
    return invalid();
  }
}

function statusError(status: number): never {
  if (status === 401) fail(400, 'AI_CATALOG_KEY', '服务商拒绝了 API Key，请核对密钥、地址和地域。');
  if (status === 403)
    fail(403, 'AI_CATALOG_PERMISSION', '没有读取模型列表的权限。可检查密钥权限或手动填写模型 ID。');
  if (status === 429) fail(429, 'AI_CATALOG_LIMIT', '服务商暂时限流，请稍后刷新。');
  if (status === 404 || status === 405)
    fail(400, 'AI_CATALOG_MISSING', '此地址未提供模型列表，请检查基础地址，或手动填写模型 ID。');
  fail(
    502,
    'AI_CATALOG_HTTP',
    '获取模型失败（HTTP ' + status + '），请检查地址或手动填写模型 ID。',
  );
}

// Pagination tokens are values, never destinations. Each request stays on the
// exact configured host. No provider errors, untrusted fields or keys go back to the browser.
export async function fetchCatalog(
  provider: AiVendor,
  baseUrl: string,
  local: boolean,
  key: string,
  signal: AbortSignal,
): Promise<ModelCatalog> {
  const headers = { accept: 'application/json', ...providerHeaders(provider, key) };
  const url = new URL(baseUrl);
  const nativeQwen =
    provider === 'qwen' &&
    url.hostname.endsWith('.aliyuncs.com') &&
    url.pathname.endsWith('/compatible-mode/v1');
  const router = provider === 'openrouter' || url.hostname === 'openrouter.ai';
  const path = provider === 'ollama' ? '/api/tags' : router && key ? '/models/user' : '/models';
  let native = nativeQwen;
  const cursorSet = new Set<string>();
  const found = new Map<string, CatalogItem>();
  let filtered = 0,
    partial = false,
    received = 0,
    cursor = '';
  const maxPages = 12,
    maxResults = 1500;
  const request = {
    headers,
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  } as const;
  try {
    for (let page = 1; page <= maxPages; page++) {
      const endpoint = new URL(
        native ? baseUrl.replace(/\/compatible-mode\/v1$/, '/api/v1/models') : baseUrl + path,
      );
      if (native) {
        endpoint.searchParams.set('page_no', String(page));
        endpoint.searchParams.set('page_size', '50');
        endpoint.searchParams.set('capabilities', 'TG');
      } else if (provider === 'gemini') {
        endpoint.searchParams.set('pageSize', '100');
        if (cursor) endpoint.searchParams.set('pageToken', cursor);
      } else if (provider === 'anthropic') {
        endpoint.searchParams.set('limit', '100');
        if (cursor) endpoint.searchParams.set('after_id', cursor);
      } else if (cursor) endpoint.searchParams.set('after', cursor);
      const res = await fetch(endpoint, request);
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        if (page === 1 && native && [404, 405].includes(res.status)) {
          native = false;
          page--;
          continue;
        }
        statusError(res.status);
      }
      const raw = await readJson(res, 5 * 1024 * 1024);
      const data = record(raw),
        out = record(data.output);
      if (data.error || (data.code && !data.data && !out.models)) invalid();
      const rows = Array.isArray(raw) ? raw : (out.models ?? data.models ?? data.data);
      if (!Array.isArray(rows)) invalid();
      received += rows.length;
      const previous = found.size;
      for (const value of rows) {
        const item = describeModel(provider, baseUrl, value, key, local);
        if (!item) {
          filtered++;
          continue;
        }
        if (found.size >= maxResults) {
          partial = true;
          break;
        }
        found.set(item.name, item);
      }
      if (partial) break;
      if (provider === 'gemini' && typeof data.nextPageToken === 'string')
        cursor = data.nextPageToken;
      else if (data.has_more === true) {
        const last = data.last_id ?? record(rows.at(-1)).id;
        if (typeof last !== 'string' || !last) invalid();
        cursor = last;
      } else if (native && Number(out.total) > received) cursor = String(page + 1);
      else break;
      if (
        !cursor ||
        cursor.length > 2048 ||
        cursorSet.has(cursor) ||
        (key && cursor.includes(key)) ||
        !rows.length ||
        page === maxPages ||
        (page > 1 && previous === found.size && native)
      ) {
        partial = true;
        break;
      }
      cursorSet.add(cursor);
    }
    // Older Ollama versions only report capabilities through /api/show. This
    // never invokes generation or downloads weights. Limit work on large hosts.
    if (provider === 'ollama' && local) {
      const names = [...found.keys()].slice(0, 12);
      const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (names.length && !probeSignal.aborted) {
            const name = names.shift()!;
            try {
              const res = await fetch(baseUrl + '/api/show', {
                ...request,
                method: 'POST',
                signal: probeSignal,
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ model: name }),
              });
              if (!res.ok) {
                await res.body?.cancel();
                continue;
              }
              const details = record(await readJson(res, 512 * 1024));
              if (!details.capabilities && !details.remote_model && !details.remote_host) continue;
              const item = describeModel(provider, baseUrl, { ...details, name }, key, local);
              if (item) found.set(name, item);
              else {
                found.delete(name);
                filtered++;
              }
            } catch {
              /* The installed list is usable even when /api/show is unavailable. */
            }
          }
        }),
      );
    }
    signal.throwIfAborted();
    const items = [...found.values()].sort(
      (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'en', { numeric: true }),
    );
    return { items, filtered, partial, recommended: items[0]?.name };
  } catch (error) {
    if (error instanceof KnowledgeError) throw error;
    return fail(
      502,
      'AI_CATALOG_NETWORK',
      signal.aborted
        ? '获取模型已超时或取消，请重试。'
        : '无法连接模型列表，请检查服务地址和网络，或手动填写模型。',
    );
  }
}
