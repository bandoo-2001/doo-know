import type { AiTask, AiTurn } from '../../../../shared/ai-contracts';
import { api } from '../../api';

export type TrackedTask = {
  id: string;
  revision: string;
  title: string;
  status: string;
  date: string | null;
  linked: boolean;
};
type Resolution = {
  task?: TrackedTask;
  matches?: TrackedTask[];
  total?: number;
  warning?: string;
  replayed?: boolean;
};
export type Proposal = AiTask & {
  slot: number;
  checked: boolean;
  created: boolean;
  requestId: string;
  match: Resolution;
};
export function proposedTasks(turn: AiTurn): Proposal[] {
  return turn.tasks.map((v, slot) => ({
    ...v,
    slot,
    checked: true,
    created: false,
    requestId: 'ai-' + turn.id + '-' + slot,
    match: {},
  }));
}
export function meetingItem(turn: AiTurn, item: Proposal) {
  const cited = turn.sources.find((s) => s.index === item.source);
  const id = cited?.officeId || cited?.noteId;
  return {
    slot: item.slot,
    title: item.title.trim(),
    date: item.date || undefined,
    source:
      id && cited
        ? {
            kind: cited.officeId ? 'office' : cited.kind === 'selection' ? 'selection' : 'note',
            id,
            hash: cited.hash,
            line: cited.line,
          }
        : undefined,
  };
}
export function taskLabel(task: TrackedTask) {
  const statuses: Record<string, string> = {
    todo: '待办',
    doing: '进行中',
    done: '已完成',
    blocked: '受阻',
    cancelled: '已取消',
    skipped: '已跳过',
    archived: '已归档',
  };
  return (
    task.title +
    ' · ' +
    (statuses[task.status] || '待核对') +
    ' · ' +
    (task.date || '未设截止日期') +
    ' · ' +
    task.id.slice(0, 8)
  );
}
const endpoint = '/api/to-doo/meeting-tasks';
type Review = {
  scope: string;
  minutes: { id: string; title: string } | null;
  noteRequest: string;
  items: ({ slot: number } & Resolution)[];
};
function accept(item: Proposal, resolution: Resolution) {
  item.match = resolution;
  item.created = !!resolution.task;
}
/** One server-bound owner/library/dataset per mounted answer. Never silently
 * rebind an open proposal following logout or a workspace switch. */
export function meetingSession(turn: AiTurn) {
  let scope = '';
  async function review(items: Proposal[], saved: string) {
    const result = await api<Review>(endpoint, 'POST', {
      action: 'review',
      turn: turn.id,
      items: items.filter((item) => item.title.trim()).map((item) => meetingItem(turn, item)),
    });
    if ((scope && scope !== result.scope) || (saved && saved !== result.minutes?.id))
      throw Error('工作区或会议纪要已经变化，请重新打开并核对。');
    scope = result.scope;
    for (const record of result.items) {
      const item = items.find((p) => p.slot === record.slot);
      if (item) accept(item, record);
    }
    return result;
  }
  async function apply(item: Proposal, saved: string, existing?: TrackedTask) {
    if (!scope) throw Error('请先刷新会议任务关联。');
    const result = await api<Resolution>(endpoint, 'POST', {
      action: existing ? 'link' : 'create',
      turn: turn.id,
      scope,
      minutesId: saved || null,
      item: meetingItem(turn, item),
      ...(existing ? { taskId: existing.id, revision: existing.revision } : {}),
    });
    if (!result.task && !result.matches?.length)
      throw Error('没有收到任务回执，请刷新会议关联后核对。');
    accept(item, result);
    return result;
  }
  return { review, apply };
}
