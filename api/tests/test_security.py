import socket

import pytest

from meridian.security import (
    EdgeLimiter,
    authorized,
    client_address,
    cloudflare_trusted,
    normalize_address,
)


def test_secret_comparison_requires_exact_configured_value() -> None:
    assert authorized("right", "right")
    assert not authorized(None, "right")
    assert not authorized("", "right")
    assert not authorized("right ", "right")
    assert not authorized("right", None)
    assert not authorized("", "")


def test_client_address_prefers_proxy_header_then_trusted_cloudflare_then_peer() -> (
    None
):
    assert normalize_address(" 203.0.113.7 ") == "203.0.113.7"
    assert normalize_address("not-an-ip") is None
    assert normalize_address(None) is None
    assert (
        client_address(
            "172.18.0.5",
            "203.0.113.7",
            "198.51.100.4",
            trust_cloudflare=False,
        )
        == "203.0.113.7"
    )
    assert (
        client_address("172.18.0.5", None, "198.51.100.4", trust_cloudflare=False)
        == "172.18.0.5"
    )
    assert (
        client_address("172.18.0.5", None, "198.51.100.4", trust_cloudflare=True)
        == "198.51.100.4"
    )
    assert (
        client_address(
            "172.18.0.5",
            "not-an-ip, 10.0.0.1",
            "198.51.100.4",
            trust_cloudflare=True,
        )
        == "198.51.100.4"
    )
    assert (
        client_address("172.18.0.5", None, "not-an-ip", trust_cloudflare=True)
        == "172.18.0.5"
    )
    assert client_address(None, None, None) == "unknown"


def test_cloudflare_header_trust_is_explicit_when_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable(*_args: object, **_kwargs: object) -> list[object]:
        raise OSError("no cloudflared service")

    monkeypatch.setattr(socket, "getaddrinfo", unavailable)
    assert not cloudflare_trusted("172.18.0.5", None)
    assert not cloudflare_trusted("172.18.0.5", "")
    assert not cloudflare_trusted("172.18.0.5", "0")
    for setting in ("1", "true", "TRUE", "yes", "on"):
        assert cloudflare_trusted("172.18.0.5", setting)
    assert cloudflare_trusted(None, "true")


def test_cloudflare_header_trust_accepts_the_cloudflared_service_peer(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("172.18.0.9", 0)),
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("172.18.0.10", 0)),
        ],
    )
    assert cloudflare_trusted("172.18.0.9", None)
    assert cloudflare_trusted("172.18.0.10", "0")
    assert not cloudflare_trusted("172.18.0.5", None)
    assert not cloudflare_trusted(None, None)


def test_edge_limiter_resets_after_its_window() -> None:
    now = 0.0
    limiter = EdgeLimiter(limit=2, window=60, now=lambda: now)
    assert limiter.check("203.0.113.7") == 0
    assert limiter.check("203.0.113.7") == 0
    assert limiter.check("203.0.113.7") == 60
    now = 59
    assert limiter.check("203.0.113.7") == 1
    assert limiter.check("203.0.113.8") == 0
    now = 60
    assert limiter.check("203.0.113.7") == 0
