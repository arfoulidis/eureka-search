export const productsAlias = (tenant: string) => `store_${tenant}_products`;
export const taxonomiesAlias = (tenant: string) => `store_${tenant}_taxonomies`;
export const versionedName = (alias: string, ts = Date.now()) => `${alias}_${ts}`;

/** Product collection schema (plan section 4.1). `id` is implicit in Typesense. */
export function productSchema(name: string) {
  return {
    name,
    enable_nested_fields: true,
    token_separators: ['-', '/', '+', '.'],
    fields: [
      { name: 'product_id', type: 'string', optional: true },
      { name: 'lang', type: 'string', facet: true, optional: true },
      { name: 'sku', type: 'string', infix: false },
      { name: 'identifiers', type: 'string[]' },

      { name: 'title_folded', type: 'string' },
      { name: 'title_stemmed', type: 'string' },
      { name: 'title_greeklish', type: 'string' },
      { name: 'title_compounds', type: 'string' },

      { name: 'brand_folded', type: 'string', facet: true },
      { name: 'brand_greeklish', type: 'string' },
      { name: 'categories_folded', type: 'string[]', facet: true },
      { name: 'categories_greeklish', type: 'string[]' },
      { name: 'tags_folded', type: 'string[]', optional: true },
      { name: 'tags_greeklish', type: 'string[]', optional: true },
      { name: 'attributes_folded', type: 'string' },
      { name: 'attributes_greeklish', type: 'string' },
      { name: 'negation_phrases', type: 'string[]' },
      { name: 'short_description_folded', type: 'string', optional: true },

      { name: 'facet_categories', type: 'string[]', facet: true },
      { name: 'facet_brand', type: 'string', facet: true, optional: true },
      { name: 'facet_attributes', type: 'object', facet: true, optional: true },
      // `.*` auto fields: attribute names are per-store, and filter_by `variants.{color:=X && size:=M}`
      // needs the sub-fields indexed (verified on Typesense 29.0; 27.1 has no brace syntax)
      { name: 'facet_attributes.*', type: 'auto', facet: true, optional: true },
      { name: 'variants', type: 'object[]', optional: true },
      { name: 'variants.*', type: 'auto', optional: true },

      { name: 'price', type: 'float', facet: true, sort: true },
      { name: 'regular_price', type: 'float', optional: true },
      { name: 'on_sale', type: 'bool', facet: true },
      { name: 'in_stock', type: 'bool', facet: true, sort: true },
      { name: 'stock_status', type: 'string', facet: true },
      { name: 'popularity_score', type: 'float', sort: true },
      { name: 'rating', type: 'float', sort: true, optional: true },
      { name: 'review_count', type: 'int32', optional: true },
      { name: 'created_at', type: 'int64', sort: true },

      { name: 'display_title', type: 'string', index: false },
      { name: 'display_brand', type: 'string', index: false, optional: true },
      { name: 'product_type', type: 'string', index: false, optional: true },
      { name: 'url', type: 'string', index: false },
      { name: 'image_url', type: 'string', index: false, optional: true },
      { name: 'discount_percent', type: 'int32', index: false, optional: true },
    ],
    default_sorting_field: 'popularity_score',
  };
}

/** Taxonomy collection: categories + brands for the instant overlay. */
export function taxonomySchema(name: string) {
  return {
    name,
    token_separators: ['-', '/', '+', '.'],
    fields: [
      { name: 'type', type: 'string', facet: true }, // 'category' | 'brand'
      { name: 'lang', type: 'string', facet: true, optional: true },
      { name: 'name_folded', type: 'string' },
      { name: 'name_stemmed', type: 'string' },
      { name: 'name_greeklish', type: 'string' },
      { name: 'display_name', type: 'string', index: false },
      { name: 'url', type: 'string', index: false },
      { name: 'image_url', type: 'string', index: false, optional: true },
      { name: 'product_count', type: 'int32' },
    ],
    default_sorting_field: 'product_count',
  };
}
