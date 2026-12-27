<?php

namespace EurekaSearch\Sync;

use EurekaSearch\Config;

/** Authenticated server-to-server client for the Search Gateway (ingest key, Bearer). */
final class GatewayClient
{
    public function __construct(
        private readonly string $baseUrl,
        private readonly string $ingestKey,
        private readonly float $timeout = 20.0,
    ) {
    }

    public static function fromConfig(): self
    {
        return new self(Config::gatewayUrl(), Config::ingestKey());
    }

    /** Upsert products. `$collection` targets a reindex build, otherwise the live alias. */
    public function ingest(array $products, ?string $collection = null): int
    {
        if (!$products) {
            return 0;
        }
        $body = ['products' => array_values($products)];
        if ($collection !== null) {
            $body['collection'] = $collection;
        }
        return (int) ($this->request('POST', '/v1/ingest', $body, 60.0)['imported'] ?? 0);
    }

    /** Fast stock/price patch. Throws \RuntimeException(code 404) when the doc is not indexed yet. */
    public function patch(int|string $id, array $fields, float $timeout = 3.0): void
    {
        $this->request('PATCH', '/v1/products/' . rawurlencode((string) $id), $fields, $timeout);
    }

    public function delete(int|string $id, float $timeout = 3.0): void
    {
        $this->request('DELETE', '/v1/products/' . rawurlencode((string) $id), null, $timeout);
    }

    /** @param array<int|string> $ids */
    public function deleteMany(array $ids): int
    {
        $n = 0;
        foreach (array_chunk(array_values($ids), 1000) as $chunk) {
            $n += (int) ($this->request('POST', '/v1/products/delete', ['ids' => array_map('strval', $chunk)])['deleted'] ?? 0);
        }
        return $n;
    }

    /** @return string[] ids currently in the live collection */
    public function ids(): array
    {
        return array_map('strval', $this->request('GET', '/v1/products/ids', null, 60.0)['ids'] ?? []);
    }

    public function taxonomies(array $items, bool $replace = true): int
    {
        return (int) ($this->request('POST', '/v1/taxonomies', ['items' => array_values($items), 'replace' => $replace])['imported'] ?? 0);
    }

    public function reindexStart(): string
    {
        return (string) $this->request('POST', '/v1/reindex/start', new \stdClass())['collection'];
    }

    public function reindexFinish(string $collection, int $expected): array
    {
        return $this->request('POST', '/v1/reindex/finish', ['collection' => $collection, 'expected' => $expected], 60.0);
    }

    public function reindexAbort(string $collection): void
    {
        $this->request('POST', '/v1/reindex/abort', ['collection' => $collection]);
    }

    public function explain(string $q, array $params = []): array
    {
        return $this->request('GET', '/v1/explain?' . http_build_query(['q' => $q] + $params));
    }

    public function health(): bool
    {
        try {
            $this->request('GET', '/healthz', null, 3.0, false);
            return true;
        } catch (\RuntimeException) {
            return false;
        }
    }

    private function request(string $method, string $path, mixed $body = null, ?float $timeout = null, bool $auth = true): array
    {
        if ($this->baseUrl === '') {
            throw new \RuntimeException('Gateway URL not configured');
        }
        $args = [
            'method' => $method,
            'timeout' => $timeout ?? $this->timeout,
            'redirection' => 0,
            'headers' => ['Accept' => 'application/json'],
            'user-agent' => 'eureka-search-wp/' . (defined('EUREKA_SEARCH_VERSION') ? EUREKA_SEARCH_VERSION : 'dev'),
        ];
        if ($auth) {
            $args['headers']['Authorization'] = 'Bearer ' . $this->ingestKey;
        }
        if ($body !== null) {
            $args['headers']['Content-Type'] = 'application/json';
            $args['body'] = json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR);
        }

        $res = wp_remote_request($this->baseUrl . $path, $args);
        if (is_wp_error($res)) {
            throw new \RuntimeException("$method $path: " . $res->get_error_message(), 0);
        }
        $status = (int) wp_remote_retrieve_response_code($res);
        $raw = (string) wp_remote_retrieve_body($res);
        $json = $raw === '' ? [] : json_decode($raw, true);
        if ($status < 200 || $status >= 300) {
            $msg = is_array($json) && isset($json['error']) ? (string) $json['error'] : substr($raw, 0, 200);
            throw new \RuntimeException("$method $path: HTTP $status $msg", $status);
        }
        return is_array($json) ? $json : [];
    }
}
