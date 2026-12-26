export type SharePermission = 'view' | 'edit';
export type ShareState = 'private' | 'active' | 'expired' | 'revoked';

export interface ShareOptions {
  allowDiagramSource?: boolean;
  permission?: SharePermission;
  expiresAt?: string | null;
}

export interface ShareStatus {
  allowDiagramSource?: boolean;
  enabled: boolean;
  state: ShareState;
  permission: SharePermission;
  expiresAt: string | null;
  token?: string;
  url?: string;
  editSupported: boolean;
  editUnavailableReason?: string;
}

export interface PublicShareAccess {
  allowDiagramSource?: boolean;
  permission: SharePermission;
  expiresAt: string | null;
  canEdit: boolean;
  editUnavailableReason?: string;
}

export interface PublicShareSource extends PublicShareAccess {
  title: string;
  content: string;
  modifiedAt: string;
  documentType: 'markdown';
}

export interface ShareSaveInput {
  content: string;
  expectedModifiedAt: string;
  requestId: string;
}

export interface ShareSaveReply {
  saved: true;
  modifiedAt: string;
  updatedAt: string;
}

export type SharePageState =
  | { kind: 'missing' | 'error' | 'preparing' }
  | (PublicShareAccess & {
      kind: 'ready';
      title: string;
      updatedAt: string;
      headings: { id: string; text: string }[];
      large?: boolean;
      nextCursor?: string;
    });

export type SharePage =
  | Exclude<SharePageState, { kind: 'ready' }>
  | (Extract<SharePageState, { kind: 'ready' }> & { html: string });
