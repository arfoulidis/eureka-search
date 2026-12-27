import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Remove oldest files/directories matching prefix+suffix, keeping at least `keep` newest entries. */
export function pruneBackups(dir: string, prefix: string, suffix: string, keep: number): number {
  let removed = 0;
  try {
    const entries = readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith(suffix))
      .sort();
    for (const old of entries.slice(0, Math.max(0, entries.length - Math.max(1, keep)))) {
      rmSync(join(dir, old), { recursive: true, force: true });
      removed++;
    }
  } catch {
    // directory may not exist yet or be inaccessible from this container
  }
  return removed;
}
