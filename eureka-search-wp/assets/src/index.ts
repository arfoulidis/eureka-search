import { SearchClient } from './client';
import { initOverlay } from './overlay';
import { initResults } from './results';
import type { EurekaConfig } from './types';

declare global {
  interface Window {
    EurekaSearchConfig?: EurekaConfig;
  }
}

export function boot(cfg: EurekaConfig | undefined = window.EurekaSearchConfig): void {
  if (!cfg || !cfg.gatewayUrl || !cfg.publicKey) return;
  const client = new SearchClient(cfg.gatewayUrl, cfg.publicKey, cfg.timeoutMs || 1500, cfg.lang);
  if (cfg.shadowMode) {
    const q = cfg.initialQuery?.trim();
    if (q) {
      void client
        .search('shadow', { q, perPage: 10 })
        .then((res) => {
          if (cfg.analyticsEnabled !== false) {
            client.trackEvent({
              type: 'search',
              q: res.q || q,
              found: res.found,
              ...(cfg.nativeFound !== undefined && { native_found: cfg.nativeFound }),
            });
          }
        })
        .catch(() => undefined);
    }
    return;
  }
  initOverlay(cfg, client);
  initResults(cfg, client);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => boot());
  } else {
    boot();
  }
}
