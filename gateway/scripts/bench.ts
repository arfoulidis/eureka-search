const BASE = (process.env.GATEWAY_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const INGEST_KEY = process.env.INGEST_KEY ?? 'ing_dev_local_key';
const TOTAL = Number(process.env.BENCH_COUNT ?? 6500);
const BATCH = Number(process.env.BENCH_BATCH ?? 500);

const authHeaders = { Authorization: `Bearer ${INGEST_KEY}` };
const jsonHeaders = { ...authHeaders, 'Content-Type': 'application/json' };

const BRANDS = ['Caudalie', 'Avene', 'Frezyderm', 'La Roche Posay', 'Apivita', 'Korres', 'Solgar', 'Klorane', 'Bioderma', 'Vichy'];
const TYPES = [
  'Αντηλιακή Κρέμα Προσώπου SPF50+',
  'Αντηλιακό Spray Σώματος SPF30',
  'Ενυδατική Κρέμα Ημέρας Χωρίς Άρωμα 50ml',
  'Σαμπουάν Χωρίς Θειικά Άλατα 250ml',
  'Αποσμητικό Roll-On Χωρίς Αλουμίνιο 50ml',
  'Ορός Λάμψης Υαλουρονικό Οξύ 30ml',
  'Συμπλήρωμα Διατροφής Ωμέγα 3 60 κάψουλες',
  'Παιδική Οδοντόκρεμα Φράουλα 50ml',
  'Κολάν Γυναικείο Αθλητικό',
  'Νερό Ντεμακιγιάζ Μικυλλίων 500ml',
];
const CATS = ['Αντηλιακά', 'Πρόσωπο', 'Μαλλιά', 'Σώμα', 'Συμπληρώματα', 'Παιδικά', 'Κολάν'];

function makeProducts(count: number) {
  const out = [];
  for (let i = 1; i <= count; i++) {
    const brand = BRANDS[i % BRANDS.length]!;
    const kind = TYPES[i % TYPES.length]!;
    const cat = CATS[i % CATS.length]!;
    const price = Number((5 + (i % 60) + (i % 99) / 100).toFixed(2));
    out.push({
      id: 10000 + i,
      sku: `SKU-${brand.slice(0, 3).toUpperCase()}-${String(i).padStart(5, '0')}`,
      gtin: [`5201000${String(i).padStart(6, '0')}`],
      title: `${brand} ${kind} #${i}`,
      brand,
      categories: [cat],
      price,
      regular_price: price + 4,
      in_stock: i % 7 !== 0,
      popularity: (i * 17) % 100,
      created_at: 1733000000 + i,
      url: `/p/bench-${i}`,
      ...(i % 10 === 0 && {
        variants: [
          { sku: `V-${i}-M`, color: 'Μαύρο', size: 'M', in_stock: true },
          { sku: `V-${i}-L`, color: 'Λευκό', size: 'L', in_stock: i % 20 === 0 },
        ],
      }),
    });
  }
  return out;
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path} -> ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

function pct(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * (s.length - 1)))]!;
}

const QUERIES = [
  'αντηλιακή κρέμα', 'antiliaki krema', 'frezyderm spf50', 'σαμπουάν χωρίς θειικά',
  'αποσμητικό χωρίς αλουμίνιο', 'caudalie 50ml', '5201000003210', 'SKU-AVE-00502',
  'υαλουρονικο οξυ', 'ωμέγα 3', 'omega3', 'leggings', 'κολάν', 'ιπηονε',
  'παιδική οδοντόκρεμα', 'la roche posay', 'λα ρος ποζε', 'βιταμινη', 'krema prosopou',
  'solgar omega', 'vichy ορος', 'klorane sampuan', 'apivita αποσμητικο', 'korres κρεμα',
  'bioderma 500ml',
];

async function main() {
  const products = makeProducts(TOTAL);

  const tStart = performance.now();
  const { collection } = await api<{ collection: string }>('/v1/reindex/start', { method: 'POST', headers: authHeaders });
  try {
    for (let i = 0; i < products.length; i += BATCH) {
      await api('/v1/ingest', {
        method: 'POST',
        headers: jsonHeaders,
        body: JSON.stringify({ collection, products: products.slice(i, i + BATCH) }),
      });
    }
    await api('/v1/reindex/finish', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ collection, expected: products.length }),
    });
  } catch (e) {
    await api('/v1/reindex/abort', {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ collection }),
    }).catch(() => undefined);
    throw e;
  }
  const reindexSec = (performance.now() - tStart) / 1000;

  // Warmup 3 queries, then run 50 varied queries
  for (let i = 0; i < 3; i++) {
    await api(`/v1/explain?q=${encodeURIComponent(QUERIES[i]!)}`, { headers: authHeaders });
  }

  const tookMs: number[] = [];
  const wallMs: number[] = [];
  for (let i = 0; i < 50; i++) {
    const q = QUERIES[i % QUERIES.length]!;
    const t0 = performance.now();
    const res = await api<{ response: { took_ms: number; found: number } }>(
      `/v1/explain?q=${encodeURIComponent(q)}`,
      { headers: authHeaders },
    );
    wallMs.push(Math.round((performance.now() - t0) * 100) / 100);
    tookMs.push(res.response.took_ms);
  }

  console.log(`Reindex ${TOTAL} products (batch=${BATCH}): ${reindexSec.toFixed(2)}s (target <= 30s)`);
  console.log(`50 queries gateway took_ms: p50=${pct(tookMs, 50)}ms p95=${pct(tookMs, 95)}ms max=${Math.max(...tookMs)}ms (target p95 <= 25ms)`);
  console.log(`50 queries HTTP wall_ms:    p50=${pct(wallMs, 50)}ms p95=${pct(wallMs, 95)}ms`);

  if (reindexSec > 30 || pct(tookMs, 95) > 25) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
