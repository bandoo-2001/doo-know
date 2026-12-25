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
  weekly: '根据最近七天的资料生成周报，列出成果、风险与下周计划。',
  organize: '建议标题、标签、归档位置和相关笔记。',
  review: '检查重复笔记、矛盾和过时内容，列出需要核对的原文。',
  blog: '根据笔记生成可供编辑的博客草稿。',
};
export function answerStream(
  id: string,
  selected: number[],
  signal: AbortSignal,
  update: (chunk: string) => void,
) {
  return api<{ turn: AiTurn; conversation: string }>(
    '/api/ai/answer',
    'POST',
    { id, selected },
    {
      timeoutMs: 145000,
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
  );
}
