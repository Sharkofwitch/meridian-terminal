import ipaddress
import secrets
import time
from collections.abc import Callable
from math import ceil

DEFAULT_RATE_LIMIT = 60
DEFAULT_RATE_WINDOW_SECONDS = 60


def authorized(supplied: str | None, expected: str | None) -> bool:
    if not expected:
        return False
    return secrets.compare_digest((supplied or "").encode(), expected.encode())


def client_address(peer: str | None, cloudflare: str | None) -> str:
    # Cloudflare replaces this header at the edge; compose keeps the API off
    # the public interface, so a validated value is the real client address.
    if cloudflare:
        try:
            return str(ipaddress.ip_address(cloudflare.strip()))
        except ValueError:
            pass
    return peer or "unknown"


class EdgeLimiter:
    """Simple fixed-window request budget per client address."""

    def __init__(
        self,
        limit: int = DEFAULT_RATE_LIMIT,
        window: int = DEFAULT_RATE_WINDOW_SECONDS,
        now: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limit = limit
        self.window = window
        self.now = now
        self.buckets: dict[str, tuple[float, int]] = {}

    def check(self, address: str) -> int:
        now = self.now()
        if len(self.buckets) > 1024:
            self.buckets = {
                key: bucket
                for key, bucket in self.buckets.items()
                if now - bucket[0] < self.window
            }
        started, count = self.buckets.get(address, (now, 0))
        if now - started >= self.window:
            started, count = now, 0
        if count >= self.limit:
            return max(1, ceil(self.window - (now - started)))
        self.buckets[address] = (started, count + 1)
        return 0
