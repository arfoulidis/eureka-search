export type SortKey = 'relevance' | 'price_asc' | 'price_desc' | 'newest' | 'rating_desc' | 'popular';

export interface EurekaI18n {
  searchPlaceholder: string;
  searchLabel: string;
  popular: string;
  recent?: string;
  suggestions?: string;
  categories: string;
  brands: string;
  products: string;
  viewAll: string;
  noResults: string;
  zeroFallbackHeading?: string;
  inStock: string;
  outOfStock: string;
  onSale: string;
  addToCart?: string;
  addedToCart?: string;
  selectOptions?: string;
  voiceStart: string;
  voiceStop: string;
  clear: string;
  close: string;
  filters: string;
  filterSearch?: string;
  showMore?: string;
  showLess?: string;
  clearFilters: string;
  apply: string;
  sortLabel: string;
  sortRelevance: string;
  sortPopular?: string;
  sortRating?: string;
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
  ajaxUrl?: string;
  selector: string;
  currencySymbol: string;
  currencyPos: 'left' | 'right' | 'left_space' | 'right_space' | string;
  locale: string;
  lang?: string;
  popularQueries: string[];
  attributeLabels?: Record<string, string>;
  variationAttributes?: string[];
  showAddToCart?: boolean;
  showSku?: boolean;
  showRating?: boolean;
  defaultSort?: SortKey;
  resultsMount: string;
  isResultsPage: boolean;
  shadowMode?: boolean;
  nativeFound?: number;
  analyticsEnabled?: boolean;
  initialQuery?: string;
  timeoutMs: number;
  i18n: EurekaI18n;
}

export interface SearchHit {
  id: string;
  product_id?: string;
  lang?: string;
  display_title: string;
  display_brand?: string;
  product_type?: string;
  url: string;
  image_url?: string;
  price: number;
  regular_price?: number;
  on_sale: boolean;
  discount_percent?: number;
  in_stock: boolean;
  stock_status?: string;
  sku?: string;
  rating?: number;
  review_count?: number;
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
  suggestions?: string[];
  fallback_hits?: SearchHit[];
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
