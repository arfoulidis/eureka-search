<?php

namespace EurekaSearch\Frontend;

use EurekaSearch\Config;

/** Kill switch & fallback gate back to native WordPress / Relevanssi search. */
final class FallbackGuard
{
    public static function isFallbackRequest(): bool
    {
        return !empty($_GET['eureka_fallback']);
    }

    public static function isEnabled(): bool
    {
        $enabled = Config::searchEnabled()
            && Config::gatewayUrl() !== ''
            && Config::publicKey() !== ''
            && !self::isFallbackRequest();

        return (bool) apply_filters('eureka_search_frontend_enabled', $enabled);
    }

    public static function isShadowMode(): bool
    {
        return !Config::searchEnabled()
            && Config::shadowMode()
            && Config::gatewayUrl() !== ''
            && Config::publicKey() !== ''
            && !is_admin()
            && !self::isFallbackRequest();
    }

    public static function shouldLoadAssets(): bool
    {
        return self::isEnabled() || self::isShadowMode();
    }

    public static function shouldInterceptResults(): bool
    {
        return self::isEnabled() && Config::resultsEnabled() && !is_admin() && is_search();
    }
}
