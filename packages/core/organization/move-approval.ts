import type { AppConfig } from '../../../shared/contracts.js';
import type { AppDatabase } from '../db.js';
import { remoteAuthGeneration } from '../auth/remote-auth.js';
import { fail } from '../knowledge/errors.js';
import { sha256 } from '../knowledge/operations.js';
import { hasActiveShare } from '../share-policy.js';
import type { OrganizationManifest } from './plan.js';

// This value is issued by the server, outside OrganizeInput. It must survive
// queuing, process restarts and diagram preparation without storing note bodies.
export type MoveApproval = {
  owner: string;
  scope: string;
  expires: number;
  changes: string;
  versions: string;
  batch?: string;
};

export function moveAuthority(config: AppConfig, db: AppDatabase) {
  const version = db
    .prepare('SELECT binding_version FROM platform_settings WHERE id=1')
    .pluck()
    .get();
  const binding = JSON.stringify([config.knowledgeRoot, version ?? 0]);
  const root = db.prepare("SELECT value FROM index_meta WHERE key='root_identity'").pluck().get();
  const scope = sha256(JSON.stringify([binding, root, remoteAuthGeneration(db)]));
  return { binding, scope };
}

export function privateMoves(db: AppDatabase, binding: string, manifest: OrganizationManifest) {
  const folders = db
    .prepare(
      'SELECT folder FROM resource_sites WHERE binding=? AND (expiresAt IS NULL OR expiresAt>?)',
    )
    .pluck()
    .all(binding, Date.now()) as string[];
  const published = (path: string) =>
    folders.some((folder) => path === folder || path.startsWith(folder + '/'));
  if (!manifest.objects.length) fail(409, 'AI_STALE', '没有待移动的笔记，请重新预览');
  return manifest.objects.map((file) => {
    if (file.kind !== 'file' || !file.note || !file.before.hash || !file.afterHash)
      fail(409, 'AI_MOVE_SCOPE', '目录整理包含笔记以外的改动，请单独核对');
    if (hasActiveShare(db, file.id) || published(file.from) || published(file.to))
      fail(409, 'AI_PUBLISHED', '涉及已分享笔记或公开目录，请单独核对「' + file.from + '」');
    return file;
  });
}

export function moveFingerprint(
  manifest: OrganizationManifest,
  files: ReturnType<typeof privateMoves>,
) {
  const ordered = files.slice().sort((a, b) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1));
  // Undo has its own full inventory/evidence checks and must invert exactly
  // the same paths and contents, even if it came from the operations page.
  const changes = ordered.map((file) =>
    manifest.undoOf
      ? [file.id, file.to, file.from, file.afterHash, file.before.hash]
      : [file.id, file.from, file.to, file.before.hash, file.afterHash],
  );
  return {
    changes: sha256(JSON.stringify([manifest.libraryId, manifest.bindingVersion, changes])),
    versions: sha256(JSON.stringify(ordered.map((file) => file.before))),
  };
}

export function verifyMoveApproval(
  config: AppConfig,
  db: AppDatabase,
  manifest: OrganizationManifest,
  approval: MoveApproval,
) {
  const { binding, scope } = moveAuthority(config, db);
  if (scope !== approval.scope || (!manifest.undoOf && Date.now() >= approval.expires))
    fail(409, 'AI_EXPIRED', '审批已过期或资料库已变更，请重新预览');
  const actual = moveFingerprint(manifest, privateMoves(db, binding, manifest));
  if (
    actual.changes !== approval.changes ||
    (!manifest.undoOf && actual.versions !== approval.versions)
  )
    fail(409, 'AI_STALE', '笔记、目录或关联引用已变化，请重新预览');
}
