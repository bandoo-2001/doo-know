import { referencePrice } from '../../../shared/ai-prices.js';
import type {
  AiCapability,
  AiVendor,
  ModelQuote,
  CatalogItem,
} from '../../../shared/ai-contracts.js';
import { aiVendors } from '../../../shared/ai-contracts.js';
import { z } from 'zod';

export const modelName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9.:/_@+-]{0,199}$/)
  .refine((s) => !s.includes('..'));
export const cloudModel = /(:|-|\/)cloud($|[-:/])/i;

type Data = Record<string, unknown>;
export function record(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};
}
function strings(value: unknown) {
  return Array.isArray(value)
    ? value.filter((s): s is string => typeof s === 'string').map((s) => s.toLowerCase())
    : [];
}
function number(v: unknown) {
  if (typeof v === 'number') return v;
  return typeof v === 'string' && /^\d+(\.\d+)?(e-\d+)?$/i.test(v) ? Number(v) : NaN;
}
function quote(currency: unknown, input: number, output: number): ModelQuote | undefined {
  if (
    (currency !== 'CNY' && currency !== 'USD') ||
    ![input, output].every((v) => Number.isFinite(v) && v >= 0 && v <= 10000)
  )
    return;
  return { currency, source: 'api', input, output };
}
function apiPrice(provider: AiVendor, url: string, m: Data) {
  if (
    provider === 'qwen' &&
    Array.isArray(m.prices) &&
    (url === aiVendors.qwen[1] ||
      /^https:\/\/[a-z0-9-]+\.cn-beijing\.maas\.aliyuncs\.com\//.test(url))
  ) {
    const bands = m.prices.map(record);
    const band = bands.find((v) => v.range_name === 'Default') ?? bands[0];
    if (Array.isArray(band?.prices)) {
      const prices = band.prices
        .map(record)
        .filter(
          (v) => v.price_unit === '每百万tokens' && (!v.time_band || v.time_band === 'standard'),
        );
      const get = (key: string) => number(prices.find((v) => v.type === key + '_token')?.price);
      return quote('CNY', get('input'), get('output'));
    }
  }
  const pricing = record(m.pricing);
  if (url === aiVendors.openrouter[1] || pricing.unit === 'per_token') {
    return quote(
      pricing.currency ?? (url === aiVendors.openrouter[1] ? 'USD' : null),
      number(pricing.prompt) * 1e6,
      number(pricing.completion) * 1e6,
    );
  }
  if (pricing.unit === 'per_million_tokens')
    return quote(pricing.currency, number(pricing.input), number(pricing.output));
}
function humanize(id: string) {
  const known: Record<string, string> = {
    gpt: 'GPT',
    qwen: 'Qwen',
    deepseek: 'DeepSeek',
    glm: 'GLM',
    kimi: 'Kimi',
    claude: 'Claude',
    gemini: 'Gemini',
    vl: 'VL',
  };
  return id
    .replace(/^(claude-(?:sonnet|haiku|opus))-(\d)-(\d)(?=-|$)/i, '$1-$2.$3')
    .split('-')
    .map((p) =>
      Object.hasOwn(known, p.toLowerCase())
        ? known[p.toLowerCase()]
        : p.slice(0, 1).toUpperCase() + p.slice(1),
    )
    .join(' ')
    .slice(0, 80);
}
const other =
  /(?:^|[-_/:.])(?:embed(?:ding)?s?|rerank(?:er)?|moderation|whisper|tts|asr|stt|transcri(?:ption|be)|dall-e|sora|image(?:gen)?|imagen|video|veo|audio|realtime|live|music|speech|ocr|omni-moderation|computer-use|deep-research|bge|flux|diffusion|cogview|davinci|babbage)(?:[-_/:.]|$)/i;
function supported(value: unknown) {
  return value === true || record(value).supported === true;
}
export function describeModel(
  provider: AiVendor,
  url: string,
  raw: unknown,
  key: string,
  local: boolean,
): CatalogItem | undefined {
  const m = typeof raw === 'string' ? { id: raw } : record(raw);
  const native = provider === 'gemini' || provider === 'ollama';
  const rawId =
    provider === 'qwen'
      ? (m.model ?? m.id)
      : native
        ? (m.name ?? m.model ?? m.id)
        : (m.id ?? m.model ?? m.name);
  const id = modelName.safeParse(rawId);
  if (!id.success) return;
  const name = provider === 'gemini' ? id.data.replace(/^models\//, '') : id.data;
  if (!modelName.safeParse(name).success || (key && name.includes(key))) return;
  if (local && (cloudModel.test(name) || m.remote_model || m.remote_host)) return;
  const methods = strings(m.supportedGenerationMethods);
  if (
    methods.length &&
    !methods.includes('generatecontent') &&
    !methods.includes('streamgeneratecontent')
  )
    return;
  const modalities = record(m.modalities),
    arch = record(m.architecture),
    meta = record(m.inference_metadata);
  const inputs = strings(
    m.input_modalities ??
      modalities.input_modalities ??
      arch.input_modalities ??
      meta.request_modality,
  );
  const outputs = strings(
    m.output_modalities ??
      modalities.output_modalities ??
      arch.output_modalities ??
      meta.response_modality,
  );
  const caps = strings(m.capabilities),
    flags = record(m.capabilities),
    params = strings(m.supported_parameters);
  if ((outputs.length && !outputs.includes('text')) || (inputs.length && !inputs.includes('text')))
    return;
  if (provider === 'ark' && m.domain && !['LLM', 'VLM'].includes(String(m.domain))) return;
  if (
    provider === 'ollama' &&
    caps.length &&
    !caps.includes('completion') &&
    !caps.includes('chat')
  )
    return;
  if (
    provider === 'qwen' &&
    caps.length &&
    !caps.some((v) => ['tg', 'vu', 'reasoning', 'multimodal-omni'].includes(v))
  )
    return;
  if (
    other.test(name) ||
    m.lifecycle === 'retired' ||
    (typeof m.shutdown_date === 'string' && Date.parse(m.shutdown_date) < Date.now())
  )
    return;
  if (provider === 'openai' && /codex|(^|-)pro(-|$)/i.test(name)) return;
  if (
    ['responses', 'openai'].includes(provider) &&
    /instruct|search-preview|realtime|text-(?:ada|curie)|chatgpt-image/i.test(name)
  )
    return;
  const capabilities: AiCapability[] = ['text'];
  const flag = (v: unknown, fallback: boolean) => (v == null ? fallback : supported(v));
  const explicitVision = inputs.length ? inputs.includes('image') : undefined;
  if (
    flag(
      m.vision ?? flags.image_input ?? flags.vision ?? explicitVision,
      caps.some((s) => ['vision', 'vu', 'image'].includes(s)) ||
        m.domain === 'VLM' ||
        /gpt-(?:4o|4\.1|[56])|claude-(?!2)|gemini-[234]|(?:^|[-/:])vl(?:-|$)|llava|qwen[23]\.[5-9]|kimi-k[23]\.|glm-5\.4|glm-5\.3-flash|deepseek-(?:v4-)?flash/i.test(
          name,
        ),
    )
  )
    capabilities.push('vision');
  if (
    flag(
      m.thinking ?? flags.thinking ?? flags.reasoning,
      caps.some((s) => ['thinking', 'reasoning'].includes(s)) ||
        params.includes('reasoning') ||
        strings(record(m.effort).supported_levels).length > 0 ||
        number(record(m.token_limits).max_reasoning_token_length) > 0 ||
        /^(?:o[134](?:-|$)|gpt-[56])|(?:reason|thinking|r1\b|qwq|qwen3|gemini-(?:2\.5|[34])|claude-(?:sonnet|opus|haiku)-[45]|deepseek-(?:flash|v4)|kimi-k|glm-[45]\.)/i.test(
          name,
        ),
    )
  )
    capabilities.push('reasoning');
  if (
    caps.includes('tools') ||
    params.includes('tools') ||
    strings(m.features).includes('function-calling') ||
    supported(flags.tools)
  )
    capabilities.push('tools');
  const title = [m.display_name, m.displayName, m.name].find(
    (v) =>
      typeof v === 'string' &&
      v !== rawId &&
      v.trim() &&
      (!key || !v.includes(key)) &&
      !/[\u0000-\u001f]/.test(v),
  ) as string | undefined;
  return {
    name,
    label: title?.trim().slice(0, 80) || humanize(name),
    capabilities,
    quote: apiPrice(provider, url, m) ?? referencePrice(provider, url, name),
  };
}
const favorites = [
  'gpt-6-luna',
  'gpt-5.4-mini',
  'gpt-5-mini',
  'gpt-4.1-mini',
  'gpt-4o-mini',
  'deepseek-flash',
  'deepseek-v4-flash',
  'deepseek-chat',
  'qwen-flash',
  'qwen-plus',
  'qwen3.5-plus',
  'claude-haiku-5-5',
  'claude-haiku-4-5',
  'claude-sonnet-5-6',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-3.6-flash',
  'gemini-2.5-flash',
  'glm-5.3-flash',
  'glm-4.7-flash',
  'kimi-k3.1-pro',
];
export function rank(item: CatalogItem) {
  const priority = favorites.indexOf(item.name.toLowerCase());
  return priority >= 0
    ? priority
    : 100 +
        (/preview|beta|experimental|-\d{4}-\d{2}-|-\d{8}$|^ft:|:free$|codex/i.test(item.name)
          ? 100
          : 0) +
        (item.quote ? 0 : 10);
}
