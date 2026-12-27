import type {
  ToDooCommandResult,
  ToDooEntityMap,
  ToDooService,
} from '../../../shared/to-doo-contracts.js';
import type { StudioPlanTiming } from '../../../shared/to-doo-studio-plans.js';
import { toDooError } from './store.js';

export type StudioUndoRow = {
  blockId: string;
  writtenRevision: string;
  taskId: string;
  occurrenceId: string;
  previous: StudioPlanTiming | null;
};
export type StudioUndo = {
  requestId: string;
  batchId: string;
  datasetId: string;
  scope: string;
  rows: StudioUndoRow[];
};

// Only the server can supply before-images and written revisions. This is not
// a command exposed to the ordinary commands, import or MCP endpoints.
type Writer = (input: StudioUndo) => ToDooCommandResult;
const writers = new WeakMap<ToDooService, Writer>();
export function registerStudioUndo(service: ToDooService, writer: Writer) {
  writers.set(service, writer);
}
export function undoStudioPlan(service: ToDooService, input: StudioUndo) {
  const writer = writers.get(service);
  if (!writer) toDooError('当前服务暂不能撤销排期', 503);
  return writer(input);
}

export function studioUndoStatus(
  entry: StudioUndoRow,
  block?: ToDooEntityMap['timeBlock'],
  occurrence?: ToDooEntityMap['occurrence'],
  task?: ToDooEntityMap['task'],
) {
  if (!block || block.deletedAt) return 'deleted';
  if (block.revision !== entry.writtenRevision || block.occurrenceId !== entry.occurrenceId)
    return 'changed';
  if (
    !occurrence ||
    occurrence.deletedAt ||
    occurrence.taskId !== entry.taskId ||
    !task ||
    task.deletedAt
  )
    return 'unavailable';
  return 'ready';
}
