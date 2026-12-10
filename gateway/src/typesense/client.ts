export interface TypesenseConfig {
  url: string;
  apiKey: string;
  timeoutMs?: number;
}

export class TypesenseError extends Error {
  constructor(public status: number, public body: unknown, path: string) {
    super(`Typesense ${status} on ${path}: ${typeof body === 'string' ? body : JSON.stringify(body)}`);
  }
}

type Fetch = typeof fetch;

export class Typesense {
  constructor(private cfg: TypesenseConfig, private fetchFn: Fetch = fetch) {}

  private async raw(method: string, path: string, body?: BodyInit, contentType = 'application/json'): Promise<unknown> {
    const res = await this.fetchFn(this.cfg.url + path, {
      method,
      headers: { 'X-TYPESENSE-API-KEY': this.cfg.apiKey, 'Content-Type': contentType },
      body,
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 5000),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* import endpoint returns JSONL */
    }
    if (!res.ok) throw new TypesenseError(res.status, parsed, path);
    return parsed;
  }

  private json(method: string, path: string, body?: unknown) {
    return this.raw(method, path, body === undefined ? undefined : JSON.stringify(body));
  }

  health() {
    return this.json('GET', '/health');
  }
  createCollection(schema: object) {
    return this.json('POST', '/collections', schema);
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
  multiSearch(searches: object[]): Promise<{ results: SearchResult[] }> {
    return this.json('POST', '/multi_search', { searches }) as Promise<{ results: SearchResult[] }>;
  }
  snapshot(path: string) {
    return this.json('POST', `/operations/snapshot?snapshot_path=${encodeURIComponent(path)}`);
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
  error?: string;
  code?: number;
}
