export type SortKey = 'relevance' | 'price_asc' | 'price_desc' | 'newest';

export interface EurekaI18n {
  searchPlaceholder: string;
  searchLabel: string;
  popular: string;
  categories: string;
  brands: string;
  products: string;
  viewAll: string;
  noResults: string;
  inStock: string;
  outOfStock: string;
  onSale: string;
  voiceStart: string;
  voiceStop: string;
  clear: string;
  close: string;
  filters: string;
  clearFilters: string;
  apply: string;
  sortLabel: string;
  sortRelevance: string;
  sortPriceAsc: string;
  sortPriceDesc: string;
  sortNewest: string;
  price: string;
  minPrice: string;
  maxPrice: string;
  resultsCount: string;
  didYouMean: string;
  relaxedNotice: string;
  previous: string;
  next: string;
  loading: string;
  redirectCta: string;
  searchError?: string;
  retry?: string;
}

export interface EurekaConfig {
  gatewayUrl: string;
  publicKey: string;
  searchUrl: string;
  selector: string;
  currencySymbol: string;
  currencyPos: 'left' | 'right' | 'left_space' | 'right_space' | string;
  locale: string;
  popularQueries: string[];
  resultsMount: string;
  isResultsPage: boolean;
  shadowMode?: boolean;
  analyticsEnabled?: boolean;
  initialQuery?: string;
  timeoutMs: number;
  i18n: EurekaI18n;
}

export interface SearchHit {
  id: string;
  display_title: string;
  display_brand?: string;
  url: string;
  image_url?: string;
  price: number;
  regular_price?: number;
  on_sale: boolean;
  discount_percent?: number;
  in_stock: boolean;
  stock_status?: string;
  sku?: string;
}

export interface TaxonomyHit {
  type: 'category' | 'brand';
  display_name: string;
  url: string;
  image_url?: string;
  product_count: number;
}

export interface FacetGroup {
  field: string;
  counts: Array<{ value: string; count: number }>;
  stats?: { min?: number; max?: number; total_values?: number };
}

export interface SearchResponse {
  q: string;
  found: number;
  page: number;
  hits: SearchHit[];
  categories?: TaxonomyHit[];
  brands?: TaxonomyHit[];
  facets?: FacetGroup[];
  popular_queries?: string[];
  relaxed?: boolean;
  corrected_from?: string;
  redirect?: { url: string; label?: string };
  took_ms: number;
}

export interface FilterState {
  q: string;
  categories: string[];
  brands: string[];
  attributes: Record<string, string[]>;
  inStock: boolean;
  onSale: boolean;
  minPrice?: number;
  maxPrice?: number;
  sort: SortKey;
  page: number;
}
