/** Lightweight zero-dependency Prometheus text-format metrics registry. */
const LATENCY_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500];

export class Metrics {
  private counters = new Map<string, number>();
  private latencyCounts = new Array<number>(LATENCY_BUCKETS.length + 1).fill(0);
  private latencySum = 0;
  private latencyTotal = 0;
  private readonly startedAt = Date.now();

  inc(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  observeSearchMs(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.latencySum += ms;
    this.latencyTotal += 1;
    for (let i = 0; i < LATENCY_BUCKETS.length; i++) {
      if (ms <= LATENCY_BUCKETS[i]!) {
        this.latencyCounts[i]! += 1;
      }
    }
    this.latencyCounts[LATENCY_BUCKETS.length]! += 1;
  }

  render(): string {
    const lines: string[] = [];
    const emitCounter = (name: string, help: string) => {
      lines.push(`# HELP ${name} ${help}`);
      lines.push(`# TYPE ${name} counter`);
      lines.push(`${name} ${this.counters.get(name) ?? 0}`);
    };

    emitCounter('eureka_search_requests_total', 'Total public search requests');
    emitCounter('eureka_search_zero_results_total', 'Total non-empty searches returning 0 hits');
    emitCounter('eureka_events_ingested_total', 'Total accepted analytics events');
    emitCounter('eureka_events_deduped_total', 'Total duplicate/spam analytics events dropped');
    emitCounter('eureka_ingest_docs_total', 'Total product documents ingested');
    emitCounter('eureka_rate_limited_total', 'Total requests rejected with HTTP 429');
    emitCounter('eureka_upstream_errors_total', 'Total upstream Typesense errors');

    lines.push('# HELP eureka_search_duration_ms Search latency histogram in milliseconds');
    lines.push('# TYPE eureka_search_duration_ms histogram');
    for (let i = 0; i < LATENCY_BUCKETS.length; i++) {
      lines.push(`eureka_search_duration_ms_bucket{le="${LATENCY_BUCKETS[i]}"} ${this.latencyCounts[i]}`);
    }
    lines.push(`eureka_search_duration_ms_bucket{le="+Inf"} ${this.latencyCounts[LATENCY_BUCKETS.length]}`);
    lines.push(`eureka_search_duration_ms_sum ${Math.round(this.latencySum * 100) / 100}`);
    lines.push(`eureka_search_duration_ms_count ${this.latencyTotal}`);

    lines.push('# HELP eureka_process_uptime_seconds Gateway process uptime in seconds');
    lines.push('# TYPE eureka_process_uptime_seconds gauge');
    lines.push(`eureka_process_uptime_seconds ${Math.floor((Date.now() - this.startedAt) / 1000)}`);

    return lines.join('\n') + '\n';
  }
}
