import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { aiVendors, type AiVendor, type ModelCatalog, quotePrices } from '../shared/ai-contracts';
import { createFixture, loginFixtureOwner } from './support/fixture';
import { fetchCatalog } from '../apps/server/ai/catalog';
import { describeModel } from '../apps/server/ai/model-info';
import { invokeProvider } from '../apps/server/ai/providers';

const key = 'fixture-' + randomUUID();
const fetchMock = vi.fn();
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});
function load(
  provider: AiVendor,
  pages: unknown[],
  base: string = aiVendors[provider][1],
  secret = key,
) {
  vi.stubGlobal('fetch', fetchMock);
  for (const data of pages) fetchMock.mockResolvedValueOnce(Response.json(data));
  return fetchCatalog(provider, base, provider === 'ollama', secret, AbortSignal.timeout(4000));
}
it.each([
  'responses',
  'openai',
  'compatible',
  'moonshot',
  'zhipu',
  'siliconflow',
  'deepseek',
  'ark',
] as const)(
  'reads %s as a bounded bearer list without sending a chat message',
  async (provider) => {
    const base = aiVendors[provider][1] || 'https://other.invalid/v2';
    const list = await load(
      provider,
      [
        {
          data: [
            { id: 'text-embedding-3-small' },
            { id: 'whisper-1' },
            { id: 'dall-e-3' },
            { id: 'image-only', output_modalities: ['image'] },
            {
              id: 'sample',
              input_modalities: ['image', 'text'],
              effort: { supported_levels: ['high'] },
              display_name: 'Useful',
            },
            {
              id: 'sample',
              input_modalities: ['image', 'text'],
              effort: { supported_levels: ['high'] },
              display_name: 'Useful',
            },
            { id: 'bad\nname' },
            { id: '../escape' },
            { id: 'echo-' + key },
            { id: 'hidden', display_name: 'reflected ' + key },
          ],
        },
      ],
      base,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetchMock.mock.calls[0];
    expect(endpoint.toString()).toBe(base + '/models');
    expect(options).toMatchObject({
      headers: { authorization: 'Bearer ' + key },
      redirect: 'error',
      credentials: 'omit',
    });
    expect(options.body).toBeUndefined();
    expect(list.items.map((m) => m.name).sort()).toEqual(['hidden', 'sample']);
    expect(list.items.find((m) => m.name === 'sample')).toMatchObject({
      label: 'Useful',
      capabilities: ['text', 'vision', 'reasoning'],
    });
    expect(JSON.stringify(list)).not.toContain(key);
  },
);
it.each(['moonshot', 'zhipu', 'ark', 'siliconflow', 'openrouter'] as const)(
  'uses the discovered %s ID for a streamed chat completion',
  async (provider) => {
    const name = provider === 'openrouter' ? 'vendor/sample' : 'sample';
    const baseUrl = aiVendors[provider][1];
    const result = await load(provider, [{ data: [{ id: name }] }]);
    const model = result.items[0];
    const chunk = { choices: [{ delta: { content: '测试', reasoning_content: 'hidden' } }] };
    fetchMock.mockResolvedValueOnce(
      new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n'),
    );
    const answer = await invokeProvider({
      connection: {
        id: randomUUID(),
        name: provider,
        provider,
        baseUrl,
        keySet: true,
        local: false,
        remoteAllowed: true,
        models: [{ ...model, inputPrice: 0, outputPrice: 0 }],
      },
      name: model.name,
      key,
      user: 'mock',
      system: 'mock',
      signal: AbortSignal.timeout(4000),
      onText: () => {},
    });
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toBe(baseUrl + '/chat/completions');
    expect(JSON.parse(options.body)).toMatchObject({ model: name, stream: true });
    expect(options.headers.authorization).toBe('Bearer ' + key);
    expect(answer.text).toBe('测试');
  },
);
it('follows only same-host OpenAI cursors and keeps a stable affordable recommendation', async () => {
  const list = await load('responses', [
    {
      data: [{ id: 'gpt-5.4' }, { id: 'gpt-5.4-mini' }],
      has_more: true,
      last_id: 'next',
      next: 'https://evil.invalid',
    },
    { data: [{ id: 'gpt-6-luna' }, { id: 'gpt-5.4-mini' }], has_more: false },
  ]);
  expect(fetchMock.mock.calls[1][0].toString()).toBe('https://api.openai.com/v1/models?after=next');
  expect(list.recommended).toBe('gpt-6-luna');
  expect(list.items).toHaveLength(3);
  expect(list.items[0].quote).toMatchObject({
    source: 'reference',
    currency: 'USD',
    input: 0.1,
    output: 0.5,
  });
  expect(quotePrices(list.items[0].quote!, 7)).toEqual({ inputPrice: 0.7, outputPrice: 3.5 });
});
it('paginates Claude, supports explicit metadata and ignores retired models', async () => {
  const res = await load('anthropic', [
    { data: [{ id: 'old', lifecycle: 'retired' }], has_more: true, last_id: 'old' },
    {
      data: [
        {
          id: 'claude-sonnet-4-5-20250929',
          display_name: 'Sonnet',
          capabilities: { thinking: { supported: true }, image_input: { supported: false } },
        },
      ],
    },
  ]);
  expect(fetchMock.mock.calls[0][1].headers).toMatchObject({
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
  });
  expect(fetchMock.mock.calls[1][0].searchParams.get('after_id')).toBe('old');
  expect(res.items).toMatchObject([
    { label: 'Sonnet', capabilities: ['text', 'reasoning'], quote: { input: 3, output: 15 } },
  ]);
});
it('normalizes Gemini identifiers, pages and excludes embedding and media models', async () => {
  const res = await load('gemini', [
    {
      models: [
        {
          name: 'models/gemini-2.5-flash',
          displayName: 'Flash',
          thinking: true,
          supportedGenerationMethods: ['generateContent'],
        },
        { name: 'models/embedding-test', supportedGenerationMethods: ['embedContent'] },
      ],
      nextPageToken: 'a+b=',
    },
    {
      models: [
        { name: 'models/imagen-3' },
        { name: 'models/gemini-3.1-pro-preview' },
        { name: 'models/batch', supportedGenerationMethods: ['batchGenerateContent'] },
      ],
    },
  ]);
  expect(fetchMock.mock.calls[1][0].searchParams.get('pageToken')).toBe('a+b=');
  expect(fetchMock.mock.calls[0][1].headers['x-goog-api-key']).toBe(key);
  expect(res.items).toHaveLength(2);
  expect(res.items[0]).toMatchObject({
    name: 'gemini-2.5-flash',
    label: 'Flash',
    quote: { currency: 'USD', input: 0.3, output: 2.5 },
  });
});
it('uses the DashScope catalog, capabilities and actual first tier quote', async () => {
  const result = await load('qwen', [
    {
      output: {
        total: 2,
        models: [
          {
            model: 'qwen3.8-max',
            name: 'Qwen Max',
            capabilities: ['TG', 'Reasoning', 'VU'],
            prices: [
              {
                range_name: 'Default',
                prices: [
                  { price_unit: '每百万tokens', type: 'input_token', price: '12' },
                  { price_unit: '每百万tokens', type: 'output_token', price: '36' },
                ],
              },
            ],
          },
        ],
      },
    },
    { output: { total: 2, models: [{ model: 'qwen-vector', capabilities: ['TR'] }] } },
  ]);
  expect(fetchMock.mock.calls[0][0].pathname).toBe('/api/v1/models');
  expect(fetchMock.mock.calls[1][0].searchParams.get('page_no')).toBe('2');
  expect(result.items).toMatchObject([
    {
      name: 'qwen3.8-max',
      capabilities: ['text', 'vision', 'reasoning'],
      quote: { currency: 'CNY', source: 'api', input: 12, output: 36 },
    },
  ]);
});
it('falls back to the configured DashScope compatibility path only for a missing endpoint', async () => {
  const base = 'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
  const result = await load('qwen', [{ data: [{ id: 'qwen-plus' }] }], base);
  expect(fetchMock.mock.calls.map(([url]) => url.origin + url.pathname)).toEqual([
    'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1/models',
    base + '/models',
  ]);
  expect(result.items[0]).toMatchObject({
    name: 'qwen-plus',
    quote: { currency: 'CNY', source: 'reference' },
  });
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(load('qwen', [], base)).rejects.toMatchObject({ code: 'AI_CATALOG_KEY' });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});
it('reads account-filtered OpenRouter models with prices in USD per token', async () => {
  const res = await load('openrouter', [
    {
      data: [
        {
          id: 'vendor/model',
          name: 'Model',
          architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
          pricing: { prompt: '0.000003', completion: '0.00001' },
          supported_parameters: ['tools', 'reasoning'],
        },
      ],
    },
  ]);
  expect(fetchMock.mock.calls[0][0].pathname).toBe('/api/v1/models/user');
  expect(res.items[0]).toMatchObject({
    label: 'Model',
    quote: { source: 'api', input: 3, output: 10 },
    capabilities: ['text', 'vision', 'reasoning', 'tools'],
  });
});
it('recognizes local Ollama tags, including installed vision models, and never runs cloud or embedding models', async () => {
  const res = await load(
    'ollama',
    [
      {
        models: [
          { name: 'my-model:local' },
          { name: 'embed-only' },
          { name: 'external:cloud' },
          { name: 'private', remote_host: 'x' },
          { name: 'alias' },
        ],
      },
      { capabilities: ['completion', 'vision', 'thinking', 'tools'] },
      { capabilities: ['embedding'] },
      { remote_model: 'model:cloud' },
    ],
    aiVendors.ollama[1],
    '',
  );
  expect(fetchMock.mock.calls[0][0].pathname).toBe('/api/tags');
  expect(fetchMock.mock.calls[1][0]).toMatch(/\/api\/show$/);
  expect(res.items).toMatchObject([
    { name: 'my-model:local', capabilities: ['text', 'vision', 'reasoning', 'tools'] },
  ]);
  expect(res.items[0].quote).toBeUndefined();
});
it('does not treat other hosts as first-party price or trust unknown units', () => {
  expect(
    describeModel(
      'responses',
      'https://other.invalid/v1',
      { id: 'gpt-5.4', pricing: { prompt: '0.3', completion: '2' } },
      key,
      false,
    )?.quote,
  ).toBeUndefined();
  expect(
    describeModel(
      'ark',
      aiVendors.ark[1],
      {
        id: 'doubao-seed-2-1-lite-260915',
        domain: 'VLM',
        token_limits: { max_reasoning_token_length: 1024 },
      },
      key,
      false,
    ),
  ).toMatchObject({
    capabilities: ['text', 'vision', 'reasoning'],
    quote: { currency: 'CNY', input: 0.8, output: 2.7 },
  });
  expect(
    describeModel('deepseek', aiVendors.deepseek[1], { id: 'deepseek-flash' }, key, false)?.quote
      ?.input,
  ).toBe(2);
});
it('reports malformed payloads, bounded reads, upstream errors and repeated cursors', async () => {
  vi.stubGlobal('fetch', fetchMock);
  const run = () => load('openai', []);
  for (const status of [401, 403, 429, 500, 302]) {
    fetchMock.mockResolvedValueOnce(new Response('secret: ' + key, { status }));
    await expect(run()).rejects.toMatchObject({ message: expect.not.stringContaining(key) });
  }
  fetchMock.mockResolvedValueOnce(new Response('not JSON'));
  await expect(run()).rejects.toMatchObject({ code: 'AI_CATALOG_FORMAT' });
  fetchMock.mockResolvedValueOnce(
    new Response('{}', { headers: { 'content-length': '123456789' } }),
  );
  await expect(run()).rejects.toMatchObject({ code: 'AI_CATALOG_SIZE' });
  const page = { data: [{ id: 'gpt-4o-mini' }], last_id: 'repeat', has_more: true };
  expect((await load('openai', [page, page])).partial).toBe(true);
});
it('enforces login, CSRF, owner binding, destination pinning, version checks and atomic defaults', async () => {
  const f = await createFixture();
  try {
    const headers = await loginFixtureOwner(f);
    const url = '/api/ai/models',
      baseUrl = 'https://api.openai.com/v1';
    const input = { version: 0, baseUrl, provider: 'responses', apiKey: key };
    const request = (payload: object, method: 'PUT' | 'POST' = 'POST') =>
      f.app.inject({
        url: method === 'POST' ? url : '/api/ai/connections',
        method,
        headers,
        payload,
      });
    expect((await f.app.inject({ url, method: 'POST', payload: input })).statusCode).toBe(401);
    expect(
      (
        await f.app.inject({
          url,
          method: 'POST',
          headers: { cookie: headers.cookie },
          payload: input,
        })
      ).statusCode,
    ).toBe(403);
    const data = { data: [{ id: 'gpt-5.4' }, { id: 'gpt-5-mini' }] };
    vi.stubGlobal(
      'fetch',
      fetchMock.mockImplementation(() => Promise.resolve(Response.json(data))),
    );
    const discovered = await request(input);
    expect(discovered.statusCode).toBe(200);
    const settings = async () => (await f.app.inject({ url: '/api/ai/settings', headers })).json();
    expect((await settings()).connections).toHaveLength(0);
    const models = discovered
      .json<ModelCatalog>()
      .items.map((m) => ({ ...m, inputPrice: 0, outputPrice: 0 }));
    const create = {
      ...input,
      models,
      usdCny: 7.1,
      remoteAllowed: true,
      name: 'API',
      chatModel: 'invalid',
    };
    expect((await request(create, 'PUT')).statusCode).toBe(400);
    expect((await settings()).connections).toHaveLength(0);
    const saved = await request({ ...create, chatModel: 'gpt-5.4' }, 'PUT');
    expect(saved.statusCode, saved.body).toBe(200);
    const id = saved.json().connections[0].id;
    expect(saved.json().preferences.roles.chat).toBe(id + '/gpt-5.4');
    expect(saved.json().connections[0].models[0].inputPrice).toBe(1.775);
    const refresh = { ...input, version: 1, id, apiKey: undefined };
    const response = await request(refresh);
    expect(response.statusCode).toBe(200);
    expect(response.body + saved.body).not.toContain(key);
    expect(fetchMock.mock.calls.at(-1)![1].headers.authorization).toBe('Bearer ' + key);
    expect((await request({ ...refresh, baseUrl: 'https://another.invalid/v1' })).statusCode).toBe(
      400,
    );
    expect((await request({ ...refresh, provider: 'openai' })).statusCode).toBe(400);
    expect((await request({ ...refresh, version: 0 })).statusCode).toBe(409);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await settings()).usage).toHaveLength(0);
  } finally {
    await f.close();
  }
});
