import ipaddress
import secrets
import socket
import time
from collections.abc import Callable
from math import ceil

DEFAULT_RATE_LIMIT = 60
COARSE_RATE_LIMIT = 600
DEFAULT_RATE_WINDOW_SECONDS = 60


def unique_fields(pairs: list[tuple[str, object]]) -> dict[str, object]:
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Repeated field")
    return fields


def authorized(supplied: str | None, expected: str | None) -> bool:
    if not expected:
        return False
    return secrets.compare_digest((supplied or "").encode(), expected.encode())


def normalize_address(value: str | None) -> str | None:
    if not value:
        return None
    try:
        return str(ipaddress.ip_address(value.strip()))
    except ValueError:
        return None


def cloudflare_trusted(peer: str | None, setting: str | None) -> bool:
    if setting and setting.strip().lower() in {"1", "true", "yes", "on"}:
        return True
    peer_ip = normalize_address(peer)
    if not peer_ip:
        return False
    try:
        infos = socket.getaddrinfo("cloudflared", None, type=socket.SOCK_STREAM)
    except OSError:
        return False
    return any(
        isinstance(info[4][0], str) and normalize_address(info[4][0]) == peer_ip
        for info in infos
    )


def client_address(
    peer: str | None,
    forwarded: str | None = None,
    cloudflare: str | None = None,
    *,
    trust_cloudflare: bool = False,
) -> str:
    if address := normalize_address(forwarded):
        return address
    if trust_cloudflare and (address := normalize_address(cloudflare)):
        return address
    return normalize_address(peer) or peer or "unknown"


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
