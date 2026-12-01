import { randomUUID } from 'node:crypto';
import { workspaceProcess } from './workspace/gate.js';
import Database from 'better-sqlite3';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { migrateKnowledge } from './indexing/schema.js';
import { migrateCollections } from './collections/source.js';
import { migrateBlog } from './blog/schema.js';
import { migrateOrganization } from './organization/schema.js';
import { initializeDiagramDocuments } from './knowledge/diagram-document-schema.js';
import { initializeRevisionContext } from './knowledge/revision-context.js';
import { CONTENT_MATCH_RANK, filenameMatchRank } from '../../shared/search-matching.js';
export function openDatabase(
  dataRoot: string,
  role: 'utility' | 'server' | 'file-worker' | 'index-worker' = 'utility',
) {
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const path = join(dataRoot, 'app.sqlite');
  const db = new Database(path);
  db.function('dooknow_filename_rank', { deterministic: true }, (path, query) =>
    typeof path === 'string' && typeof query === 'string'
      ? Math.min(filenameMatchRank(path, query) ?? CONTENT_MATCH_RANK, CONTENT_MATCH_RANK)
      : CONTENT_MATCH_RANK,
  );
  db.function('dooknow_search_contains', { deterministic: true }, (value, needle) =>
    typeof value === 'string' && typeof needle === 'string' && value.toLowerCase().includes(needle)
      ? 1
      : 0,
  );
  chmodSync(path, 0o600);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(`CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,path TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1,trash_path TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS active_note_path ON notes(path) WHERE active=1;
 CREATE TABLE IF NOT EXISTS shares(note_id TEXT PRIMARY KEY REFERENCES notes(id),token TEXT UNIQUE NOT NULL,enabled INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS note_favorites(owner_id TEXT NOT NULL,note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,PRIMARY KEY(owner_id,note_id));
 CREATE TABLE IF NOT EXISTS revisions(id TEXT PRIMARY KEY,note_id TEXT NOT NULL REFERENCES notes(id),file TEXT NOT NULL,created_at TEXT NOT NULL,modified_at TEXT NOT NULL,document_type TEXT,payload_format TEXT,logical_path TEXT,content_hash TEXT,resources_manifest TEXT,references_manifest TEXT);
 CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,path TEXT UNIQUE NOT NULL);
 CREATE TABLE IF NOT EXISTS folder_trash(id TEXT PRIMARY KEY,path TEXT NOT NULL,state TEXT NOT NULL,notes_json TEXT NOT NULL,identity TEXT NOT NULL,operation_id TEXT NOT NULL,restore_path TEXT,deleted_at INTEGER NOT NULL,diagram_plan TEXT,assets_json TEXT);
 CREATE TABLE IF NOT EXISTS library_file_trash(id TEXT PRIMARY KEY,path TEXT NOT NULL,trash_path TEXT NOT NULL,deleted_at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS maintenance(id INTEGER PRIMARY KEY CHECK(id=1),active INTEGER NOT NULL);
 INSERT OR IGNORE INTO maintenance VALUES(1,0);`);
  const shareColumns = db.prepare('PRAGMA table_info(shares)').all() as { name: string }[];
  if (!shareColumns.some((column) => column.name === 'permission'))
    db.exec(
      "ALTER TABLE shares ADD COLUMN permission TEXT NOT NULL DEFAULT 'view' CHECK(permission IN ('view','edit'))",
    );
  if (!shareColumns.some((column) => column.name === 'expires_at'))
    db.exec('ALTER TABLE shares ADD COLUMN expires_at INTEGER');
  if (!shareColumns.some((column) => column.name === 'allow_diagram_source'))
    db.exec(
      'ALTER TABLE shares ADD COLUMN allow_diagram_source INTEGER NOT NULL DEFAULT 0 CHECK(allow_diagram_source IN (0,1))',
    );
  if (!shareColumns.some((column) => column.name === 'policy_revision'))
    db.exec('ALTER TABLE shares ADD COLUMN policy_revision INTEGER NOT NULL DEFAULT 1');
  migrateKnowledge(db);
  migrateCollections(db);
  migrateBlog(db);
  migrateOrganization(db);
  initializeDiagramDocuments(db);
  initializeRevisionContext(db);
  db.exec(
    'CREATE TABLE IF NOT EXISTS database_processes(id TEXT PRIMARY KEY,pid INTEGER NOT NULL,process_start TEXT NOT NULL,role TEXT NOT NULL,started_at INTEGER NOT NULL)',
  );
  const identity = workspaceProcess(),
    connectionId = randomUUID();
  db.prepare('INSERT INTO database_processes VALUES(?,?,?,?,?)').run(
    connectionId,
    identity.pid,
    identity.start,
    role,
    Date.now(),
  );
  const nativeClose = db.close.bind(db);
  db.close = () => {
    try {
      if (db.open) db.prepare('DELETE FROM database_processes WHERE id=?').run(connectionId);
    } finally {
      nativeClose();
    }
    return db;
  };
  return db;
}
export type AppDatabase = ReturnType<typeof openDatabase>;
