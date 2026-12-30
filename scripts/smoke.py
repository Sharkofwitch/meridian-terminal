"""Check both services. External provider requests require an explicit live flag."""

import argparse
import csv
import json
import os
import sys
from datetime import UTC, datetime, timedelta
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import urlopen
from zoneinfo import ZoneInfo

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--live", action="store_true", help="contact external providers")
parser.add_argument(
    "--live-macro", action="store_true", help="probe only macro sources"
)
parser.add_argument("--live-news", action="store_true", help="probe only the RSS feeds")
parser.add_argument(
    "--live-screener", action="store_true", help="check the curated US stock snapshot"
)
parser.add_argument(
    "--live-compare", action="store_true", help="compare two histories and their CSV"
)
parser.add_argument(
    "--live-filings",
    action="store_true",
    help="check five SEC forms and reading blocks",
)
parser.add_argument(
    "--live-calendar", action="store_true", help="check schedules and Yahoo earnings"
)
base = os.environ.get("BASE_URL", "http://127.0.0.1:3000")
args = parser.parse_args()

for path, source in [("/health", "Meridian web"), ("/api/health", "Meridian API")]:
    with urlopen(base + path, timeout=8) as response:
        body = json.load(response)
        assert body["source"] == source and body["stale"] is False
        assert body["data"]["status"] == "ok"
        assert datetime.fromisoformat(body["asOf"]).tzinfo
        print(f"{path} {response.status} · {source} · {body['asOf']} · ok")

for path, status, source in (
    ("/api/bars/AAPL?range=invalid", 422, "Meridian API"),
    ("/api/openapi.json", 404, "Meridian web"),
    ("/api/fundamentals/SAP.DE", 404, "SEC EDGAR"),
    ("/api/filings/SAP.DE", 404, "SEC EDGAR"),
    ("/api/filings/AAPL?form=invalid", 422, "Meridian API"),
    ("/api/filing/AAPL/report.htm", 404, "Meridian web"),
    ("/api/macro/UNKNOWN", 404, "Meridian API"),
    ("/api/news?topic=unknown", 422, "Meridian API"),
    ("/api/sentiment?symbol=!bad", 422, "Meridian API"),
    ("/api/screener?wait=invalid", 422, "Meridian API"),
    ("/api/screener/AAPL", 404, "Meridian web"),
    ("/api/compare?symbols=AAPL,AAPL", 422, "Meridian API"),
    ("/api/export/compare.csv?symbols=AAPL", 422, "Meridian API"),
    # Invalid wait exercises the route without reading the positions file.
    ("/api/portfolio?wait=invalid", 422, "Meridian API"),
    ("/api/calendar?wait=invalid", 422, "Meridian API"),
    ("/api/earnings?symbols=!", 422, "Meridian API"),
    ("/api/earnings/AAPL", 404, "Meridian web"),
):
    try:
        urlopen(base + path, timeout=8)
    except HTTPError as exc:
        body = json.load(exc)
        if path == "/api/portfolio?wait=invalid":
            assert "no-store" in exc.headers.get("Cache-Control", "")
            if exc.code == 503:
                assert body["source"] == "Meridian web" and body["asOf"]
                assert body["error"]["code"] == "not_configured"
                print(f"{path} 503 · Meridian web · {body['asOf']} · access off")
                continue
        assert exc.code == status and body["source"] == source
        assert body["error"]["code"] == (
            "not_found" if status == 404 else "unprocessable_entity"
        )
        print(f"{path} {exc.code} · {source} · {body['asOf']} · ok")
    else:
        raise AssertionError(f"Unexpected success: {path}")

if args.live or args.live_macro or args.live_screener or args.live_calendar:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

if args.live or args.live_calendar:
    from meridian.screener import UNIVERSE

    with urlopen(base + "/api/calendar?wait=true", timeout=22) as response:
        body = json.load(response)
        assert body["source"] and body["asOf"] and not body["stale"]
        assert tuple(body["data"]["universe"]) == UNIVERSE
        schedules = body["data"]["schedules"]
        assert len(schedules) == 4
        for schedule in schedules:
            assert schedule["source"] and schedule["asOf"] and schedule["zone"]
            assert schedule["dates"] == sorted(set(schedule["dates"]))
        print(
            f"/api/calendar {response.status} · {body['asOf']} · {len(schedules)} schedules"
        )

    berlin = ZoneInfo("Europe/Berlin")
    now = datetime.now(berlin).replace(second=0, microsecond=0)
    covered = in_window = estimates = previous = 0
    for offset in range(0, len(UNIVERSE), 5):
        symbols = UNIVERSE[offset : offset + 5]
        path = "/api/earnings?wait=true&symbols=" + ",".join(symbols)
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
        assert body["source"] and body["asOf"] and not body["stale"]
        for symbol, row in zip(symbols, body["data"], strict=True):
            assert row["source"] and row["asOf"]
            if "error" in row:
                print(f"{symbol} · {row['source']} · {row['error']['code']}")
                continue
            data = row["data"]
            assert data["symbol"] == symbol
            assert data["source"] == row["source"] and data["asOf"] == row["asOf"]
            previous += data["previous"] is not None
            for event in data["events"]:
                at = datetime.fromisoformat(event["at"])
                assert event["zone"] and (len(event["at"]) == 10 or at.tzinfo)
                if at.tzinfo and not event["session"] and at < now:
                    continue
                day = at.astimezone(berlin).date() if at.tzinfo else at.date()
                if day >= now.date():
                    covered += 1
                    in_window += day < now.date() + timedelta(days=14)
                    estimates += event["estimated"] is True
                    break
    print(
        f"/api/earnings · {body['asOf']} · {covered}/{len(UNIVERSE)} dated "
        f"({estimates} estimated) · {in_window} in 14 days · {previous} previous EPS surprises"
    )
    assert covered, "No upcoming earnings dates in the sample"

if args.live or args.live_screener:
    from meridian.screener import UNIVERSE

    path = "/api/screener?wait=true"
    with urlopen(base + path, timeout=22) as response:
        body = json.load(response)
        rows = body["data"]["rows"]
        assert tuple(row["symbol"] for row in rows) == UNIVERSE
        assert not body["stale"] and not body["refreshing"]
        coverage = {}
        for part, fields in (
            (
                "market",
                ("price", "changePct", "dividendYield", "fromHigh", "fromLow", "rsi"),
            ),
            ("facts", ("marketCap", "pe", "netMargin", "revenueCagr", "netDebtEbitda")),
        ):
            for field in fields:
                coverage[field] = sum(
                    row[part].get("data", {}).get(field) is not None for row in rows
                )
        print(
            f"{path} {response.status} · {body['source']} · {body['asOf']} · {len(rows)} stocks · {coverage}"
        )
        for row in rows:
            market, facts = row["market"], row["facts"]
            if "data" in market:
                quote = market["data"]
                assert quote["symbol"] == row["symbol"] and quote["currency"] == "USD"
                assert (
                    market["source"] == quote["source"]
                    and market["asOf"] == quote["asOf"]
                )
                assert quote["delay"] and quote["price"] > 0
                if quote["fromHigh"] is not None:
                    assert quote["fromHigh"] <= 0
                if quote["fromLow"] is not None:
                    assert quote["fromLow"] >= 0
                if quote["rsi"] is not None:
                    assert 0 <= quote["rsi"] <= 100
                if quote["dividendYield"] is not None:
                    assert quote["dividendYield"] >= 0
            else:
                assert market["error"]["message"]
            if "data" in facts:
                assert facts["source"] and facts["asOf"] >= facts["data"]["fiscalEnd"]
                if facts["data"]["marketCap"] is not None:
                    assert facts["data"]["marketCap"] > 0
            else:
                assert facts["error"]["message"]

if args.live or args.live_compare:
    query = "?symbols=AAPL,MSFT&range=3m"
    with urlopen(base + "/api/compare" + query + "&wait=true", timeout=22) as response:
        body = json.load(response)
        assert body["source"] and body["asOf"] and not body["stale"]
        rows = body["data"]["rows"]
        assert [row["symbol"] for row in rows] == ["AAPL", "MSFT"]
        left, right = [row["history"]["data"]["points"] for row in rows]
        assert len(left) >= 2 and [p["t"] for p in left] == [p["t"] for p in right]
    with urlopen(base + "/api/export/compare.csv" + query, timeout=22) as response:
        assert response.headers.get_content_type() == "text/csv"
        source, stamp, text = response.read().decode().split("\r\n", 2)
        assert source.startswith("# source: ") and stamp.startswith("# asOf: ")
        records = list(csv.DictReader(StringIO(text)))
        assert all(r["source"] and r["asOf"] and r["delay"] for r in records)
        assert len(records) == 2 + 2 * len(left)
        for row, points in zip(rows, (left, right), strict=True):
            daily = [
                r
                for r in records
                if r["symbol"] == row["symbol"] and r["kind"] == "close"
            ]
            for point, entry in zip(points, daily, strict=True):
                assert entry["date"] == point["t"]
                assert float(entry["close"]) == point["close"]
                assert (
                    float(entry["index100"])
                    == point["index"]
                    == 100 * (point["close"] / points[0]["close"])
                )
        print(
            f"/api/compare{query} · {body['asOf']} · {len(left)} shared dates · "
            f"{len(records)} CSV records · both series match"
        )

if args.live_filings:
    for form in ("10-K", "10-Q", "8-K", "DEF 14A", "4"):
        path = "/api/filings/AAPL?wait=true&form=" + form.replace(" ", "%20")
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
            assert body["source"] == "SEC EDGAR" and body["asOf"] and not body["stale"]
            filings = body["data"]["items"]
            assert 0 < len(filings) <= body["data"]["limit"] == 25
            assert all(item["form"] == form for item in filings)
            dates = [item["filed"] for item in filings]
            assert dates == sorted(dates, reverse=True)
            first = filings[0]
            assert first["url"].startswith("https://www.sec.gov/Archives/edgar/data/")
        path = f"/api/filing/AAPL/{first['accession']}?wait=true"
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
            assert body["source"] == "SEC EDGAR" and body["asOf"] and not body["stale"]
            doc = body["data"]
            assert doc["filing"] == first
            kinds = [block["kind"] for block in doc["blocks"]]
            assert kinds and ("table" in kinds or "paragraph" in kinds)
            assert set(kinds) <= {"table", "heading", "paragraph"}
            print(
                f"AAPL · {form} · {len(filings)} filings · {body['asOf']} · "
                f"{len(kinds)} blocks · {kinds.count('table')} tables · "
                f"truncated: {doc['truncated']}"
            )

if args.live or args.live_news:
    for query in ("topic=market", "symbol=NVDA"):
        path = f"/api/news?{query}&wait=true"
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
            data = body["data"]
            items = data["headlines"]
            assert 0 < len(items) <= 20 and not body["stale"]
            assert {f["source"] for f in data["feeds"] if f["status"] == "ok"} == {
                "Yahoo Finance RSS",
                "Google News RSS",
            }
            assert data["windowEnd"] == body["asOf"]
            start = datetime.fromisoformat(data["windowStart"])
            end = datetime.fromisoformat(data["windowEnd"])
            assert len({h["id"] for h in items}) == len(items)
            for h in items:
                assert start <= datetime.fromisoformat(h["publishedAt"]) <= end
                assert h["title"] and h["source"] and h["publisher"]
                assert h["url"].startswith(("http://", "https://"))
            tone = data["tone"]
            scores = [h["sentiment"] for h in items if h["sentiment"]]
            for label in ("positive", "neutral", "negative"):
                assert tone[label] == sum(s["label"] == label for s in scores)
            for score in scores:
                assert score["model"] == tone["model"] == "ProsusAI/finbert"
                assert 0 <= score["score"] <= 1 and score["scoredAt"]
            assert tone["status"] != "ready" or len(scores) == len(items)
            print(
                f"{path} {response.status} · {body['source']} · {body['asOf']} · "
                f"{len(items)} headlines · {tone['status']} · {len(scores)} scored"
            )

if args.live or args.live_macro:
    from meridian.macro import SERIES
    from meridian.providers import SourceError
    from meridian.providers.macro import TENORS, MacroSources

    key = os.getenv("FRED_API_KEY", "").strip()
    macro = MacroSources(key)
    today = datetime.now(UTC).date()
    try:
        ecb = macro.observations("ECBDFR", today)
        print(f"ECB · {ecb.asOf} · {len(ecb.points)} observations · ok")
        curve = macro.treasury(today)
        print(f"U.S. Treasury · {curve.asOf} · {curve.rates[curve.asOf]} · ok")
        if key:
            rate = macro.observations("DFF", today)
            print(f"FRED DFF · {rate.asOf} · {len(rate.points)} observations · ok")
    except SourceError as error:
        sys.exit(f"{error.source} · {error.status} · {error.message}")
    except Exception as error:  # noqa: BLE001 - never include the FRED query string
        sys.exit(f"Macro probe failed · {type(error).__name__}")

    if not key:
        print("FRED and proxied macro dashboard · skipped · FRED_API_KEY missing")
    else:
        path = "/api/macro/dashboard?wait=true"
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
            assert body["source"] and body["asOf"] and not body["stale"]
            rows = body["data"]["series"]
            for row in rows:
                assert "data" in row, (row["id"], row["error"]["message"])
                data = row["data"]
                assert row["source"] == data["source"] and row["asOf"] == data["asOf"]
                assert data["points"] and (data["nextRelease"] or data["releaseNote"])
                assert "calendar" not in (data["releaseNote"] or "")
            assert {row["data"]["id"] for row in rows} == SERIES.keys()
            points = body["data"]["curve"]["data"]["points"]
            assert [p["tenor"] for p in points] == list(TENORS)
            print(
                f"{path} {response.status} · {body['asOf']} · {len(rows)} series · ok"
            )

if args.live:
    from meridian.providers.edgar import Edgar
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

    if not os.getenv("SEC_USER_AGENT"):
        print("AAPL · SEC EDGAR · skipped · SEC_USER_AGENT missing")
    else:
        edgar = Edgar()
        try:
            facts = edgar.facts(edgar.tickers().byTicker["AAPL"])
        except SourceError as error:
            sys.exit(f"AAPL · {error.source} · {error.status} · {error.message}")
        except Exception as error:  # noqa: BLE001 - keep request data private
            sys.exit(f"AAPL · SEC EDGAR · unavailable · {type(error).__name__}")
        print(f"AAPL · {facts.source} · CIK {facts.cik} · filed {facts.asOf} · ok")
        path = "/api/fundamentals/AAPL?wait=true"
        with urlopen(base + path, timeout=22) as response:
            body = json.load(response)
            data = body["data"]
            assert not body["stale"] and body["source"] == facts.source
            assert body["asOf"] == data["asOf"] and data["cik"] == facts.cik
            years, quarters = len(data["annual"]), len(data["quarterly"])
            ratios = data["ratios"]
            assert years >= 6 and quarters >= 20 and len(ratios) == 13
            assert all(item["formula"] for item in ratios.values())
            assert ratios["FCF"]["value"] is not None
            print(
                f"{path} {response.status} · {body['source']} · {body['asOf']} · "
                f"{years} FY · {quarters} quarters · {len(ratios)} formulas · ok"
            )
