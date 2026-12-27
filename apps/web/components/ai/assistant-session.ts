import { markRaw, ref, shallowRef } from 'vue';
import type {
  AiJob,
  AiLaunch,
  AiPreview,
  AiScope,
  AiTurn,
  ProjectFocus,
} from '../../../../shared/ai-contracts';
import type { CapturedText } from '../../ai';

export function createAssistantSession(scope: AiScope, folder: string) {
  return markRaw({
    scope: ref(scope),
    dir: ref(folder),
    model: ref(''),
    job: ref<AiJob>('ask'),
    question: ref(''),
    project: ref<ProjectFocus>(),
    meeting: ref(false),
    includeTasks: ref(false),
    includeMemory: ref(false),
    includeHistory: ref(true),
    temporary: ref(false),
    conversation: ref<string>(),
    turns: ref<AiTurn[]>([]),
    before: ref<number>(),
    // A search jump may leave a gap between the target and the newest page.
    gap: ref<{ start:number; before:number; boundaryId:string }>(),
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
