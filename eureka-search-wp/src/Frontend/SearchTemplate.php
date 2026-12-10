<?php

namespace EurekaSearch\Frontend;

/** Bypasses WP_Query search SQL and mounts the Typesense-powered faceted results container. */
final class SearchTemplate
{
    public function register(): void
    {
        add_filter('posts_pre_query', [$this, 'shortCircuitQuery'], 10, 2);
        add_filter('template_include', [$this, 'template'], 99);
        add_shortcode('eureka_search_results', [$this, 'shortcode']);
    }

    public function shortCircuitQuery(mixed $posts, \WP_Query $query): mixed
    {
        if ($query->is_main_query() && $query->is_search() && FallbackGuard::shouldInterceptResults()) {
            $query->found_posts = 0;
            $query->max_num_pages = 0;
            return [];
        }
        return $posts;
    }

    public function template(string $template): string
    {
        if (FallbackGuard::shouldInterceptResults()) {
            return dirname(EUREKA_SEARCH_FILE) . '/templates/search-results.php';
        }
        return $template;
    }

    public function shortcode(array $atts = []): string
    {
        return self::mountHtml((string) get_search_query());
    }

    public static function mountHtml(string $query): string
    {
        $fallbackUrl = add_query_arg('eureka_fallback', '1');
        $el = str_starts_with((string) get_locale(), 'el');
        $fallbackText = $el ? 'Προβολή κλασικής αναζήτησης' : 'View standard search';
        $loadingText = $el ? 'Φόρτωση αποτελεσμάτων…' : 'Loading results…';

        return sprintf(
            '<div id="eureka-search-results" data-query="%s"><p class="es-loading">%s</p><noscript><p><a href="%s">%s</a></p></noscript></div>',
            esc_attr($query),
            esc_html($loadingText),
            esc_url($fallbackUrl),
            esc_html($fallbackText)
        );
    }
}
