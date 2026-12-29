export interface TypesenseConfig {
  url: string;
  apiKey: string;
  timeoutMs?: number;
  bulkTimeoutMs?: number;
  retries?: number;
}

export class TypesenseError extends Error {
  constructor(public status: number, public body: unknown, path: string) {
    super(`Typesense ${status} on ${path}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
  }
}

type Fetch = typeof fetch;

export class Typesense {
  constructor(private cfg: TypesenseConfig, private fetchFn: Fetch = fetch) {}

  private async raw(
    method: string,
    path: string,
    body?: BodyInit,
    contentType = 'application/json',
    timeoutMs?: number,
    retryable = false,
  ): Promise<unknown> {
    const maxRetries = retryable ? (this.cfg.retries ?? 2) : 0;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.fetchFn(this.cfg.url + path, {
          method,
          headers: { 'X-TYPESENSE-API-KEY': this.cfg.apiKey, 'Content-Type': contentType },
          body,
          signal: AbortSignal.timeout(timeoutMs ?? this.cfg.timeoutMs ?? 5000),
        });
        const text = await res.text();
        let parsed: unknown = text;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          /* import endpoint returns JSONL */
        }
        if (!res.ok) {
          if (attempt < maxRetries && (res.status === 429 || res.status >= 500)) {
            await new Promise((r) => setTimeout(r, 80 * 2 ** attempt));
            continue;
          }
          throw new TypesenseError(res.status, parsed, path);
        }
        return parsed;
      } catch (err) {
        if (err instanceof TypesenseError || attempt >= maxRetries) throw err;
        await new Promise((r) => setTimeout(r, 80 * 2 ** attempt));
      }
    }
  }

  private json(method: string, path: string, body?: unknown, timeoutMs?: number, retryable = method === 'GET') {
    return this.raw(
      method,
      path,
      body === undefined ? undefined : JSON.stringify(body),
      'application/json',
      timeoutMs,
      retryable,
    );
  }

  private get bulkTimeout(): number {
    return this.cfg.bulkTimeoutMs ?? 60_000;
  }

  health() {
    return this.json('GET', '/health');
  }
  createCollection(schema: object) {
    return this.json('POST', '/collections', schema);
  }
  getCollection(name: string) {
    return this.json('GET', `/collections/${encodeURIComponent(name)}`) as Promise<{
      name: string;
      num_documents: number;
      fields: Array<{ name: string; type: string; infix?: boolean; optional?: boolean; facet?: boolean; sort?: boolean }>;
    }>;
  }
  updateCollection(name: string, patch: object) {
    return this.json('PATCH', `/collections/${encodeURIComponent(name)}`, patch, this.bulkTimeout);
  }
  dropCollection(name: string) {
    return this.json('DELETE', `/collections/${encodeURIComponent(name)}`);
  }
  async collectionCount(name: string): Promise<number> {
    const c = (await this.json('GET', `/collections/${encodeURIComponent(name)}`)) as { num_documents: number };
    return c.num_documents;
  }
  /** Alias target collection, or null when the alias does not exist. */
  async aliasTarget(alias: string): Promise<string | null> {
    try {
      const a = (await this.json('GET', `/aliases/${encodeURIComponent(alias)}`)) as { collection_name: string };
      return a.collection_name;
    } catch (e) {
      if (e instanceof TypesenseError && e.status === 404) return null;
      throw e;
    }
  }
  setAlias(alias: string, collection: string) {
    return this.json('PUT', `/aliases/${encodeURIComponent(alias)}`, { collection_name: collection });
  }

  /** Bulk upsert via JSONL. Returns per-line results; throws if any line failed. */
  async importDocs(collection: string, docs: object[], action: 'upsert' | 'create' = 'upsert') {
    const res = (await this.raw(
      'POST',
      `/collections/${encodeURIComponent(collection)}/documents/import?action=${action}`,
      docs.map((d) => JSON.stringify(d)).join('\n'),
      'text/plain',
      this.bulkTimeout,
      action === 'upsert',
    )) as string | { success: boolean; error?: string };
    const lines = typeof res === 'string' ? res.split('\n').filter(Boolean).map((l) => JSON.parse(l) as { success: boolean; error?: string }) : [res];
    const failed = lines.filter((l) => !l.success);
    if (failed.length) throw new Error(`Typesense import: ${failed.length}/${lines.length} failed, first: ${failed[0]!.error}`);
    return lines.length;
  }
  patchDoc(collection: string, id: string, fields: object) {
    return this.json('PATCH', `/collections/${encodeURIComponent(collection)}/documents/${encodeURIComponent(id)}`, fields);
  }
  /** Delete by id; missing doc is not an error. */
  async deleteDoc(collection: string, id: string) {
    try {
      await this.json('DELETE', `/collections/${encodeURIComponent(collection)}/documents/${encodeURIComponent(id)}`);
    } catch (e) {
      if (!(e instanceof TypesenseError && e.status === 404)) throw e;
    }
  }
  /** Batch delete by id in URL-safe chunks. Missing ids are ignored by Typesense. Returns deleted count. */
  async deleteDocs(collection: string, ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    let deleted = 0;
    for (let i = 0; i < ids.length; i += 150) {
      const chunk = ids.slice(i, i + 150);
      const filter = `id:[${chunk.map((id) => '`' + id.replace(/`/g, '') + '`').join(',')}]`;
      const r = (await this.json(
        'DELETE',
        `/collections/${encodeURIComponent(collection)}/documents?filter_by=${encodeURIComponent(filter)}&batch_size=500`,
        undefined,
        this.bulkTimeout,
      )) as { num_deleted: number };
      deleted += r.num_deleted;
    }
    return deleted;
  }
  /** All document ids in a collection (JSONL export, id field only). */
  async exportIds(collection: string): Promise<string[]> {
    const res = await this.raw(
      'GET',
      `/collections/${encodeURIComponent(collection)}/documents/export?include_fields=id`,
      undefined,
      'application/json',
      this.bulkTimeout,
    );
    if (res === null) return [];
    // a single-line export parses as JSON object; multi-line stays a string
    if (typeof res === 'object') return [String((res as { id: string }).id)];
    return String(res)
      .split('\n')
      .filter(Boolean)
      .map((l) => String((JSON.parse(l) as { id: string }).id));
  }
  multiSearch(searches: object[]): Promise<{ results: SearchResult[] }> {
    return this.json('POST', '/multi_search', { searches }, undefined, true) as Promise<{ results: SearchResult[] }>;
  }
  snapshot(path: string) {
    return this.json('POST', `/operations/snapshot?snapshot_path=${encodeURIComponent(path)}`, undefined, this.bulkTimeout);
  }
}

export interface SearchHit {
  document: Record<string, unknown>;
  text_match?: number;
  text_match_info?: Record<string, unknown>;
  highlight?: unknown;
}
export interface SearchResult {
  found: number;
  hits: SearchHit[];
  search_time_ms?: number;
  facet_counts?: Array<{
    field_name: string;
    counts: Array<{ value: string; count: number }>;
    stats?: Record<string, number>;
  }>;
  error?: string;
  code?: number;
}
