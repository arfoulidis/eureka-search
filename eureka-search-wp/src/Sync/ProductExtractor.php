<?php

namespace EurekaSearch\Sync;

use EurekaSearch\Config;

/**
 * WC_Product -> gateway IngestProduct (see gateway/src/document.ts).
 * Pure read: no writes, no HTTP.
 */
final class ProductExtractor
{
    /** @param string[] $gtinMetaKeys */
    public function __construct(
        private readonly ?string $brandTaxonomy,
        private readonly array $gtinMetaKeys,
    ) {
    }

    public static function fromConfig(): self
    {
        return new self(Config::brandTaxonomy(), Config::gtinMetaKeys());
    }

    /**
     * Parent product publishable and searchable. Variations are never standalone docs.
     * `catalog` visibility = shop only (exclude-from-search), `hidden` = neither.
     */
    public function isIndexable(?\WC_Product $p): bool
    {
        if (!$p || $p->is_type('variation') || $p->get_parent_id()) {
            return false;
        }
        $ok = $p->get_status() === 'publish'
            && in_array($p->get_catalog_visibility(), ['visible', 'search'], true)
            && (string) $p->get_post_password() === ''
            && !('yes' === get_option('woocommerce_hide_out_of_stock_items') && !$p->is_in_stock());
        return (bool) apply_filters('eureka_search_is_indexable', $ok, $p);
    }

    public function extract(\WC_Product $p): array
    {
        $id = $p->get_id();
        $isGrouped = $p->is_type('grouped');
        $variations = $p->is_type('variable')
            ? $this->variations($p)
            : ($isGrouped ? $this->groupedChildren($p) : []);
        [$price, $regular] = $this->prices($p, $variations);

        $gtin = $this->gtins($p);
        $groupedParts = [];
        foreach ($variations as $v) {
            array_push($gtin, ...$v['_gtin']);
            if ($isGrouped) {
                if (!empty($v['_title'])) {
                    $groupedParts[] = $v['_title'];
                }
                if (!empty($v['sku'])) {
                    $groupedParts[] = $v['sku'];
                }
            }
        }

        $shortDesc = $this->text($p->get_short_description(), 500);
        if ($groupedParts) {
            $extra = implode(' ', array_values(array_unique($groupedParts)));
            $combined = $shortDesc !== '' ? $shortDesc . ' ' . $extra : $extra;
            $shortDesc = $this->text($combined, 2000);
        }

        $inStock = $p->is_in_stock();
        $stockStatus = (string) $p->get_stock_status();
        if ($isGrouped && $variations) {
            $anyInStock = (bool) array_filter($variations, static fn (array $v) => $v['in_stock']);
            $inStock = $anyInStock;
            $stockStatus = $anyInStock ? 'instock' : 'outofstock';
        }

        $doc = [
            'id' => (string) $id,
            'product_id' => (string) $id,
            'sku' => (string) $p->get_sku(),
            'gtin' => array_values(array_unique($gtin)),
            'title' => $this->text($p->get_name()),
            'categories' => $this->categories($id),
            'tags' => $this->tags($id),
            'attributes' => $this->attributes($p),
            'short_description' => $shortDesc,
            'price' => $price,
            'on_sale' => $p->is_on_sale(),
            'in_stock' => $inStock,
            'stock_status' => $stockStatus,
            'popularity' => (float) $p->get_total_sales(),
            'rating' => round((float) $p->get_average_rating(), 2),
            'review_count' => (int) $p->get_review_count(),
            'product_type' => (string) $p->get_type(),
            'created_at' => $p->get_date_created() ? $p->get_date_created()->getTimestamp() : 0,
            'url' => (string) get_permalink($id),
        ];
        if (!$doc['tags']) {
            unset($doc['tags']);
        }
        if ($doc['rating'] <= 0) {
            unset($doc['rating']);
        }
        if ($doc['review_count'] <= 0) {
            unset($doc['review_count']);
        }
        if ($regular !== null && $regular > 0) {
            $doc['regular_price'] = $regular;
        }
        $brand = $this->brand($p);
        if ($brand !== '') {
            $doc['brand'] = $brand;
        }
        $img = $p->get_image_id() ? wp_get_attachment_image_url($p->get_image_id(), 'woocommerce_thumbnail') : false;
        if ($img) {
            $doc['image_url'] = $img;
        }
        if ($variations) {
            $doc['variations'] = array_map(
                static fn (array $v) => array_diff_key($v, ['_gtin' => 1, '_price' => 1, '_regular' => 1, '_title' => 1]),
                $variations
            );
        }
        if ($doc['short_description'] === '') {
            unset($doc['short_description']);
        }

        return (array) apply_filters('eureka_search_product_document', $doc, $p);
    }

    /** Subset for the fast stock/price PATCH (gateway buildStockPatch). */
    public function extractPatch(\WC_Product $p): array
    {
        $doc = $this->extract($p);
        return array_intersect_key($doc, array_flip(['in_stock', 'stock_status', 'price', 'regular_price', 'on_sale', 'variations']));
    }

    // ---------------------------------------------------------------

    /** Shown prices (tax display rules applied), so cards match the theme. */
    private function prices(\WC_Product $p, array $variations): array
    {
        if ($variations) {
            $priced = array_values(array_filter($variations, static fn ($v) => $v['_price'] > 0)) ?: $variations;
            $live = array_values(array_filter($priced, static fn ($v) => $v['in_stock'])) ?: $priced;
            usort($live, static fn ($a, $b) => $a['_price'] <=> $b['_price']);
            return [$live[0]['_price'], $live[0]['_regular']];
        }
        $price = (float) wc_get_price_to_display($p);
        $reg = $p->get_regular_price();
        $regular = $reg === '' ? null : (float) wc_get_price_to_display($p, ['price' => (float) $reg]);
        return [round($price, 2), $regular === null ? null : round($regular, 2)];
    }

    /** Linked child products of a grouped product -> searchable SKUs, GTINs, titles, price, stock. */
    private function groupedChildren(\WC_Product $p): array
    {
        $out = [];
        foreach ((array) $p->get_children() as $childId) {
            $child = wc_get_product($childId);
            if (!$child || $child->get_status() !== 'publish') {
                continue;
            }
            $row = ['id' => (string) $childId];
            $sku = trim((string) $child->get_sku());
            if ($sku !== '' && $sku !== (string) $p->get_sku()) {
                $row['sku'] = $sku;
            }
            $row['in_stock'] = $child->is_in_stock();
            $row['_title'] = $this->text($child->get_name());
            $reg = $child->get_regular_price();
            $row['_price'] = round((float) wc_get_price_to_display($child), 2);
            $row['_regular'] = $reg === '' ? null : round((float) wc_get_price_to_display($child, ['price' => (float) $reg]), 2);
            $row['_gtin'] = $this->gtins($child);
            $out[] = $row;
        }
        return $out;
    }

    private function variations(\WC_Product $p): array
    {
        $out = [];
        foreach ($p->get_children() as $childId) {
            $v = wc_get_product($childId);
            if (!$v || $v->get_status() !== 'publish') {
                continue;
            }
            $row = ['id' => (string) $childId];
            if ($v->get_sku() !== '' && $v->get_sku() !== $p->get_sku()) {
                $row['sku'] = (string) $v->get_sku();
            }
            $row['in_stock'] = $v->is_in_stock();
            foreach ($v->get_attributes() as $tax => $value) {
                if ($value === '' || $value === null) {
                    continue; // "any" — cannot be filtered on
                }
                $row[self::attrKey($tax)] = $this->attrValue((string) $tax, (string) $value);
            }
            $reg = $v->get_regular_price();
            $row['_price'] = round((float) wc_get_price_to_display($v), 2);
            $row['_regular'] = $reg === '' ? null : round((float) wc_get_price_to_display($v, ['price' => (float) $reg]), 2);
            $row['_gtin'] = $this->gtins($v);
            $out[] = $row;
        }
        return $out;
    }

    /** Attribute key safe for Typesense nested fields: `pa_χρώμα` -> `χρώμα`, `Pack Size` -> `pack_size`. */
    public static function attrKey(string $taxonomy): string
    {
        $k = str_starts_with($taxonomy, 'pa_') ? substr($taxonomy, 3) : $taxonomy;
        $k = mb_strtolower(rawurldecode($k), 'UTF-8');
        $k = trim((string) preg_replace('/[^\p{L}\p{N}]+/u', '_', $k), '_');
        // keys that would shadow variant fields
        return in_array($k, ['', 'id', 'sku', 'in_stock'], true) ? 'attr_' . $k : $k;
    }

    private function attrValue(string $taxonomy, string $value): string
    {
        if (taxonomy_exists($taxonomy)) {
            $term = get_term_by('slug', $value, $taxonomy);
            if ($term && !is_wp_error($term)) {
                return $this->text($term->name);
            }
        }
        return $this->text($value);
    }

    /** @return array<string, string[]> visible attributes, brand attribute excluded */
    private function attributes(\WC_Product $p): array
    {
        $out = [];
        foreach ($p->get_attributes() as $name => $attr) {
            if (!$attr instanceof \WC_Product_Attribute || !$attr->get_visible() && !$attr->get_variation()) {
                continue;
            }
            if ($attr->is_taxonomy() && $attr->get_name() === $this->brandTaxonomy) {
                continue;
            }
            $values = $attr->is_taxonomy()
                ? wc_get_product_terms($p->get_id(), $attr->get_name(), ['fields' => 'names'])
                : $attr->get_options();
            $values = array_values(array_filter(array_map(fn ($v) => $this->text((string) $v), (array) $values)));
            if ($values) {
                $out[self::attrKey((string) $name)] = $values;
            }
        }
        return $out;
    }

    /** Assigned categories plus their ancestors (shops often assign leaves only). */
    private function categories(int $id): array
    {
        $terms = get_the_terms($id, 'product_cat');
        if (!$terms || is_wp_error($terms)) {
            return [];
        }
        $names = [];
        foreach ($terms as $t) {
            if ($t->slug === 'uncategorized' || (int) $t->term_id === (int) get_option('default_product_cat')) {
                continue;
            }
            foreach (array_reverse(get_ancestors($t->term_id, 'product_cat', 'taxonomy')) as $aid) {
                $a = get_term($aid, 'product_cat');
                if ($a && !is_wp_error($a)) {
                    $names[] = $this->text($a->name);
                }
            }
            $names[] = $this->text($t->name);
        }
        return array_values(array_unique($names));
    }

    /** @return string[] */
    private function tags(int $id): array
    {
        $terms = get_the_terms($id, 'product_tag');
        if (!$terms || is_wp_error($terms)) {
            return [];
        }
        $names = [];
        foreach ($terms as $t) {
            $name = $this->text($t->name);
            if ($name !== '') {
                $names[] = $name;
            }
        }
        return array_values(array_unique($names));
    }

    /** Human-readable attribute taxonomy labels keyed by normalized attrKey (for storefront facets). @return array<string, string> */
    public static function attributeLabels(): array
    {
        if (!function_exists('wc_get_attribute_taxonomies')) {
            return [];
        }
        $labels = [];
        foreach ((array) wc_get_attribute_taxonomies() as $tax) {
            if (!empty($tax->attribute_name)) {
                $key = self::attrKey('pa_' . (string) $tax->attribute_name);
                $label = !empty($tax->attribute_label) ? (string) $tax->attribute_label : (string) $tax->attribute_name;
                $labels[$key] = html_entity_decode($label, ENT_QUOTES | ENT_HTML5, 'UTF-8');
            }
        }
        return $labels;
    }

    /** Attribute keys used for product variations (for Typesense `variants.{...}` co-occurrence filtering). @return string[] */
    public static function variationAttributeKeys(): array
    {
        global $wpdb;
        if (!isset($wpdb)) {
            return [];
        }
        $cached = get_transient('eureka_search_var_attrs');
        if (is_array($cached)) {
            return $cached;
        }
        $rows = $wpdb->get_col(
            "SELECT DISTINCT meta_key FROM {$wpdb->postmeta} WHERE meta_key LIKE 'attribute_%' LIMIT 100"
        );
        $keys = [];
        foreach ((array) $rows as $mk) {
            $raw = preg_replace('/^attribute_/', '', (string) $mk);
            if ($raw !== '') {
                $keys[] = self::attrKey($raw);
            }
        }
        $keys = array_values(array_unique($keys));
        set_transient('eureka_search_var_attrs', $keys, HOUR_IN_SECONDS);
        return $keys;
    }

    private function brand(\WC_Product $p): string
    {
        if (!$this->brandTaxonomy) {
            return '';
        }
        $terms = get_the_terms($p->get_id(), $this->brandTaxonomy);
        return $terms && !is_wp_error($terms) ? $this->text($terms[0]->name) : '';
    }

    /** @return string[] */
    private function gtins(\WC_Product $p): array
    {
        $out = [];
        if (method_exists($p, 'get_global_unique_id')) {
            $out[] = (string) $p->get_global_unique_id();
        }
        foreach ($this->gtinMetaKeys as $key) {
            $v = $p->get_meta($key, true);
            if (is_scalar($v)) {
                $out[] = (string) $v;
            }
        }
        return array_values(array_unique(array_filter(array_map('trim', $out))));
    }

    private function text(string $s, int $max = 0): string
    {
        $s = trim((string) preg_replace('/\s+/u', ' ', html_entity_decode(wp_strip_all_tags($s), ENT_QUOTES | ENT_HTML5, 'UTF-8')));
        return $max > 0 && mb_strlen($s) > $max ? mb_substr($s, 0, $max) : $s;
    }
}
