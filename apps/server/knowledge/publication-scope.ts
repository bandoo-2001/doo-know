import { createHash, randomUUID } from 'node:crypto';
import type { AppDatabase } from '../../../packages/core/db.js';
import { remoteAuthGeneration } from '../../../packages/core/auth/remote-auth.js';
import { HttpError } from '../../../packages/core/errors.js';

export type PublicationScope = { binding: string; stamp: string };
export const digestScope = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

// An owner can still inspect their saved data after a password reset, but a
// public grant must belong to the current root and authorization generation.
// Remember the last active identity so A -> B -> A cannot reopen old access.
export function publicationScope(db: AppDatabase, getBinding: () => string, origin: string) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS publication_epoch(id INTEGER PRIMARY KEY CHECK(id=1),identity TEXT NOT NULL,stamp TEXT NOT NULL)',
  );
  const hasTable = (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const metadata = hasTable('index_meta');
  const maintenance = hasTable('maintenance')
    ? db.prepare('SELECT active FROM maintenance WHERE id=1').pluck()
    : undefined;
  const root = metadata
    ? db.prepare("SELECT value FROM index_meta WHERE key='root_identity'").pluck()
    : undefined;
  const current = db.prepare('SELECT identity,stamp FROM publication_epoch WHERE id=1');
  const replace = db.prepare(
    'INSERT INTO publication_epoch VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET identity=excluded.identity,stamp=excluded.stamp WHERE identity<>excluded.identity',
  );
  return (): PublicationScope => {
    if (maintenance?.get()) throw new HttpError(503, '维护中，请稍后重试');
    const binding = getBinding();
    const identity = digestScope(
      binding,
      origin,
      root?.get() ?? null,
      metadata ? remoteAuthGeneration(db) : 0,
    );
    let saved = current.get() as { identity: string; stamp: string } | undefined;
    if (saved?.identity !== identity) {
      replace.run(identity, randomUUID());
      saved = current.get() as { identity: string; stamp: string } | undefined;
    }
    if (!saved || saved.identity !== identity) throw new HttpError(409, '绑定已变更，请刷新页面');
    return { binding, stamp: saved.stamp };
  };
}
