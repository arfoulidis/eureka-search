import type { Typesense } from './client.js';
import { productSchema, productsAlias, taxonomySchema, taxonomiesAlias, versionedName } from './schema.js';

/** Create tenant collections + aliases when missing. Idempotent. */
export async function ensureTenant(ts: Typesense, tenant: string): Promise<void> {
  for (const [alias, schema] of [
    [productsAlias(tenant), productSchema],
    [taxonomiesAlias(tenant), taxonomySchema],
  ] as const) {
    if (await ts.aliasTarget(alias)) continue;
    const name = versionedName(alias);
    await ts.createCollection(schema(name));
    await ts.setAlias(alias, name);
  }
}

/** Step 1: new timestamped collection. Alias keeps serving the old one. */
export async function startReindex(ts: Typesense, tenant: string): Promise<string> {
  const name = versionedName(productsAlias(tenant));
  await ts.createCollection(productSchema(name));
  return name;
}

/**
 * Replace the whole taxonomy collection (small: categories + brands), so renamed/deleted terms vanish.
 * Build new collection, import, swap alias, drop old. On failure the new one is dropped, alias untouched.
 */
export async function replaceTaxonomies(ts: Typesense, tenant: string, docs: object[]) {
  const alias = taxonomiesAlias(tenant);
  const name = versionedName(alias);
  await ts.createCollection(taxonomySchema(name));
  try {
    const n = docs.length ? await ts.importDocs(name, docs) : 0;
    const old = await ts.aliasTarget(alias);
    await ts.setAlias(alias, name);
    if (old && old !== name) await ts.dropCollection(old);
    return n;
  } catch (e) {
    await ts.dropCollection(name).catch(() => undefined);
    throw e;
  }
}

/** Abort: drop the half-built collection, alias untouched. */
export const abortReindex = (ts: Typesense, collection: string) => ts.dropCollection(collection);

/**
 * Step 3: verify doc count, atomically repoint alias, drop old collection.
 * Throws (alias untouched, new collection kept for inspection) on count mismatch.
 */
export async function finishReindex(ts: Typesense, tenant: string, collection: string, expected: number) {
  const alias = productsAlias(tenant);
  if (!collection.startsWith(`${alias}_`)) throw new Error('collection does not belong to tenant');
  const indexed = await ts.collectionCount(collection);
  if (indexed !== expected) throw new Error(`reindex verify failed: indexed ${indexed}, expected ${expected}`);
  const old = await ts.aliasTarget(alias);
  await ts.setAlias(alias, collection);
  if (old && old !== collection) await ts.dropCollection(old);
  return { collection, count: indexed, previous: old };
}

/** Whole flow in one call (used by tests and small catalogs). */
export async function reindexProducts(
  ts: Typesense,
  tenant: string,
  batches: AsyncIterable<object[]> | Iterable<object[]>,
  expected?: number,
) {
  const next = await startReindex(ts, tenant);
  try {
    let count = 0;
    for await (const b of batches) count += await ts.importDocs(next, b);
    return await finishReindex(ts, tenant, next, expected ?? count);
  } catch (e) {
    await abortReindex(ts, next).catch(() => undefined);
    throw e;
  }
}
