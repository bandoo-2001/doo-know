import type { AiConnection } from '../../../shared/ai-contracts.js';
import { fail } from '../../../packages/core/knowledge/errors.js';

import { imageTokens, maxTextOutput } from '../../../shared/ai-materials.js';
export const maxTokens = maxTextOutput;
export const estimate = (text: string) => Math.ceil(Buffer.byteLength(text) / 2);
export const inputUnits = (input: { system: string; user: string; images?: string[] }) =>
  Buffer.byteLength(input.system + input.user) + (input.images?.length || 0) * imageTokens * 2;
export const inputEstimate = (input: Parameters<typeof inputUnits>[0]) =>
  Math.ceil(inputUnits(input) / 2);
export function endpoint(provider: AiConnection['provider'], raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return fail(400, 'AI_ADDRESS', '请填写完整的服务基础地址');
  }
  const loop = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    raw.includes('?') ||
    raw.includes('#') ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loop)) ||
    /\/(?:chat\/completions|messages|responses|api\/chat|api\/tags|models)\/?$/i.test(url.pathname)
  )
    fail(
      400,
      'AI_ADDRESS',
      '请填 HTTPS 基础地址，不带账号、查询参数或具体接口。仅回环地址允许 HTTP。',
    );
  return { baseUrl: url.href.replace(/\/+$/, ''), local: loop && provider === 'ollama' };
}
export function providerHeaders(provider: AiConnection['provider'], key: string) {
  const headers: Record<string, string> = {};
  if (provider === 'anthropic') {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
  } else if (provider === 'gemini') headers['x-goog-api-key'] = key;
  else if (key) headers.authorization = 'Bearer ' + key;
  return headers;
}
type Invocation = {
  images?: string[];
  connection: AiConnection;
  name: string;
  key: string;
  system: string;
  user: string;
  signal: AbortSignal;
  onText: (text: string) => void;
  limit?: number;
  schema?: unknown;
};
function request(args: Invocation) {
  const { connection: c, name: model, key, system, user, limit = maxTokens, schema } = args;
  const headers = { 'content-type': 'application/json', ...providerHeaders(c.provider, key) };
  const images = args.images ?? [];
  const dataUrl = (image: string) => 'data:image/png;base64,' + image;
  const messages = [
    { role: 'system', content: system },
    {
      role: 'user',
      content:
        !images.length || c.provider === 'ollama'
          ? user
          : [
              { type: 'text', text: user },
              ...images.map((data) =>
                c.provider === 'anthropic'
                  ? { type: 'image', source: { type: 'base64', media_type: 'image/png', data } }
                  : { type: 'image_url', image_url: { url: dataUrl(data) } },
              ),
            ],
      ...(images.length && c.provider === 'ollama' ? { images } : {}),
    },
  ];
  let path: string;
  let body: object;
  if (c.provider === 'responses') {
    path = '/responses';
    body = {
      model,
      instructions: system,
      input: images.length
        ? [
            {
              role: 'user',
              content: [
                { type: 'input_text', text: user },
                ...images.map((image) => ({ type: 'input_image', image_url: dataUrl(image) })),
              ],
            },
          ]
        : user,
      stream: true,
      store: false,
      max_output_tokens: limit,
    };
  } else if (c.provider === 'anthropic') {
    path = '/messages';
    body = { model, system, messages: messages.slice(1), stream: true, max_tokens: limit };
  } else if (c.provider === 'gemini') {
    path =
      '/models/' +
      encodeURIComponent(model.replace(/^models\//, '')) +
      ':streamGenerateContent?alt=sse';
    body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [
        {
          role: 'user',
          parts: [
            { text: user },
            ...images.map((data) => ({ inlineData: { mimeType: 'image/png', data } })),
          ],
        },
      ],
      generationConfig: { maxOutputTokens: limit },
    };
  } else {
    if (c.provider === 'ollama') {
      path = '/api/chat';
      body = {
        model,
        messages,
        stream: true,
        options: { num_predict: limit },
        ...(schema ? { format: schema } : {}),
      };
    } else {
      path = '/chat/completions';
      body = {
        model,
        messages,
        stream: true,
        ...(c.provider === 'openai'
          ? { max_completion_tokens: limit, store: false }
          : { max_tokens: limit }),
        ...(['openai', 'qwen', 'deepseek'].includes(c.provider)
          ? { stream_options: { include_usage: true } }
          : {}),
      };
    }
  }
  return { url: c.baseUrl + path, body: JSON.stringify(body), headers };
}

const invalid = (): never =>
  fail(502, 'AI_STREAM', '模型响应不完整或格式不支持，请检查服务地址和模型。');
// Parse complete SSE events or Ollama NDJSON. Never expose provider errors, thought blocks or headers.
export async function invokeProvider(args: Invocation) {
  const { signal, connection: c, onText } = args;
  const { url, body, headers } = request(args);
  const response = await fetch(url, {
    method: 'POST',
    body,
    headers,
    signal,
    redirect: 'error',
    credentials: 'omit',
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const status = response.status;
    fail(
      502,
      'AI_PROVIDER',
      status === 401 || status === 403
        ? '模型服务拒绝授权，请检查 API Key 和模型权限。'
        : status === 429
          ? '服务商限流或额度不足，请稍后重试。'
          : '模型服务请求失败（HTTP ' + status + '），请检查地址和模型名称。',
    );
  }
  const reader = response.body?.getReader() ?? invalid();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0,
    text = '',
    buffer = '',
    data = '',
    finished = false,
    input: number | undefined,
    output: number | undefined;
  function consume(raw: string) {
    if (!raw.trim()) return;
    if (raw.trim() === '[DONE]') {
      if (c.provider !== 'responses') finished = true;
      return;
    }
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch {
      return invalid();
    }
    if (!obj || obj.error || obj.type === 'error') invalid();
    let chunk;
    if (c.provider === 'responses') {
      if (obj.type === 'response.failed' || obj.type === 'response.incomplete') invalid();
      if (obj.type === 'response.output_text.delta') chunk = obj.delta;
      if (obj.type === 'response.completed') {
        finished = true;
        input = obj.response?.usage?.input_tokens;
        output = obj.response?.usage?.output_tokens;
      }
    } else if (c.provider === 'anthropic') {
      if (obj.type === 'content_block_delta' && obj.delta?.type === 'text_delta')
        chunk = obj.delta.text;
      input = obj.message?.usage?.input_tokens ?? obj.usage?.input_tokens ?? input;
      output = obj.usage?.output_tokens ?? output;
      if (obj.delta?.stop_reason === 'max_tokens') invalid();
      if (obj.type === 'message_stop') finished = true;
    } else if (c.provider === 'gemini') {
      const item = obj.candidates?.[0];
      chunk = item?.content?.parts
        ?.filter((p: { thought?: boolean }) => !p.thought)
        .map((p: { text?: string }) => p.text)
        .join('');
      if (item?.finishReason && item.finishReason !== 'STOP') invalid();
      if (item?.finishReason) finished = true;
      input = obj.usageMetadata?.promptTokenCount ?? input;
      if (obj.usageMetadata?.totalTokenCount != null && input != null)
        output = obj.usageMetadata.totalTokenCount - input;
    } else if (c.provider === 'ollama') {
      chunk = obj.message?.content;
      if (obj.done) {
        if (obj.done_reason === 'length') invalid();
        finished = true;
        input = obj.prompt_eval_count;
        output = obj.eval_count;
      }
    } else {
      const choice = obj.choices?.[0];
      chunk = choice?.delta?.content ?? choice?.message?.content;
      if (choice?.finish_reason === 'length' || choice?.finish_reason === 'content_filter')
        invalid();
      if (choice?.finish_reason || choice?.message) finished = true;
      input = obj.usage?.prompt_tokens ?? input;
      output = obj.usage?.completion_tokens ?? output;
    }
    if (chunk) {
      if (typeof chunk !== 'string' || text.length + chunk.length > 48000) invalid();
      text += chunk;
      onText(chunk);
    }
  }
  function line(value: string) {
    if (value.startsWith('data:')) data += (data ? '\n' : '') + value.slice(5).trimStart();
    else if (!value && data) {
      consume(data);
      data = '';
    } else if (value.startsWith('{')) consume(value);
  }
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > 4 * 1024 * 1024) invalid();
      buffer += decoder.decode(next.value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop()!;
      for (const item of lines) line(item);
    }
    line(buffer + decoder.decode());
    line('');
    if (!finished || !text.trim()) invalid();
    const count = (x: unknown): x is number =>
      typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && x <= 1e8;
    return {
      text,
      input: count(input) ? input : inputEstimate(args),
      output: count(output) ? output : estimate(text),
      estimated: !count(input) || !count(output),
    };
  } finally {
    await reader.cancel().catch(() => {});
  }
}
