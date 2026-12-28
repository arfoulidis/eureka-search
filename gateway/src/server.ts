import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { AnalyticsStore } from './analytics.js';
import { buildApp } from './app.js';
import { pruneBackups } from './backup.js';
import { openDb } from './db.js';
import { TenantRegistry, loadTenants } from './tenants.js';
import { Typesense } from './typesense/client.js';
import { ensureTenant } from './typesense/reindex.js';

const execFileAsync = promisify(execFile);

const url = process.env.TYPESENSE_URL ?? 'http://localhost:8108';
const apiKey = process.env.TYPESENSE_API_KEY;
if (!apiKey) throw new Error('TYPESENSE_API_KEY required');

const tenantsFile = process.env.TENANTS_FILE ?? './tenants.json';
const dbPath = process.env.DB_PATH ?? './data/eureka.db';
const snapshotDir = process.env.TYPESENSE_SNAPSHOT_DIR ?? '/snapshots';
const snapshotHostDir = process.env.TYPESENSE_SNAPSHOT_LOCAL_DIR ?? (process.env.DB_BACKUP_DIR ? dirname(process.env.DB_BACKUP_DIR) : snapshotDir);
const dbBackupDir = process.env.DB_BACKUP_DIR ?? (dbPath === ':memory:' ? '' : join(dirname(dbPath), 'backups'));
const backupRetention = Math.max(1, Number(process.env.BACKUP_RETENTION_DAYS ?? 7));
const backupSyncCmd = process.env.BACKUP_SYNC_CMD?.trim() ?? '';

const ts = new Typesense({ url, apiKey });
const tenants = new TenantRegistry(loadTenants(tenantsFile));
for (const t of tenants.all()) await ensureTenant(ts, t.id);

const db = openDb(dbPath);
const analytics = new AnalyticsStore(db);
analytics.purgeExpired(90);

const reloadTenants = async () => {
  const prevIds = new Set(tenants.all().map((t) => t.id));
  const next = loadTenants(tenantsFile);
  const active = next.filter((t) => t.active);
  for (const t of active) await ensureTenant(ts, t.id);
  tenants.replace(next);
  const added = active.map((t) => t.id).filter((id) => !prevIds.has(id));
  return { count: active.length, added };
};

const runBackup = async () => {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const snapshot = `${snapshotDir.replace(/\/+$/, '')}/ts-${stamp}`;
  const onPruneError = (err: unknown, target: string) => app.log.warn({ err, target }, 'backup prune failed');
  await ts.snapshot(snapshot);
  const prunedSnapshots = pruneBackups(snapshotHostDir, 'ts-', '', backupRetention, onPruneError);

  let dbBackup: string | null = null;
  let prunedDbs = 0;
  if (dbBackupDir && dbPath !== ':memory:') {
    mkdirSync(dbBackupDir, { recursive: true });
    dbBackup = join(dbBackupDir, `eureka-${stamp}.db`);
    analytics.backupTo(dbBackup);
    prunedDbs = pruneBackups(dbBackupDir, 'eureka-', '.db', backupRetention, onPruneError);
  }

  let offboxSynced = false;
  if (backupSyncCmd) {
    try {
      await execFileAsync('/bin/sh', ['-c', backupSyncCmd], { timeout: 120_000 });
      offboxSynced = true;
    } catch (err) {
      app.log.error({ err }, 'off-box backup sync failed');
    }
  }
  return { snapshot, dbBackup, prunedSnapshots, prunedDbs, offboxSynced };
};

const app = buildApp({
  ts,
  tenants,
  analytics,
  adminKey: process.env.ADMIN_API_KEY,
  reloadTenants,
  runBackup,
});

const purgeTimer = setInterval(() => analytics.purgeExpired(90), 24 * 60 * 60 * 1000);
purgeTimer.unref();

const backupTimer =
  process.env.AUTO_BACKUP === 'false'
    ? null
    : setInterval(() => {
        void runBackup().catch((err) => app.log.error({ err }, 'scheduled backup failed'));
      }, 24 * 60 * 60 * 1000);
backupTimer?.unref();

process.on('SIGHUP', () => {
  void reloadTenants()
    .then((r) => app.log.info(r, 'tenants reloaded via SIGHUP'))
    .catch((err) => app.log.error({ err }, 'SIGHUP tenant reload failed'));
});

let closing = false;
const shutdown = async (sig: string) => {
  if (closing) return;
  closing = true;
  app.log.info({ sig }, 'shutting down gracefully');
  clearInterval(purgeTimer);
  if (backupTimer) clearInterval(backupTimer);
  try {
    await app.close();
  } finally {
    db.close();
  }
  process.exit(0);
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
