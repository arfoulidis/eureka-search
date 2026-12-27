import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(path = process.env.DB_PATH ?? ':memory:'): DatabaseSync {
  if (path !== ':memory:') {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS search_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL,
      day TEXT NOT NULL,
      ts INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      query_norm TEXT NOT NULL,
      found INTEGER,
      native_found INTEGER,
      clicked_id TEXT,
      position INTEGER,
      prev_query TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_events_tenant_day ON search_events (tenant_id, day, event_type);
    CREATE INDEX IF NOT EXISTS idx_events_ts ON search_events (ts);

    CREATE TABLE IF NOT EXISTS daily_stats (
      tenant_id TEXT NOT NULL,
      day TEXT NOT NULL,
      searches INTEGER NOT NULL DEFAULT 0,
      zero_results INTEGER NOT NULL DEFAULT 0,
      clicks INTEGER NOT NULL DEFAULT 0,
      reformulations INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, day)
    );

    CREATE TABLE IF NOT EXISTS tenant_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rules_tenant_kind ON tenant_rules (tenant_id, kind);
  `);

  // Non-destructive migration for existing production SQLite DBs
  const cols = (db.prepare('PRAGMA table_info(search_events)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!cols.includes('native_found')) {
    db.exec('ALTER TABLE search_events ADD COLUMN native_found INTEGER');
  }
  return db;
}
