import type { AiModel, AiVendor } from './ai-contracts.js';

/** A deliberate selection, separate from indexed notes and unconfirmed local files. */
export type AiMaterial = {
  retained?: string;
  title: string;
  text: string;
  location?: string;
  image?: string;
};
export const materialLimit = 8;
export const materialCharacters = 24000;
export const materialImageLength = 2800000;
export const materialImageBudget = 5600000;
export const imageTokens = 4096;
export const maxTextOutput = 4096;
export function canSeePictures(provider: AiVendor, model: AiModel) {
  return (
    !!model.capabilities?.includes('vision') &&
    [
      'responses',
      'openai',
      'ollama',
      'anthropic',
      'gemini',
      'compatible',
      'qwen',
      'openrouter',
      'zhipu',
      'ark',
      'siliconflow',
      'moonshot',
    ].includes(provider)
  );
}
export function materialProblem(items: AiMaterial[]) {
  if (items.length > materialLimit) return '一轮最多 8 份临时材料。';
  if (items.reduce((n, x) => n + x.text.length, 0) > materialCharacters)
    return '材料合计超过 24,000 字，请分段提问。';
  if (
    items.some((x) => (x.image?.length || 0) > materialImageLength) ||
    items.reduce((n, x) => n + (x.image?.length || 0), 0) > materialImageBudget
  )
    return '图片太大，请缩小选区或分次发送。';
  if (items.some((x) => !x.title.trim() || !x.text.trim())) return '材料缺少标题或正文。';
  return '';
}
export function priceFor(
  model: Pick<AiModel, 'inputPrice' | 'outputPrice'>,
  input: number,
  output: number,
) {
  return (input * model.inputPrice + output * model.outputPrice) / 1e6;
}
export function reserveFor(
  model: Pick<AiModel, 'inputPrice' | 'outputPrice'>,
  input: number,
  limit = maxTextOutput,
) {
  return priceFor(model, input * 2 + 128, limit);
}
