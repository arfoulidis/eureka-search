<?php

namespace EurekaSearch\Sync;

final class GatewayException extends \RuntimeException
{
    /** @param int $status HTTP status, 0 = transport failure (DNS, timeout, refused) */
    public function __construct(string $message, public readonly int $status = 0)
    {
        parent::__construct($message, $status);
    }

    public function isNotFound(): bool
    {
        return $this->status === 404;
    }
}
