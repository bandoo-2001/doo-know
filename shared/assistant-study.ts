import type { AiModel } from './ai-contracts.js';
import { reserveFor } from './ai-materials.js';

export type MemoryKind = 'personal' | 'topic' | 'project';
export type AssistantMemory = {
  id: string;
  revision: number;
  kind: MemoryKind;
  target: string;
  title: string;
  text: string;
  source: string;
  enabled: boolean;
  localOnly: boolean;
  expires: string;
};
export type MemoryRef = Pick<AssistantMemory, 'id' | 'revision'>;
export type MemoryList = { scope: string; items: AssistantMemory[]; day: string };
export const studyQuestions = [
  '核心概念和前提分别是什么？找出直接依据。',
  '哪些来源相互印证，哪些说法有分歧？分别说明适用条件。',
  '还有哪些证据缺口？列出可以验证结论的具体方法。',
];
export type ResearchPlan = { steps: string[]; ceiling?: number };
export type StudyTopic = {
  id: string;
  path: string;
  count: number;
  updated: string;
  threadId: string;
  latest: string;
};
export type AnswerFeedback = 'helpful' | 'citation' | 'incomplete' | 'incorrect';
export type AnswerReview = { feedback?: AnswerFeedback; pending: boolean; revision: number };
export type ModelReport = {
  model: string;
  calls: number;
  failed: number;
  cancelled: number;
  timeouts: number;
  errors: number;
  avgMs: number;
  cost: number;
  helpful: number;
  citation: number;
  incomplete: number;
  incorrect: number;
};
export const feedbackNames = {
  helpful: '有帮助',
  citation: '引用不支持结论',
  incomplete: '遗漏资料',
  incorrect: '结论有误',
} as const;
export function estimatedResearchReserve(
  model: Pick<AiModel, 'inputPrice' | 'outputPrice'>,
  tokenCounts: number[],
) {
  return tokenCounts.reduce((sum, n) => sum + reserveFor(model, n), 0);
}
export const schedulePrompts = {
  morning:
    '结合今天的日程与未完成任务，给出最重要的三件事，指出冲突和需要留出的时间。区分有截止时间的任务和建议。',
  evening:
    '只核对今天的记录。区分实际完成、尚未完成和仅安排了时间的事项，不把计划当作成果。列出明天最值得跟进的事项。',
  revisit: '从资料中找出仍未解决的问题和待验证的说法，列出原句、来源以及下一次复核可以做的事。',
  stale:
    '核对原文中的有效期、复查日期和前后矛盾。仅依据明确日期判断，不将长期未更新直接认定为失效。',
};
export const scheduleNames = {
  morning: '早间建议',
  evening: '晚间复盘',
  revisit: '未解决问题',
  stale: '资料复核',
} as const;
export function quietNow(time: string, from?: string, to?: string) {
  if (!from || !to || from === to) return false;
  return from < to ? time >= from && time < to : time >= from || time < to;
}
export type ReportPeriod = { first: string; last: string };
export type ReportChoice = 'today' | 'week' | 'seven' | 'month' | 'custom';
export function reportDates(
  choice: Exclude<ReportChoice, 'custom'>,
  now = new Date(),
): ReportPeriod {
  const end = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const last = end.toISOString().slice(0, 10);
  if (choice === 'week') end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() + 6) % 7));
  else if (choice === 'seven') end.setUTCDate(end.getUTCDate() - 6);
  else if (choice === 'month') end.setUTCDate(1);
  return { first: end.toISOString().slice(0, 10), last };
}
