import { z } from 'zod';
import type { AiModel, AiPacket } from '../../../shared/ai-contracts.js';
import { estimatedResearchReserve, type ResearchPlan } from '../../../shared/assistant-study.js';
import { reserveFor } from '../../../shared/ai-materials.js';
import { fail } from '../../../packages/core/knowledge/errors.js';
import { inputEstimate } from './providers.js';
import type { Models } from './models.js';

export const researchSchema = z.strictObject({
  steps: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(300)
        .regex(/^[^\r\n]+$/u),
    )
    .min(2)
    .max(4)
    .refine((steps) => new Set(steps).size === steps.length),
  ceiling: z.number().positive().max(100000).optional(),
});
type Prompt = { system: string; user: string; images?: string[] };
export function stepInputs(plan: ResearchPlan, args: Prompt): Prompt[] {
  return plan.steps.map((question) => ({
    ...args,
    system:
      args.system +
      ' 本轮是独立核对。只回答用户提供的这一项子问题，给出可核对的简短依据、限制和出处，不要复述其他子问题。回答不超过 1500 字。',
    user: JSON.stringify({ ...JSON.parse(args.user), subquestion: question }),
  }));
}
export function estimatedPlan(plan: ResearchPlan, steps: Prompt[], model: AiModel, local: boolean) {
  if (!local && (!model.inputPrice || !model.outputPrice))
    fail(400, 'AI_RATE', '远端多次调用需要完整的输入和输出单价，请先在 AI 设置中核对。');
  const costs = steps.map(inputEstimate);
  if (costs.some((n) => n > 70000)) fail(413, 'AI_LIMIT', '研究材料过多，请减少片段。');
  const reserve = estimatedResearchReserve(model, costs);
  return { ...plan, reserve };
}
export async function runSteps(
  plan: ResearchPlan,
  args: Prompt,
  models: Models,
  owner: string,
  model: string,
  signal: AbortSignal,
  emit: (packet: AiPacket) => void,
  validate: () => void,
) {
  const steps = stepInputs(plan, args);
  const { m, c } = models.resolve(owner, model);
  const { reserve } = estimatedPlan(plan, steps, m, c.local);
  const state = models.state(owner);
  if (plan.ceiling && reserve > plan.ceiling)
    fail(429, 'AI_RESEARCH_BUDGET', '超出本次研究费用限制，请减少材料或子问题。');
  if (
    state.preferences.monthlyBudget &&
    state.usage.reduce((sum, u) => sum + u.cost, 0) + reserve > state.preferences.monthlyBudget
  )
    fail(429, 'AI_BUDGET', '研究预留合计超过剩余月预算，请减少子问题。');
  const usage = { input: 0, output: 0, cost: 0, estimated: false };
  let text = '';
  for (const [i, step] of steps.entries()) {
    signal.throwIfAborted();
    validate();
    if (plan.ceiling && usage.cost + reserveFor(m, inputEstimate(step)) > plan.ceiling)
      fail(429, 'AI_RESEARCH_BUDGET', '本轮实际用量超出预估，已停止后续研究。');
    const question = plan.steps[i];
    emit({ progress: { step: i + 1, total: steps.length, question } });
    // Subquestions are user data. They cannot supply Markdown or host citations.
    const safe = question.replace(/[\x60*_\[\]<>#~|\\]/g, '');
    const header = (i ? '\n\n' : '') + '## ' + (i + 1) + '. ' + safe + '\n\n';
    emit({ delta: header });
    const result = await models.call(owner, model, {
      ...step,
      signal,
      onText: (delta) => emit({ delta }),
    });
    signal.throwIfAborted();
    usage.input += result.input;
    usage.output += result.output;
    usage.cost += result.cost;
    usage.estimated ||= result.estimated;
    const excerpt =
      result.text.length > 10500
        ? result.text.slice(0, 10470).replace(/[\uD800-\uDBFF]$/, '') +
          '\n\n（本节过长，仅保留前段）'
        : result.text;
    text += header + excerpt;
  }
  return { text, ...usage };
}
