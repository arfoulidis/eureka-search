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
        foreach (['category' => 'product_cat', 'brand' => Config::brandTaxonomy()] as $type => $taxonomy) {
            if (!$taxonomy) {
                continue;
            }
            $terms = get_terms(['taxonomy' => $taxonomy, 'hide_empty' => true, 'number' => 0]);
            if (is_wp_error($terms)) {
                continue;
            }
            foreach ($terms as $t) {
                if ($type === 'category' && ($t->slug === 'uncategorized' || (int) $t->term_id === (int) get_option('default_product_cat'))) {
                    continue;
                }
                $item = [
                    'id' => (string) $t->term_id,
                    'type' => $type,
                    'name' => html_entity_decode($t->name, ENT_QUOTES | ENT_HTML5, 'UTF-8'),
                    'url' => $this->url($t, $taxonomy),
                    'product_count' => (int) $t->count,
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
