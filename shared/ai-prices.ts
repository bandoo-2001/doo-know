import { aiVendors, type AiVendor, type ModelQuote } from './ai-contracts.js';
// Snapshot 2026-12-25. Standard text rates per million tokens for short requests,
// excluding cached discounts. Sources and exceptions in docs/知识助手与模型设置.md.
type Pair = readonly [number, number];
const gpt: Record<string, Pair> = {
  'gpt-6.3-astra': [8, 40],
  'gpt-6.2-sol': [2, 10],
  'gpt-6.1-terra': [1, 5],
  'gpt-6-luna': [0.1, 0.5],
  'gpt-5.5': [5, 30],
  'gpt-5.4': [2.5, 15],
  'gpt-5.4-mini': [0.75, 4.5],
  'gpt-5.4-nano': [0.2, 1.25],
  'gpt-5.2': [1.75, 14],
  'gpt-5.1': [1.25, 10],
  'gpt-5': [1.25, 10],
  'gpt-5-mini': [0.25, 2],
  'gpt-5-nano': [0.05, 0.4],
  'gpt-4.1': [2, 8],
  'gpt-4.1-mini': [0.4, 1.6],
  'gpt-4.1-nano': [0.1, 0.4],
  'gpt-4o': [2.5, 10],
  'gpt-4o-mini': [0.15, 0.6],
  o3: [2, 8],
  'o3-mini': [1.1, 4.4],
  'o4-mini': [1.1, 4.4],
};
const rates: Partial<Record<AiVendor, Record<string, Pair>>> = {
  openai: gpt,
  responses: gpt,
  anthropic: {
    'claude-opus-5-6': [4, 20],
    'claude-opus-5-5': [4, 20],
    'claude-opus-5': [5, 25],
    'claude-sonnet-5-6': [2, 10],
    'claude-sonnet-5-5': [2, 10],
    'claude-sonnet-5': [2, 10],
    'claude-haiku-5-5': [0.1, 0.5],
    'claude-haiku-4-5': [1, 5],
    'claude-opus-4-8': [5, 25],
    'claude-opus-4-7': [5, 25],
    'claude-opus-4-6': [5, 25],
    'claude-opus-4-5': [5, 25],
    'claude-sonnet-4-6': [3, 15],
    'claude-sonnet-4-5': [3, 15],
    'claude-sonnet-4': [3, 15],
    'claude-3-5-haiku': [0.8, 4],
    'claude-3-5-sonnet': [3, 15],
    'claude-3-7-sonnet': [3, 15],
  },
  gemini: {
    'gemini-4-carbon': [4, 20],
    'gemini-4-neon': [3, 15],
    'gemini-4-hydrogen': [1.5, 7.5],
    'gemini-3.6-flash': [0.75, 3.75],
    'gemini-3.5-flash-lite': [0.3, 2.5],
    'gemini-3.1-pro-preview': [2, 12],
    'gemini-3-pro-preview': [2, 12],
    'gemini-3-flash-preview': [0.5, 3],
    'gemini-3.1-flash-lite': [0.25, 1.5],
    'gemini-2.5-pro': [1.25, 10],
    'gemini-2.5-flash': [0.3, 2.5],
    'gemini-2.5-flash-lite': [0.1, 0.4],
    'gemini-2.0-flash': [0.1, 0.4],
  },
  deepseek: {
    'deepseek-flash': [2, 8],
    'deepseek-v4-flash': [2, 8],
    'deepseek-v4-flash-vision-exp': [2, 8],
    'deepseek-v4-pro': [9, 27],
  },
  qwen: {
    'qwen-plus': [0.8, 2],
    'qwen-flash': [0.15, 1.5],
    'qwen3.5-plus': [0.8, 4.8],
    'qwen3.5-flash': [0.2, 2],
    'qwen3.7-max': [12, 36],
    'qwen3.8-max': [10, 30],
  },
  zhipu: {
    'glm-5.4': [8, 28],
    'glm-5.3': [8, 28],
    'glm-5.3-flash': [0.8, 2.8],
    'glm-5.3-flashx': [2, 7],
    'glm-5.2': [8, 28],
    'glm-5.1': [6, 24],
    'glm-5': [4, 18],
    'glm-4.7-flashx': [0.5, 3],
    'glm-4.7-flash': [0, 0],
  },
  ark: {
    'doubao-seed-2-2-turbo': [3, 15],
    'doubao-seed-2-1-pro': [6, 30],
    'doubao-seed-2-1-lite': [0.8, 2.7],
    'doubao-seed-2-1-turbo': [3, 15],
    'doubao-seed-2-0-pro': [3.2, 16],
    'doubao-seed-2-0-lite': [0.6, 3.6],
    'doubao-seed-2-0-mini': [0.2, 2],
  },
  siliconflow: {
    'deepseek-ai/deepseek-v4-pro': [12, 24],
    'deepseek-ai/deepseek-v3.2': [4, 6],
    'pro/deepseek-ai/deepseek-v3.2': [4, 6],
    'qwen/qwen3.6-27b': [3, 18],
    'qwen/qwen3.6-35b-a3b': [1.8, 10.8],
  },
  moonshot: {
    'kimi-k3.1-pro': [13, 68],
    'kimi-k3.1-pro-highspeed': [26, 136],
    'kimi-k3': [20, 100],
    'kimi-k2.7-code': [6.5, 27],
    'kimi-k2.6': [6.5, 27],
  },
};
export function referencePrice(
  provider: AiVendor,
  url: string,
  id: string,
): ModelQuote | undefined {
  const table = rates[provider];
  if (!table) return;
  const official = aiVendors[provider][1];
  if (
    url !== official &&
    !(provider === 'deepseek' && url === official + '/v1') &&
    !(
      provider === 'qwen' &&
      /^https:\/\/[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com\/compatible-mode\/v1$/.test(url)
    )
  )
    return;
  let name = id.toLowerCase();
  if (provider === 'anthropic')
    name = name.replace(/-(?:\d{8}|latest)$/, '').replace(/(\d)\.(\d)/, '$1-$2');
  if (provider === 'responses' || provider === 'openai' || provider === 'qwen')
    name = name.replace(/-\d{4}-\d{2}-\d{2}$/, '');
  if (provider === 'qwen') name = name.replace(/-latest$/, '');
  if (provider === 'ark') name = name.replace(/-\d{6}$/, '');
  if (!Object.hasOwn(table, name)) return;
  // The short-context promotion ends at the end of December.
  const [input, output] =
    provider === 'gemini' && name === 'gemini-3.6-flash' && Date.now() >= Date.UTC(2027, 0, 1)
      ? [1.5, 7.5]
      : table[name];
  return {
    currency: ['openai', 'responses', 'gemini', 'anthropic'].includes(provider) ? 'USD' : 'CNY',
    source: 'reference',
    input,
    output,
  };
}
