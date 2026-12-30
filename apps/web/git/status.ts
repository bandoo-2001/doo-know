import { computed, shallowRef } from 'vue';
import { indexGitDecorations } from './decoration';
import { featureAction, features } from '../features';

type GitStatus = {
  repository: 'ready' | 'missing' | 'unavailable';
  branch?: string;
  code?: string;
  changes?: { path: string; code: string }[];
  pending?: { operationId: string; commit?: string; requestId: string; phase: string }[];
};
export const gitStatus = shallowRef<GitStatus>();
const gitEnabled = computed(() => features.value.git?.state === 'enabled');
const changes = computed(() => (gitEnabled.value ? gitStatus.value?.changes : undefined));
export const gitDecorations = computed(() => indexGitDecorations(changes.value ?? []));
let pending: Promise<void> | undefined;
let epoch = 0;

export function refreshGitStatus() {
  if (features.value.git?.state !== 'enabled') return Promise.resolve();
  if (pending) return pending;
  const generation = epoch;
  pending = featureAction<GitStatus>('git', 'provider', 'git.status', {})
    .then((result) => {
      if (generation !== epoch || !gitEnabled.value) return;
      const previous = gitStatus.value?.changes;
      if (
        previous &&
        previous.length === result.changes?.length &&
        previous.every(
          (entry, i) =>
            entry.path === result.changes![i].path && entry.code === result.changes![i].code,
        )
      )
        result.changes = previous;
      gitStatus.value = result;
    })
    .finally(() => {
      if (generation === epoch) pending = undefined;
    });
  return pending;
}

// File moves require exclusive access. Let an existing status read finish
// before enabling confirmation, without starting another read or retrying a write.
export async function waitForGitStatusRead() {
  await pending?.catch(() => {});
}

export function clearGitStatus() {
  epoch++;
  pending = undefined;
  gitStatus.value = undefined;
}
