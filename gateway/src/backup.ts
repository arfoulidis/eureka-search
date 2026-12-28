import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Remove oldest files/directories matching prefix+suffix, keeping at least `keep` newest entries. */
export function pruneBackups(
  dir: string,
  prefix: string,
  suffix: string,
  keep: number,
  onError?: (err: unknown, target: string) => void,
): number {
  let removed = 0;
  let entries: string[];
  try {
    entries = readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && f.endsWith(suffix))
      .sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') onError?.(err, dir);
    return 0;
  }
  for (const old of entries.slice(0, Math.max(0, entries.length - Math.max(1, keep)))) {
    const target = join(dir, old);
    try {
      rmSync(target, { recursive: true, force: true });
      removed++;
    } catch (err) {
      onError?.(err, target);
    }
  }
  return removed;
}
