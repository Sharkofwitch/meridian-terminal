"""Check both services through the URL used by the browser."""

import json
import os
from datetime import datetime
from urllib.request import urlopen

base = os.environ.get("BASE_URL", "http://127.0.0.1:3000")
for path, source in [("/health", "Meridian web"), ("/api/health", "Meridian API")]:
    with urlopen(base + path, timeout=8) as response:
        body = json.load(response)
        assert body["source"] == source and body["stale"] is False
        assert body["data"]["status"] == "ok"
        assert datetime.fromisoformat(body["asOf"]).tzinfo
        print(f"{path} {response.status} · {source} · {body['asOf']} · ok")
