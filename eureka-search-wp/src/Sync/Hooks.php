<?php

namespace EurekaSearch\Sync;

use EurekaSearch\Config;
use EurekaSearch\State;

/**
 * WooCommerce/WordPress hooks -> dirty queue or fast lane. Never makes HTTP calls inside save handlers:
 * fast-lane work (stock/price PATCH, DELETE) is flushed once at `shutdown`, and only for a handful of ids;
 * bulk imports fall through to the queue.
 */
final class Hooks
{
    /** Changes that never affect the index (checkout stock decrements, sales counters). */
    private const IGNORE_KEYS = ['stock_quantity', 'total_sales', 'date_modified', 'low_stock_amount', 'rating_counts', 'average_rating', 'review_count'];
    /** Changes covered by the lightweight PATCH. */
    private const FAST_KEYS = ['price', 'regular_price', 'sale_price', 'stock_status', 'date_on_sale_from', 'date_on_sale_to', 'backorders', 'manage_stock'];
    /** Changes that can make a product unsearchable. */
    private const GATE_KEYS = ['status', 'catalog_visibility', 'post_password', 'stock_status'];
    /** More fast-lane ids than this in one request => bulk job, use the queue. */
    public const FAST_LIMIT = 10;

    /** @var array<int, string[]> */
    private array $changes = [];
    /** @var array<int, 'patch'|'delete'> */
    private array $fast = [];
    private bool $drainScheduled = false;

    public function __construct(
        private readonly QueueStore $store,
        private readonly ProductExtractor $extractor,
        private readonly \Closure $gateway, // lazy: fn () => GatewayClient
    ) {
    }

    public function register(): void
    {
        add_action('woocommerce_before_product_object_save', [$this, 'beforeSave']);
        add_action('woocommerce_before_product_variation_object_save', [$this, 'beforeSave']);
        add_action('woocommerce_new_product', [$this, 'onProductSave']);
        add_action('woocommerce_update_product', [$this, 'onProductSave']);
        add_action('woocommerce_new_product_variation', [$this, 'onVariationSave']);
        add_action('woocommerce_update_product_variation', [$this, 'onVariationSave']);
        add_action('woocommerce_product_set_stock_status', [$this, 'onStockStatus']);
        add_action('woocommerce_variation_set_stock_status', [$this, 'onVariationStockStatus']);
        add_action('transition_post_status', [$this, 'onTransition'], 10, 3);
        add_action('wp_trash_post', [$this, 'onRemove']);
        add_action('before_delete_post', [$this, 'onRemove']);
        add_action('set_object_terms', [$this, 'onSetObjectTerms'], 10, 4);
        add_action('edited_term', [$this, 'onTermEdited'], 10, 3);
        add_action('delete_term', [$this, 'onTermDeleted'], 10, 5);
        add_action('shutdown', [$this, 'flush'], 100);
    }

    // ---- product / variation saves ----

    public function beforeSave(\WC_Product $p): void
    {
        $id = $p->get_id();
        if ($id) {
            $this->changes[$id] = array_merge($this->changes[$id] ?? [], array_keys($p->get_changes()));
        }
    }

    public function onProductSave(int $id): void
    {
        $keys = $this->takeChanges($id);
        if (!Config::syncEnabled()) {
            return;
        }
        $p = wc_get_product($id);
        if (!$p || $p->is_type('variation')) {
            return;
        }
        if (!$this->extractor->isIndexable($p)) {
            // only removals need speed; unknown changes go through the queue (it deletes in batches)
            $keys && array_intersect($keys, self::GATE_KEYS) ? $this->fast($id, 'delete') : (!$keys ? $this->dirty([$id]) : null);
            return;
        }
        $this->route($id, $keys);
    }

    public function onVariationSave(int $variationId): void
    {
        $keys = $this->takeChanges($variationId);
        $parent = (int) wp_get_post_parent_id($variationId);
        if ($parent && Config::syncEnabled()) {
            $this->route($parent, $keys);
        }
    }

    public function onStockStatus(int $id): void
    {
        if (Config::syncEnabled() && get_post_type($id) === 'product') {
            $this->fast($id, 'patch');
        }
    }

    public function onVariationStockStatus(int $variationId): void
    {
        $parent = (int) wp_get_post_parent_id($variationId);
        if ($parent && Config::syncEnabled()) {
            $this->fast($parent, 'patch');
        }
    }

    /** Empty keys = unknown (meta-only save, legacy code): full upsert. */
    private function route(int $productId, array $keys): void
    {
        if ($keys && !array_diff($keys, self::IGNORE_KEYS)) {
            return;
        }
        if ($keys && !array_diff($keys, self::FAST_KEYS, self::IGNORE_KEYS)) {
            $this->fast($productId, 'patch');
            return;
        }
        $this->dirty([$productId]);
    }

    private function takeChanges(int $id): array
    {
        $keys = $this->changes[$id] ?? [];
        unset($this->changes[$id]);
        return array_values(array_unique($keys));
    }

    // ---- status / removal ----

    public function onTransition(string $new, string $old, \WP_Post $post): void
    {
        if (!Config::syncEnabled() || $new === $old) {
            return;
        }
        if ($post->post_type === 'product' && $old === 'publish') {
            $this->fast($post->ID, 'delete');
        } elseif ($post->post_type === 'product_variation' && $post->post_parent) {
            $this->dirty([(int) $post->post_parent]);
        }
    }

    public function onRemove(int $postId): void
    {
        if (!Config::syncEnabled()) {
            return;
        }
        $type = get_post_type($postId);
        if ($type === 'product') {
            $this->fast($postId, 'delete');
        } elseif ($type === 'product_variation' && ($parent = (int) wp_get_post_parent_id($postId))) {
            $this->dirty([$parent]);
        }
    }

    // ---- taxonomies ----

    private function relevantTaxonomy(string $taxonomy): bool
    {
        return $taxonomy === 'product_cat' || str_starts_with($taxonomy, 'pa_') || $taxonomy === Config::brandTaxonomy();
    }

    public function onSetObjectTerms(int $objectId, $terms, $ttIds, string $taxonomy): void
    {
        if (Config::syncEnabled() && $this->relevantTaxonomy($taxonomy) && get_post_type($objectId) === 'product') {
            $this->dirty([$objectId]);
        }
    }

    public function onTermEdited(int $termId, int $ttId, string $taxonomy): void
    {
        if (!Config::syncEnabled() || !$this->relevantTaxonomy($taxonomy)) {
            return;
        }
        $terms = [$termId];
        if (is_taxonomy_hierarchical($taxonomy)) {
            // category names are indexed with their ancestors
            $children = get_term_children($termId, $taxonomy);
            $terms = array_merge($terms, is_array($children) ? $children : []);
        }
        $ids = get_objects_in_term($terms, $taxonomy);
        $this->dirty(is_array($ids) ? array_map('intval', $ids) : []);
        $this->markTaxonomiesDirty($taxonomy);
    }

    public function onTermDeleted(int $termId, int $ttId, string $taxonomy, $deleted, $objectIds = []): void
    {
        if (Config::syncEnabled() && $this->relevantTaxonomy($taxonomy)) {
            $this->dirty(array_map('intval', (array) $objectIds));
            $this->markTaxonomiesDirty($taxonomy);
        }
    }

    private function markTaxonomiesDirty(string $taxonomy): void
    {
        if ($taxonomy === 'product_cat' || $taxonomy === Config::brandTaxonomy()) {
            update_option(State::TAX_DIRTY, 1, false);
            $this->scheduleDrain();
        }
    }

    // ---- queue + fast lane ----

    private function dirty(array $ids, int $priority = QueueStore::PRIORITY_NORMAL): void
    {
        if ($ids) {
            $this->store->push($ids, $priority);
            $this->scheduleDrain();
        }
    }

    private function fast(int $id, string $op): void
    {
        if (($this->fast[$id] ?? null) !== 'delete') {
            $this->fast[$id] = $op;
        }
    }

    /** One async drain per request (Action Scheduler dedupes across requests). */
    private function scheduleDrain(): void
    {
        if (!$this->drainScheduled) {
            $this->drainScheduled = true;
            \EurekaSearch\Plugin::scheduleDrainSoon();
        }
    }

    /** @return array<int, 'patch'|'delete'> pending fast-lane ops (tests, CLI) */
    public function pending(): array
    {
        return $this->fast;
    }

    /** At shutdown: few ids -> direct PATCH/DELETE (<= 5 s propagation); many / outage -> high-priority queue. */
    public function flush(): void
    {
        if (!$this->fast) {
            return;
        }
        $ops = $this->fast;
        $this->fast = [];
        if (count($ops) > self::FAST_LIMIT || State::paused() || get_transient(State::FAST_DOWN)) {
            $this->dirty(array_keys($ops), QueueStore::PRIORITY_HIGH);
            return;
        }
        /** @var GatewayClient $gw */
        $gw = ($this->gateway)();
        foreach ($ops as $id => $op) {
            try {
                $p = $op === 'patch' ? wc_get_product($id) : null;
                if ($op === 'delete' || !$this->extractor->isIndexable($p ?: null)) {
                    $gw->delete($id);
                } else {
                    $gw->patch($id, $this->extractor->extractPatch($p));
                }
            } catch (GatewayException $e) {
                if ($e->isNotFound()) {
                    $this->dirty([$id]); // not indexed yet: full upsert
                    continue;
                }
                // outage: stop direct calls for a minute so checkout never waits on a dead gateway
                set_transient(State::FAST_DOWN, 1, MINUTE_IN_SECONDS);
                State::error("fast lane #$id: " . $e->getMessage());
                $rest = array_keys(array_slice($ops, array_search($id, array_keys($ops), true), null, true));
                $this->dirty($rest, QueueStore::PRIORITY_HIGH);
                return;
            }
        }
    }
}
