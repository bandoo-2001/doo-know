export type OrganizationAction =
  | { type: 'create_directory'; parentId: string | null; name: string }
  | {
      type: 'move_note';
      noteId: string;
      toDirectoryId: string | null;
      fileName: string;
      expectedModifiedAt: string;
      expectedContentHash: string;
    }
  | {
      type: 'move_directory';
      directoryId: string;
      toDirectoryId: string | null;
      name: string;
      expectedSubtreeRevision: string;
      updateReferences?: boolean;
    };
export type OrganizationContext = {
  libraryId: string;
  bindingVersion: number;
  structureRevision: string;
  inboxDirectoryId: string | null;
  limits: {
    actions: number;
    files: number;
    directories: number;
    bodyBytes: number;
    assetBytes: number;
  };
};
export type DirectoryInfo = {
  id: string;
  path: string;
  parentId: string | null;
  subtreeRevision: string;
  name: string;
  writable: boolean;
  organizable: boolean;
};
export type DirectoryListInput = { parentId?: string | null; cursor?: string; limit?: number };
export type DirectoryPage = {
  libraryId: string;
  structureRevision: string;
  items: DirectoryInfo[];
  nextCursor?: string;
};
export type OrganizeInput = {
  requestId: string;
  libraryId: string;
  expectedStructureRevision: string;
  actions: OrganizationAction[];
};
export type OrganizationResult = {
  operationId: string;
  libraryId: string;
  structureRevision: string;
  changes: Array<{ type: string; id: string; from?: string; to: string }>;
  indexState: 'pending' | 'ready';
  undoAvailable: boolean;
};
export type ReferenceIssue = { sourcePath: string; line?: number; reason: string };
export function referenceIssueMessage(issue?: ReferenceIssue) {
  if (!issue) return '无法自动更新部分引用。请检查文档中的相对链接，保存后重试。';
  return `「${issue.sourcePath}」${issue.line ? `第 ${issue.line} 行` : ''}的引用无法更新。${issue.reason}`;
}
export type OrganizationOperation = {
  operationId: string;
  requestId: string;
  kind: string;
  status: string;
  result?: OrganizationResult;
  error?: { code: string; retryable: boolean; reference?: ReferenceIssue };
  previewRequired?: {
    planId: string;
    operationId?: string;
    totalCount?: number;
    nextCursor?: string;
    documents: Array<{
      noteId: string;
      role: 'primary' | 'embedded';
      documentHash: string;
      sourceHash: string;
      renderHash: string;
      snapshotId: string;
    }>;
  };
};
export type OrganizationReply = { kind: 'accepted'; operation: OrganizationOperation };
export type HistoryInput = { cursor?: string; limit?: number };
export type HistoryPage = { items: OrganizationOperation[]; nextCursor?: string };
export type UndoOrganizationInput = { operationId: string; requestId: string };
