import type { ToDooDateTime } from './to-doo-contracts.js';

export type StudioPlanTiming = {
  start: ToDooDateTime;
  durationMinutes: number;
  dateEndExclusive?: string | null;
};
export type StudioPlanEntry = StudioPlanTiming & {
  blockId: string;
  taskId: string;
  occurrenceId: string;
  title: string;
  previous: StudioPlanTiming | null;
  state: 'ready' | 'changed' | 'deleted' | 'unavailable' | 'undone' | 'skipped';
};
export type StudioPlanBatch = {
  id: string;
  appliedAt: string;
  undoRequestId: string;
  undone: boolean;
  entries: StudioPlanEntry[];
};
export type StudioPlanPage = { batches: StudioPlanBatch[]; before?: number };
