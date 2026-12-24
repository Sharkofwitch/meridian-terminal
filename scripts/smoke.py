"""Check both services. Opt into one uncached AAPL probe per upstream."""

import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import urlopen

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--live", action="store_true", help="contact external providers")
base = os.environ.get("BASE_URL", "http://127.0.0.1:3000")
args = parser.parse_args()

for path, source in [("/health", "Meridian web"), ("/api/health", "Meridian API")]:
    with urlopen(base + path, timeout=8) as response:
        body = json.load(response)
        assert body["source"] == source and body["stale"] is False
        assert body["data"]["status"] == "ok"
        assert datetime.fromisoformat(body["asOf"]).tzinfo
        print(f"{path} {response.status} · {source} · {body['asOf']} · ok")

try:
    urlopen(base + "/api/bars/AAPL?range=invalid", timeout=8)
except HTTPError as exc:
    body = json.load(exc)
    assert exc.code == 422 and body["error"]["code"] == "unprocessable_entity"
    print(f"invalid range {exc.code} · {body['source']} · {body['asOf']} · ok")
else:
    raise AssertionError("Invalid range accepted")

if args.live:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))
    from meridian.providers import SourceError
    from meridian.providers.stooq import Stooq
    from meridian.providers.yahoo import Yahoo

    with TemporaryDirectory() as directory:
        for provider in (Yahoo(Path(directory)), Stooq()):
            try:
                result = (
                    provider.prices("AAPL", "max")
                    if isinstance(provider, Stooq)
                    else provider.quote("AAPL")
                )
            except SourceError as error:
                print(f"AAPL · {provider.name} · unavailable · {error.message}")
            except Exception as error:  # noqa: BLE001 - never print upstream URLs or keys
                print(f"AAPL · {provider.name} · unavailable · {type(error).__name__}")
            else:
                print(
                    f"AAPL · {result.source} · {result.asOf.isoformat()} · {result.delay} · ok"
                )

    for path in (
        "/api/quote/AAPL?wait=true",
        "/api/bars/AAPL?range=1y&wait=true",
        "/api/search?q=apple&wait=true",
    ):
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
            data = body["data"]
            assert not body["stale"] and body["source"] == data["source"]
            assert body["asOf"] == data["asOf"] and body["asOf"]
            if path.startswith("/api/search"):
                assert any(item["symbol"] == "AAPL" for item in data["results"])
            elif path.startswith("/api/bars"):
                assert data["bars"][-1]["symbol"] == "AAPL" and data["delay"]
            else:
                assert data["symbol"] == "AAPL" and data["price"] > 0 and data["delay"]
            print(f"{path} {response.status} · {body['source']} · {body['asOf']} · ok")
