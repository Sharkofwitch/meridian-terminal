from meridian.security import EdgeLimiter, authorized, client_address


def test_secret_comparison_requires_exact_configured_value() -> None:
    assert authorized("right", "right")
    assert not authorized(None, "right")
    assert not authorized("", "right")
    assert not authorized("right ", "right")
    assert not authorized("right", None)
    assert not authorized("", "")


def test_client_address_uses_only_a_valid_cloudflare_header() -> None:
    assert client_address("172.18.0.5", "203.0.113.7") == "203.0.113.7"
    assert client_address("172.18.0.5", "203.0.113.7, 10.0.0.1") == "172.18.0.5"
    assert client_address("172.18.0.5", "not-an-ip") == "172.18.0.5"
    assert client_address("172.18.0.5", None) == "172.18.0.5"
    assert client_address(None, None) == "unknown"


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
