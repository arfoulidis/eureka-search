<?php

namespace EurekaSearch\Sync;

use EurekaSearch\Config;
use EurekaSearch\State;

/** Categories + brands for the overlay. Small, so it is always pushed as a full replace. */
final class TaxonomySync
{
    public function __construct(private readonly GatewayClient $gateway)
    {
    }

    public function items(): array
    {
        $items = [];
        $excludedVisTtIds = $this->excludedVisibilityTermTaxonomyIds();
        foreach (['category' => 'product_cat', 'brand' => Config::brandTaxonomy()] as $type => $taxonomy) {
            if (!$taxonomy) {
                continue;
            }
            $terms = get_terms(['taxonomy' => $taxonomy, 'hide_empty' => false, 'number' => 0]);
            if (is_wp_error($terms) || !$terms) {
                continue;
            }
            $counts = $this->activeProductCounts($taxonomy, $terms, $excludedVisTtIds);
            foreach ($terms as $t) {
                if ($type === 'category' && ($t->slug === 'uncategorized' || (int) $t->term_id === (int) get_option('default_product_cat'))) {
                    continue;
                }
                $count = (int) ($counts[(int) $t->term_id] ?? 0);
                if ($count <= 0) {
                    continue;
                }
                $item = [
                    'id' => (string) $t->term_id,
                    'type' => $type,
                    'name' => html_entity_decode($t->name, ENT_QUOTES | ENT_HTML5, 'UTF-8'),
                    'url' => $this->url($t, $taxonomy),
                    'product_count' => $count,
                ];
                $thumb = (int) get_term_meta($t->term_id, 'thumbnail_id', true);
                $img = $thumb ? wp_get_attachment_image_url($thumb, 'thumbnail') : false;
                if ($img) {
                    $item['image_url'] = $img;
                }
                $items[] = $item;
            }
        }
        $items = TranslatePress::expandTaxonomies($items);
        return (array) apply_filters('eureka_search_taxonomy_items', $items);
    }

    /** @return int[] term_taxonomy_ids in `product_visibility` that make a product non-indexable */
    private function excludedVisibilityTermTaxonomyIds(): array
    {
        global $wpdb;
        if (!isset($wpdb)) {
            return [];
        }
        $names = ['exclude-from-search'];
        if ('yes' === get_option('woocommerce_hide_out_of_stock_items')) {
            $names[] = 'outofstock';
        }
        $placeholders = implode(',', array_fill(0, count($names), '%s'));
        $sql = $wpdb->prepare(
            "SELECT tt.term_taxonomy_id
             FROM {$wpdb->term_taxonomy} tt
             INNER JOIN {$wpdb->terms} t ON t.term_id = tt.term_id
             WHERE tt.taxonomy = 'product_visibility' AND t.name IN ({$placeholders})",
            ...$names
        );
        return array_values(array_unique(array_filter(array_map('intval', (array) $wpdb->get_col($sql)))));
    }

    /**
     * Count active (indexable) products per term, matching Indexer::queryIndexableIds().
     * Hierarchical taxonomies (e.g. product_cat) roll up distinct products to ancestor terms.
     *
     * @param \WP_Term[] $terms
     * @param int[] $excludedVisTtIds
     * @return array<int, int> term_id => active product count
     */
    private function activeProductCounts(string $taxonomy, array $terms, array $excludedVisTtIds): array
    {
        global $wpdb;
        if (!isset($wpdb)) {
            $fallback = [];
            foreach ($terms as $t) {
                $fallback[(int) $t->term_id] = (int) $t->count;
            }
            return $fallback;
        }

        $notExists = '';
        if ($excludedVisTtIds) {
            $in = implode(',', $excludedVisTtIds);
            $notExists = "AND NOT EXISTS (
                SELECT 1 FROM {$wpdb->term_relationships} tr_ex
                WHERE tr_ex.object_id = p.ID AND tr_ex.term_taxonomy_id IN ({$in})
            )";
        }

        $parentOf = [];
        $hasHierarchy = false;
        if (function_exists('is_taxonomy_hierarchical') && is_taxonomy_hierarchical($taxonomy)) {
            foreach ($terms as $t) {
                $parent = (int) ($t->parent ?? 0);
                $parentOf[(int) $t->term_id] = $parent;
                if ($parent > 0) {
                    $hasHierarchy = true;
                }
            }
        }

        if (!$hasHierarchy) {
            $rows = $wpdb->get_results(
                $wpdb->prepare(
                    "SELECT tt.term_id, COUNT(DISTINCT p.ID) AS cnt
                     FROM {$wpdb->term_taxonomy} tt
                     INNER JOIN {$wpdb->term_relationships} tr ON tr.term_taxonomy_id = tt.term_taxonomy_id
                     INNER JOIN {$wpdb->posts} p ON p.ID = tr.object_id
                     WHERE tt.taxonomy = %s
                       AND p.post_type = 'product'
                       AND p.post_status = 'publish'
                       AND p.post_password = ''
                       AND p.post_parent = 0
                       {$notExists}
                     GROUP BY tt.term_id",
                    $taxonomy
                ),
                ARRAY_A
            );
            $counts = [];
            foreach ((array) $rows as $row) {
                $counts[(int) $row['term_id']] = (int) $row['cnt'];
            }
            return $counts;
        }

        // Precompute ancestor chain for every term (with cycle guard)
        $ancestors = [];
        foreach ($parentOf as $tid => $pid) {
            $chain = [];
            $seen = [$tid => true];
            while ($pid > 0 && isset($parentOf[$pid]) && !isset($seen[$pid])) {
                $seen[$pid] = true;
                $chain[] = $pid;
                $pid = $parentOf[$pid];
            }
            $ancestors[$tid] = $chain;
        }

        // Ordered by p.ID so per-product deduplication uses O(terms-per-product) memory
        $rows = $wpdb->get_results(
            $wpdb->prepare(
                "SELECT tt.term_id, p.ID AS post_id
                 FROM {$wpdb->term_taxonomy} tt
                 INNER JOIN {$wpdb->term_relationships} tr ON tr.term_taxonomy_id = tt.term_taxonomy_id
                 INNER JOIN {$wpdb->posts} p ON p.ID = tr.object_id
                 WHERE tt.taxonomy = %s
                   AND p.post_type = 'product'
                   AND p.post_status = 'publish'
                   AND p.post_password = ''
                   AND p.post_parent = 0
                   {$notExists}
                 ORDER BY p.ID ASC",
                $taxonomy
            ),
            ARRAY_A
        );

        $counts = [];
        $currentPostId = -1;
        $seenTerms = [];
        foreach ((array) $rows as $row) {
            $postId = (int) $row['post_id'];
            $termId = (int) $row['term_id'];
            if ($postId !== $currentPostId) {
                $currentPostId = $postId;
                $seenTerms = [];
            }
            if (!isset($seenTerms[$termId])) {
                $seenTerms[$termId] = true;
                $counts[$termId] = ($counts[$termId] ?? 0) + 1;
            }
            if (isset($ancestors[$termId])) {
                foreach ($ancestors[$termId] as $ancId) {
                    if (!isset($seenTerms[$ancId])) {
                        $seenTerms[$ancId] = true;
                        $counts[$ancId] = ($counts[$ancId] ?? 0) + 1;
                    }
                }
            }
        }
        return $counts;
    }

    public function push(): int
    {
        delete_option(State::TAX_DIRTY); // cleared first: edits during the push re-flag it
        $n = $this->gateway->taxonomies($this->items(), true);
        State::record('last_taxonomies', ['count' => $n]);
        return $n;
    }

    /** Attribute brands (`pa_brand`) often have no public archive: fall back to layered-nav filter URL. */
    private function url(\WP_Term $t, string $taxonomy): string
    {
        $link = get_term_link($t, $taxonomy);
        if (!is_wp_error($link)) {
            return (string) $link;
        }
        $shop = function_exists('wc_get_page_permalink') ? wc_get_page_permalink('shop') : home_url('/');
        return add_query_arg('filter_' . preg_replace('/^pa_/', '', $taxonomy), $t->slug, $shop);
    }
}
