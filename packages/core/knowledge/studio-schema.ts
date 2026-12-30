import type { AppDatabase } from '../db.js';

// Archive obsolete sections under their original scope and version without
// copying active projects, reading history or relations into the archive.
export function initializeStudio(db: AppDatabase) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS personal_studio(scope TEXT PRIMARY KEY, version INTEGER NOT NULL, payload TEXT NOT NULL)',
  );
  const legacy = `CASE WHEN json_valid(payload) THEN
    json_type(payload, '$.databases') = 'array' OR json_type(payload, '$.layout') = 'array' END`;
  if (!db.prepare(`SELECT 1 FROM personal_studio WHERE ${legacy} LIMIT 1`).get()) return;
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS personal_studio_archive(
        scope TEXT NOT NULL, version INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY(scope, version)
      );
      INSERT INTO personal_studio_archive(scope, version, payload)
        SELECT scope, version, json_object(
          'databases', payload -> '$.databases', 'layout', payload -> '$.layout'
        ) FROM personal_studio WHERE ${legacy}
          AND (json_array_length(payload, '$.databases') > 0 OR json_array_length(payload, '$.layout') > 0);
      UPDATE personal_studio SET payload=json_remove(payload, '$.databases', '$.layout'), version=version+1
        WHERE ${legacy};
    `);
  }).immediate();
}
