import { markRaw, ref, shallowRef } from 'vue';
import type {
  AiJob,
  AiLaunch,
  AiThread,
  AiPreview,
  AiScope,
  AiTurn,
  ProjectFocus,
} from '../../../../shared/ai-contracts';
import type { CapturedText } from '../../ai';
import { reportDates, type ReportChoice } from '../../../../shared/assistant-study';
import { createAttachments } from './attachment-session';

export function createAssistantSession(scope: AiScope, folder: string) {
  return markRaw({
    attachments: createAttachments(),
    research: ref<import('../../../../shared/assistant-study').ResearchPlan>(),
    memories: ref<(import('../../../../shared/assistant-study').MemoryRef & { title: string })[]>(
      [],
    ),
    scope: ref(scope),
    dir: ref(folder),
    model: ref(''),
    job: ref<AiJob>('ask'),
    question: ref(''),
    project: ref<ProjectFocus>(),
    meeting: ref(false),
    includeTasks: ref(false),
    taskPicks: ref<{ id: string; title: string }[]>([]),
    includeFocus: ref(false),
    reportChoice: ref<ReportChoice>('seven'),
    reportWindow: ref(reportDates('seven')),
    includeMemory: ref(false),
    includeHistory: ref(true),
    temporary: ref(false),
    conversation: ref<string>(),
    currentThread: ref<AiThread>(),
    turns: ref<AiTurn[]>([]),
    before: ref<number>(),
    // A search jump may leave a gap between the target and the newest page.
    gap: ref<{ start: number; before: number; boundaryId: string }>(),
    preview: ref<AiPreview>(),
    chosen: ref<number[]>([]),
    captures: shallowRef<Record<string, CapturedText>>({}),
    captured: shallowRef<CapturedText>(),
    picked: ref<string[]>([]),
    last: ref(''),
    compare: ref(''),
  });
}

type Handoff = {
  session: ReturnType<typeof createAssistantSession>;
  noteId?: string;
  folder: string;
  dirty: boolean;
  selection?: CapturedText;
};

// Keep selection text and editor callbacks out of URLs, serialized launches and browser storage.
const handoffs = new WeakMap<AiLaunch, Handoff>();
export function shareAssistantSession(value: Handoff): AiLaunch {
  const launch = markRaw<AiLaunch>({ job: value.session.job.value, question: '', noteIds: [] });
  handoffs.set(launch, value);
  return launch;
}
export function readAssistantSession(launch?: AiLaunch) {
  return launch && handoffs.get(launch);
}
