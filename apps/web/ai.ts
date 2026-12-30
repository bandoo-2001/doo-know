import { api } from './api';
import type { AiPacket, AiTurn, AiJob } from '../../shared/ai-contracts';
export type CapturedText = {
  text: string;
  line: number;
  replace: (value: string) => Promise<boolean>;
};
export const aiPrompts: Record<AiJob, string> = {
  ask: '',
  chat: '',
  polish: '让选中文字更自然、简洁，保持原意。',
  expand: '扩写这段话，补充必要的解释。',
  translate: '请把选段翻译成英文。',
  explain: '解释这段内容，给一个简单的例子。',
  tasks: '从会议记录中提取待办和明确约定的截止日期。',
  plan: '结合近期笔记、待办和日程，今天应该优先做什么？',
  weekly: '根据所选周期复盘，区分计划与实际完成，列出风险和后续安排。',
  organize: '建议标题、标签、归档位置和相关笔记。',
  review: '检查重复笔记、矛盾和过时内容，列出需要核对的原文。',
  blog: '根据笔记生成可供编辑的博客草稿。',
};
export function answerStream(
  id: string,
  selected: number[],
  signal: AbortSignal,
  update: (chunk: string) => void,
  research?: { calls: number; progress: (step: number, total: number, question: string) => void },
  background = false,
) {
  return api<{ turn: AiTurn; conversation: string }>(
    '/api/ai/answer',
    'POST',
    { id, selected, approvedCalls: research?.calls, background: background || undefined },
    {
      timeoutMs: research ? research.calls * 120000 + 30000 : 145000,
      signal,
      async readStream(stream) {
        const reader = stream.getReader(),
          decoder = new TextDecoder();
        let buffer = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) throw Error('回答中断，请查看会话记录后重试');
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop()!;
            for (const line of lines) {
              if (!line) continue;
              const item = JSON.parse(line) as AiPacket;
              if ('progress' in item)
                research?.progress(item.progress.step, item.progress.total, item.progress.question);
              if ('error' in item) throw Error(item.error);
              if ('done' in item && item.conversation)
                return { turn: item.done, conversation: item.conversation };
              if ('delta' in item) update(item.delta);
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      },
    },
  ).catch(async (error) => {
    if (signal.aborted) throw error;
    // A lost final packet must never cause a second provider call.
    const receipt = await api<{ state: string; turn?: AiTurn; conversation?: string }>(
      '/api/ai/answer/' + id,
      'GET',
      undefined,
      { signal, timeoutMs: 5000 },
    ).catch(() => undefined);
    if (receipt?.state === 'done' && receipt.turn && receipt.conversation)
      return { turn: receipt.turn, conversation: receipt.conversation };
    if (background && receipt?.state === 'running') return reconnectAnswer(id, signal, () => {});
    if (receipt?.state === 'running')
      throw Error('原请求仍在生成，请稍后查看会话历史，避免重复计费。');
    throw error;
  });
}

export async function reconnectAnswer(
  id: string,
  signal: AbortSignal,
  update: (text: string) => void,
) {
  while (true) {
    signal.throwIfAborted();
    const state = await api<{ state: string; turn?: AiTurn; conversation?: string; text?: string }>(
      '/api/ai/answer/' + id,
      'GET',
      undefined,
      { signal },
    );
    if (state.state === 'done' && state.turn && state.conversation)
      return { turn: state.turn, conversation: state.conversation };
    if (state.state !== 'running') throw Error('上次生成未完成。没有自动重发，请核对会话记录。');
    update(state.text || '');
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
}
