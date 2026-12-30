import gzip
import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from email.message import Message
from io import BytesIO
from pathlib import Path
from typing import Any, ClassVar
from urllib.error import HTTPError
from urllib.request import Request

import pytest
from conftest import API_KEY
from fastapi.testclient import TestClient

from meridian.main import app
from meridian.models import FilingTable, FilingText
from meridian.providers import filing_text

ACCESSION = "0000000007-26-000001"
ARCHIVE = "https://www.sec.gov/Archives/edgar/data/7/000000000726000001/"
SUBMISSIONS = "https://data.sec.gov/submissions/CIK0000000007.json"
HTML = b"""<html><head><title>unwanted</title><style>body{color:red}</style></head>
<body><ix:header><ix:hidden>unwanted</ix:hidden></ix:header>
<div style="display: none"><p>unwanted</p></div>
<h1>Annual <i>report</i></h1>
<div><span style="font-weight:700">Item 1. Business</span></div>
<p>Costs &amp; expenses: <ix:nonfraction>1,200</ix:nonfraction>.</p>
<script>unwanted()</script><iframe>unwanted</iframe><svg>unwanted</svg>
<img src="https://invalid.test/image"><p hidden>unwanted</p>
<a href="javascript:unwanted()">Note</a> <b>one</b>
<table><tr><th rowspan="2">Year</th><th colspan="2">Revenue</th></tr>
<tr><td></td><td><span>3</span>0</td></tr></table>
<p>After the table.</p></body></html>"""


def recent(*forms: str) -> dict[str, Any]:
    return {
        "cik": "0000000007",
        "name": "Sample issuer",
        "filings": {
            "recent": {
                "accessionNumber": [
                    f"0000000007-26-{i + 1:06d}" for i in range(len(forms))
                ],
                "form": forms,
                "filingDate": ["2026-03-10"] * len(forms),
                "reportDate": ["" if f == "8-K" else "2025-12-31" for f in forms],
                "acceptanceDateTime": [
                    f"2026-03-10T12:{i:02d}:00.000Z" for i in range(len(forms))
                ],
                "primaryDocument": [
                    "xslF345X06/ownership.xml" if f == "4" else "report.htm"
                    for f in forms
                ],
            }
        },
    }


class Sec:
    def __init__(self) -> None:
        self.calls: list[str] = []
        self.data = recent("10-K", "4", "8-K", "10-Q", "DEF 14A", "S-8")
        self.document = HTML
        self.status = 200

    def __call__(self, request: Request, timeout: int) -> BytesIO:
        class Response(BytesIO):
            headers: ClassVar = {"Content-Encoding": "gzip"}

        assert timeout == 4 and request.get_header("User-agent") == "App app@sec.test"
        url = request.full_url
        self.calls.append(url)
        if self.status != 200:
            headers = Message()
            headers["Retry-After"] = "120"
            raise HTTPError(url, self.status, "private details", headers, None)
        if url.endswith("/company_tickers.json"):
            content = json.dumps(
                {
                    "0": {"ticker": "ALFA", "cik_str": 7},
                    "1": {"ticker": "ALFA-B", "cik_str": 7},
                }
            ).encode()
        elif url == SUBMISSIONS:
            content = json.dumps(self.data).encode()
        else:
            content = self.document
        return Response(gzip.compress(content))


@pytest.fixture
def sec(monkeypatch: pytest.MonkeyPatch) -> Sec:
    source = Sec()
    monkeypatch.setenv("SEC_USER_AGENT", "App app@sec.test")
    monkeypatch.setattr("meridian.providers.edgar.urlopen", source)
    return source


@pytest.fixture
def client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, sec: Sec
) -> Iterator[TestClient]:
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    with TestClient(app, headers=API_KEY) as browser:
        yield browser


def test_newest_first_filter_before_limit_and_shared_cik(
    client: TestClient, sec: Sec
) -> None:
    sec.data = recent("DEF 14A", "10-K", "10-Q", "8-K", "S-8", *(["4"] * 30))
    result = client.get("/filings/alfa")
    assert result.status_code == 200
    body = result.json()
    assert body["source"] == "SEC EDGAR" and not body["stale"]
    assert datetime.fromisoformat(body["asOf"]).tzinfo
    assert datetime.fromisoformat(body["expiresAt"]) - datetime.fromisoformat(
        body["asOf"]
    ) >= timedelta(hours=23, minutes=59)
    data = body["data"]
    assert data["symbol"] == "ALFA" and data["name"] == "Sample issuer"
    assert data["limit"] == len(data["items"]) == 25
    assert data["items"][0]["accession"].endswith("000035")
    assert data["items"][-1]["accession"].endswith("000011")
    for form in ("10-K", "10-Q", "8-K", "DEF 14A", "4"):
        page = client.get("/filings/ALFA-B", params={"form": form}).json()["data"]
        assert page["symbol"] == "ALFA-B"
        assert len(page["items"]) == (25 if form == "4" else 1)
        row = page["items"][0]
        assert row["form"] == form and row["filed"] == "2026-03-10"
        assert row["reportDate"] == (None if form == "8-K" else "2025-12-31")
        if form == "DEF 14A":
            assert row["url"] == ARCHIVE + "report.htm"
    assert len(sec.calls) == 2 and sec.calls[-1] == SUBMISSIONS


def test_registry_and_document_errors_are_dated_and_read_only(
    client: TestClient, sec: Sec
) -> None:
    for path, status in (
        ("/filings/!bad", 422),
        ("/filings/ALFA?form=S-8", 422),
        ("/filing/ALFA/invalid", 422),
        ("/filings/SAP.DE", 404),
        ("/filings/UNKNOWN", 404),
        ("/filing/ALFA/0000000007-26-000006", 404),
    ):
        response = client.get(path)
        assert response.status_code == status and response.json()["source"]
        assert datetime.fromisoformat(response.json()["asOf"]).tzinfo
    assert client.post("/filings/ALFA").status_code == 405
    assert len(sec.calls) == 2
    sec.status = 429
    response = client.get(f"/filing/ALFA/{ACCESSION}")
    assert response.status_code == 429 and response.headers["Retry-After"] == "120"
    assert "private" not in response.text and response.json()["source"] == "SEC EDGAR"
    assert client.get("/filings/ALFA").is_success
    assert client.get("/fundamentals/ALFA").status_code == 429
    assert len(sec.calls) == 3


def test_only_safe_reading_blocks_and_exact_form_4_path(
    client: TestClient, sec: Sec
) -> None:
    first = client.get(f"/filing/ALFA/{ACCESSION}")
    assert first.status_code == 200
    assert sec.calls[-1] == ARCHIVE + "report.htm"
    assert all(
        term not in first.text
        for term in ("unwanted", "invalid.test", "color:red", "<html")
    )
    assert first.json()["source"] == "SEC EDGAR" and first.json()["asOf"]
    data = first.json()["data"]
    assert not data["truncated"] and data["filing"]["url"] == sec.calls[-1]
    blocks = data["blocks"]
    assert [b["kind"] for b in blocks] == [
        "heading",
        "heading",
        "paragraph",
        "paragraph",
        "table",
        "paragraph",
    ]
    assert [b["text"] for b in blocks if "text" in b] == [
        "Annual report",
        "Item 1. Business",
        "Costs & expenses: 1,200.",
        "Note one",
        "After the table.",
    ]
    rows = blocks[4]["rows"]
    assert rows[0][0]["header"] and rows[0][0]["rowSpan"] == 2
    assert rows[0][1]["colSpan"] == 2
    assert [cell["text"] for cell in rows[1]] == ["", "30"]
    assert client.get(f"/filing/ALFA-B/{ACCESSION}").json() == first.json()
    assert len(sec.calls) == 3
    other = client.get("/filing/ALFA/0000000007-26-000002").json()
    assert other["data"]["filing"]["form"] == "4"
    assert sec.calls[-1].endswith("/000000000726000002/xslF345X06/ownership.xml")


def test_incomplete_index_or_unreadable_primary_keeps_other_filings(
    client: TestClient, sec: Sec
) -> None:
    rows = sec.data["filings"]["recent"]
    rows["primaryDocument"][0] = "../other/report.htm"
    rows["accessionNumber"][1] = "malformed"
    data = client.get("/filings/ALFA").json()["data"]
    assert data["omitted"] == 1 and len(data["items"]) == 4
    filing = data["items"][-1]
    assert (
        not filing["readable"] and filing["url"] == ARCHIVE + ACCESSION + "-index.htm"
    )
    assert client.get(f"/filing/ALFA/{ACCESSION}").status_code == 404
    assert len(sec.calls) == 2
    sec.document = b"<html><body><img src='sketch.png'></body></html>"
    response = client.get("/filing/ALFA/0000000007-26-000003")
    assert (
        response.status_code == 502
        and "readable" in response.json()["error"]["message"]
    )
    assert client.get("/filings/ALFA").json()["data"] == data


@pytest.mark.parametrize("bad", ["cik", "dates", "misaligned"])
def test_bad_sec_payload_is_not_an_empty_list(
    client: TestClient, sec: Sec, bad: str
) -> None:
    if bad == "cik":
        sec.data["cik"] = "0000000009"
    elif bad == "dates":
        sec.data["filings"]["recent"]["filingDate"] = ["bad"] * 6
    else:
        sec.data["filings"]["recent"]["reportDate"].pop()
    assert client.get("/filings/ALFA").status_code == 502


def test_empty_filter_and_independent_document_failure(
    client: TestClient, sec: Sec
) -> None:
    sec.data = recent("8-K")
    assert client.get("/filings/ALFA?form=10-K").json()["data"]["items"] == []
    sec.status = 404
    response = client.get(f"/filing/ALFA/{ACCESSION}")
    assert (
        response.status_code == 404
        and "document" in response.json()["error"]["message"]
    )
    assert len(client.get("/filings/ALFA").json()["data"]["items"]) == 1


def test_bounded_gzip_preview_with_original(client: TestClient, sec: Sec) -> None:
    sec.document = b"<html><body><p>First</p>" + b" " * (2 * 1024**2) + b"<p>Last</p>"
    data = client.get(f"/filing/ALFA/{ACCESSION}").json()["data"]
    assert data["truncated"] and data["blocks"] == [
        {"kind": "paragraph", "text": "First"}
    ]
    assert data["filing"]["url"] == ARCHIVE + "report.htm"


def test_missing_contact_never_requests_the_sec(
    client: TestClient, sec: Sec, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("SEC_USER_AGENT")
    result = client.get("/filings/ALFA")
    assert (
        result.status_code == 503 and result.json()["error"]["code"] == "not_configured"
    )
    assert sec.calls == []


@pytest.mark.parametrize("expired", ["tickers", "submissions", "document"])
def test_stale_dependency_keeps_last_good_document_and_its_own_dates(
    client: TestClient, sec: Sec, monkeypatch: pytest.MonkeyPatch, expired: str
) -> None:
    path = f"/filing/ALFA/{ACCESSION}?wait=true"
    first = client.get(path).json()
    reader = app.state.filings
    cache = {
        "tickers": app.state.fundamentals.index,
        "submissions": reader.index,
        "document": reader.documents,
    }[expired]
    later = datetime.now(UTC) + timedelta(days=1, minutes=1)
    monkeypatch.setattr(cache, "now", lambda: later)
    monkeypatch.setattr(reader.limit, "now", lambda: later)
    sec.status = 429
    stale = client.get(path).json()
    assert stale["stale"] and not stale["refreshing"]
    assert stale["reason"] == "EDGAR rate limit reached."
    assert stale["data"] == first["data"] and stale["asOf"] == first["asOf"]
    assert stale["expiresAt"] == first["expiresAt"]
    listing = client.get("/filings/ALFA?wait=true").json()
    assert listing["stale"] == (expired != "document")
    if expired != "document":
        missing = client.get("/filing/ALFA/0000000007-26-999999")
        assert missing.status_code == 503
    assert len(sec.calls) == 4
    sec.status = 200
    later += timedelta(seconds=119)
    assert client.get(path).json()["stale"] and len(sec.calls) == 4
    later += timedelta(seconds=2)
    recovered = client.get(path).json()
    assert not recovered["stale"] and not recovered["reason"]
    assert recovered["data"]["blocks"] == first["data"]["blocks"]
    assert (recovered["asOf"] != first["asOf"]) == (expired == "document")
    assert len(sec.calls) == 5


def test_downstream_limits_stop_before_partial_rows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    content = (
        b"<p>Intro</p><table><tr><th>Revenue</th></tr><tr><td>12,345</td></tr></table>"
    )
    monkeypatch.setattr(filing_text, "DOCUMENT_BYTES", content.index(b","))
    blocks, truncated = filing_text.reading_blocks(content)
    assert truncated and len(blocks) == 2
    assert isinstance(blocks[1], FilingTable) and len(blocks[1].rows) == 1
    assert blocks[1].rows[0][0].text == "Revenue"
    monkeypatch.setattr(filing_text, "DOCUMENT_BYTES", len(content))
    monkeypatch.setattr(filing_text, "MAX_CELLS", 1)
    cells, truncated = filing_text.reading_blocks(content)
    assert truncated and cells == blocks
    monkeypatch.setattr(filing_text, "MAX_BLOCKS", 1)
    limited, truncated = filing_text.reading_blocks(content)
    assert truncated and limited == blocks[:1]
    monkeypatch.setattr(filing_text, "MAX_CHARACTERS", 4)
    limited, truncated = filing_text.reading_blocks(content)
    assert truncated and limited == [FilingText(kind="paragraph", text="Int…")]


def test_byte_limit_never_presents_an_unfinished_paragraph_as_complete(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    content = b"<p>Intro</p><p>Revenue: <span>12</span>,345</p>"
    monkeypatch.setattr(filing_text, "DOCUMENT_BYTES", content.index(b","))
    blocks, truncated = filing_text.reading_blocks(content)
    assert truncated and blocks == [FilingText(kind="paragraph", text="Intro")]


def test_no_soft_error_page_or_non_html_presented_as_a_filing(
    client: TestClient, sec: Sec
) -> None:
    sec.document = b"Service unavailable"
    assert client.get(f"/filing/ALFA/{ACCESSION}").status_code == 502
    sec.document = (
        b"<html><head><title>SEC.gov | Request Rate Threshold Exceeded</title></head>"
        b"<body><p>Your request is limited.</p></body></html>"
    )
    response = client.get("/filing/ALFA/0000000007-26-000002")
    assert response.status_code == 429 and response.headers["Retry-After"] == "60"
    assert "Your request" not in response.text


def test_nested_layout_keeps_cell_boundaries_and_inline_numbers() -> None:
    content = b"""<table><tr><td><strong>Accounts</strong>
    <table><tr><th>Name<br>and date</th><th>Value</th></tr>
    <tr><td>Item<p>2026</p></td><td>(<ix:nonfraction>3,500</ix:nonfraction>)</td></tr>
    </table></td></tr></table>"""
    blocks, truncated = filing_text.reading_blocks(content)
    assert not truncated and len(blocks) == 2
    assert blocks[0] == FilingText(kind="heading", text="Accounts")
    assert isinstance(blocks[1], FilingTable)
    assert [[cell.text for cell in row] for row in blocks[1].rows] == [
        ["Name and date", "Value"],
        ["Item 2026", "(3,500)"],
    ]
