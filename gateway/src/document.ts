import { analyze, identifiers } from './text/pipeline.js';

/** Product as sent by the WooCommerce plugin to POST /v1/ingest. */
export interface IngestProduct {
  id: string | number;
  product_id?: string | number; // canonical WC product ID when multilingual (`id` may be `123:en_US`)
  lang?: string;
  sku?: string;
  gtin?: string[]; // EAN / GTIN / barcodes
  title: string;
  brand?: string;
  categories?: string[];
  tags?: string[];
  attributes?: Record<string, string[]>;
  short_description?: string;
  price: number;
  regular_price?: number;
  on_sale?: boolean;
  in_stock: boolean;
  stock_status?: string;
  popularity?: number;
  rating?: number;
  review_count?: number;
  product_type?: string;
  created_at?: number; // unix seconds
  url: string;
  image_url?: string;
  variations?: Array<{ sku?: string; in_stock: boolean; [attr: string]: unknown }>;
}

const idx = (s: string) => analyze(s, 'index');

/** Build the Typesense product document (all search channels computed at index time). */
export function buildProductDoc(p: IngestProduct): Record<string, unknown> {
  const attrs = Object.entries(p.attributes ?? {}).flatMap(([k, v]) => [k, ...v]).join(' ');
  const title = idx(p.title);
  const brand = idx(p.brand ?? '');
  const cats = (p.categories ?? []).map(idx);
  const tags = (p.tags ?? []).map(idx);
  const attr = idx(attrs);
  const desc = idx(p.short_description ?? '');
  const negation = new Set([
    ...title.negationPhrases,
    ...desc.negationPhrases,
    ...attr.negationPhrases,
  ]);
  const discount =
    p.regular_price && p.regular_price > p.price ? Math.round((1 - p.price / p.regular_price) * 100) : undefined;

  const doc: Record<string, unknown> = {
    id: String(p.id),
    product_id: String(p.product_id ?? p.id),
    sku: p.sku ?? '',
    identifiers: identifiers(p.sku, ...(p.gtin ?? []), ...(p.variations ?? []).map((v) => v.sku)),

    title_folded: title.folded,
    title_stemmed: title.stemmed,
    title_greeklish: title.greeklish,
    title_compounds: title.compounds,

    brand_folded: brand.folded,
    brand_greeklish: brand.greeklish,
    categories_folded: cats.map((c) => c.folded),
    categories_greeklish: cats.map((c) => c.greeklish),
    attributes_folded: attr.folded,
    attributes_greeklish: attr.greeklish,
    negation_phrases: [...negation],

    facet_categories: p.categories ?? [],
    price: p.price,
    on_sale: p.on_sale ?? (p.regular_price !== undefined && p.regular_price > p.price),
    in_stock: p.in_stock,
    stock_status: p.stock_status ?? (p.in_stock ? 'instock' : 'outofstock'),
    popularity_score: p.popularity && p.popularity > 0 ? Math.round(Math.log1p(p.popularity) * 1000) / 1000 : 0,
    created_at: p.created_at ?? 0,

    display_title: p.title,
    url: p.url,
  };
  if (p.lang) doc.lang = p.lang;
  if (tags.length) {
    doc.tags_folded = tags.map((t) => t.folded);
    doc.tags_greeklish = tags.map((t) => t.greeklish);
  }
  if (desc.folded) doc.short_description_folded = desc.folded;
  if (p.brand) {
    doc.facet_brand = p.brand;
    doc.display_brand = p.brand;
  }
  if (p.attributes && Object.keys(p.attributes).length) doc.facet_attributes = p.attributes;
  if (p.variations?.length) doc.variants = p.variations;
  if (p.regular_price !== undefined) doc.regular_price = p.regular_price;
  if (p.rating !== undefined && p.rating > 0) doc.rating = p.rating;
  if (p.review_count !== undefined && p.review_count > 0) doc.review_count = p.review_count;
  if (p.product_type) doc.product_type = p.product_type;
  if (p.image_url) doc.image_url = p.image_url;
  if (discount) doc.discount_percent = discount;
  return doc;
}

/** Fast stock/price PATCH payload (plan 6.2). Only fields that change. */
export function buildStockPatch(p: Pick<IngestProduct, 'in_stock' | 'stock_status' | 'price' | 'regular_price' | 'on_sale' | 'variations'>) {
  const onSale = p.on_sale ?? (p.regular_price !== undefined && p.regular_price > p.price);
  const discount =
    onSale && p.regular_price !== undefined && p.regular_price > p.price
      ? Math.round((1 - p.price / p.regular_price) * 100)
      : 0;
  return {
    in_stock: p.in_stock,
    stock_status: p.stock_status ?? (p.in_stock ? 'instock' : 'outofstock'),
    price: p.price,
    on_sale: onSale,
    discount_percent: discount,
    ...(p.regular_price !== undefined && { regular_price: p.regular_price }),
    ...(p.variations && { variants: p.variations }),
  };
}
