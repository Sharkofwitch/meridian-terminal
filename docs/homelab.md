# Homelab API

Runbook for the Meridian FastAPI service on a homelab server. The API runs
in Docker with a SQLite cache on the `market-data` named volume and is
reached over HTTPS through **Cloudflare Tunnel**. The web frontend stays
local for now; a later Vercel frontend will use the same `API_URL` +
`API_SHARED_SECRET` contract.

## Contract

- Every API route except `GET /health` requires
  `X-Meridian-Key: <API_SHARED_SECRET>` (constant-time compare in
  `api/meridian/security.py`). Missing or wrong key returns the designed
  `401` envelope `{error: {code: "unauthorized", message}, asOf, source}`.
- `/health` is open and returns only the status envelope; it is exempt from
  the authenticated budget but still consumes the coarse pre-auth budget.
- The Next.js route handler adds `X-Meridian-Key` server-side from its own
  `API_SHARED_SECRET`. The key is never sent to the browser and is stripped
  from response headers. If the secret is missing the proxy returns `503`
  instead of calling the API without it.
- The proxy also sets a server-to-server `X-Meridian-Client-IP` header from
  the first validated `X-Forwarded-For` hop and drops any client-supplied
  copy of that header. It assumes the hosting edge overwrites
  `X-Forwarded-For` (Vercel does; a self-hosted web process must stay on
  loopback or sit behind a trusted reverse proxy that rewrites it).
- A coarse fixed-window limit of **600 requests per 60 s per client IP**
  runs before auth and covers every path, including `/health` and rejected
  `401`s. After auth, a second fixed-window limit allows **60 requests per
  60 s per client IP** (`api/meridian/security.py` constants; both return
  `429` with `Retry-After` and `retryAfter` in the error envelope).
- Client address precedence: with the valid shared key, a validated
  `X-Meridian-Client-IP` header; otherwise a validated `CF-Connecting-IP`
  header only when `TRUST_CF_CONNECTING_IP` is truthy or the peer resolves
  to the Compose `cloudflared` service; otherwise the peer address.
  `CF-Connecting-IP` is not trusted by default. Set
  `TRUST_CF_CONNECTING_IP=true` only when the API is exclusively behind
  Cloudflare, such as the wiring B host connector below.
- Provider budgets are separate (Yahoo 350 ms spacing, Stooq 1 s, EDGAR
  200 ms across both SEC hosts, FRED 500 ms, ECB, Treasury and each RSS
  endpoint 1 s each;
  see `docs/data-sources.md` and
  `api/meridian/providers/limits.py`). The edge limits are there so abuse
  or a leaked key cannot drain those upstream budgets.
- The API is published on `127.0.0.1:8000` only. Cloudflare Tunnel is the
  public HTTPS path. The API image contains no `.env` (`.dockerignore` only
  copies code and lockfiles).
- SQLite cache: `market.sqlite` inside the `market-data` named volume at
  `/app/data`; it survives container recreation and `docker compose down`.

## Prerequisites

1. A private root `.env` (gitignored, mode `0600`). For a new installation,
   run `sh scripts/init-env.sh` once. Never commit it.
2. `API_SHARED_SECRET`: the setup script generates a random value using
   `openssl rand -hex 32`. Both `api` and `web` receive it from `.env`
   through Compose; it is never baked into an image.
3. `SEC_USER_AGENT`: `"meridian-terminal <your real contact email>"` for
   EDGAR filings. Optional; missing leaves fundamentals in their designed
   configuration state.
4. `FRED_API_KEY`: optional [free key](https://fred.stlouisfed.org/docs/api/api_key.html)
   for the macro dashboard. Set it in the API host's `.env` only and
   recreate the API container. Without it, `503 not_configured` on macro
   requests is expected. The shared secret is still required.
5. Headlines need no key. For local tone scoring, run the [one-time setup](../README.md#optional-data-sources)
   on the API host after building the image. Model files live in the
   `market-data` volume under `models/`; the SQLite backup below includes
   saved scores only. On small machines set `SENTIMENT_MODEL=off` before
   building to omit the CPU inference runtime.
6. Choose one Cloudflare Tunnel wiring below: a Compose-managed connector
   or an existing host connector.

### Tunnel wiring A — Compose-managed connector

Use this for a dedicated tunnel for Meridian, or when no host connector
already serves other host services on this tunnel.

1. In Cloudflare Zero Trust → Networks → Tunnels, create a tunnel (or reuse
   a dedicated one) and copy its connector token into `.env` as
   `CLOUDFLARE_TUNNEL_TOKEN=...`.
2. Add a Public Hostname for the API, e.g. `meridian-api.example.com`, with
   service `http://api:8000`. The hostname is a placeholder; use your own
   domain. `cloudflared` reaches `api` over the Compose network, so do not
   use `localhost`.
3. Start the API and tunnel (the `tunnel` profile also starts `api`
   through `depends_on`):

   ```sh
   docker compose --profile tunnel up -d --build api cloudflared
   docker compose --profile tunnel ps
   ```

   Add `web` to the command (or run `docker compose --profile tunnel up -d
   --build`) only if the web container is wanted on the same machine.

### Tunnel wiring B — reuse an existing host connector

If a Cloudflare Tunnel connector already runs on the host for other services,
point its ingress at this API and do **not** start the Compose `cloudflared`
profile (a second connector on the same tunnel would receive traffic for
hostnames it cannot reach from the Compose network).

Add a hostname route (dashboard Public Hostname or local `config.yml`
ingress) whose service is `http://127.0.0.1:8000`, then start only the API:

```sh
docker compose up -d --build api
```

For a local `config.yml`, the entry is:

```yaml
ingress:
  - hostname: meridian-api.example.com
    service: http://127.0.0.1:8000
  # existing host routes stay above or below
  - service: http_status:404
```

The compose-side wiring for this path is the existing
`127.0.0.1:8000:8000` API port binding; no public interface is exposed.
Cloudflare handles HTTPS; never bind the API to `0.0.0.0` directly. Because
this connector runs on the host rather than in the Compose network, also set
`TRUST_CF_CONNECTING_IP=true` in `.env` so direct API clients are bucketed by
their `CF-Connecting-IP` address instead of the host peer address.

## Start, stop, update

All commands run from the repository root. Use the `tunnel` profile
consistently if the Compose connector is enabled.

```sh
# Start API + tunnel (plus web if using the full stack)
docker compose --profile tunnel up -d --build api cloudflared
docker compose --profile tunnel ps

# Web on this machine only, API from the Compose stack
pnpm --dir web dev
# or: docker compose --profile tunnel up -d --build

# Stop containers, keep the SQLite volume
docker compose --profile tunnel stop
# Remove containers and network, still keep the volume
docker compose --profile tunnel down
# Never add -v unless you intend to delete the SQLite cache.

# Update code, rebuild, keep the volume
git pull --ff-only
docker compose --profile tunnel up -d --build api cloudflared
docker compose --profile tunnel ps
```

`docker compose ps` must show `api` as `healthy` and `cloudflared` as
running. The API healthcheck calls `/health`, which stays unauthenticated by
design.

For a local web process talking to the homelab API through the tunnel, set
in the web process environment:

```text
API_URL=https://meridian-api.example.com
API_SHARED_SECRET=<same value as the homelab .env>
```

The browser still only calls the local Next.js `/api/*` proxy. The later
Vercel frontend uses the same two server-side environment variables.

For the [optional portfolio](../README.md#private-portfolio), the API
reads `config/portfolio.json` from a separate read-only mount. It sits
outside the SQLite volume. Leave `PORTFOLIO_WEB` unset on any frontend
that other people can access. The API key grants JSON access to the
positions even when the web view is disabled. CSV requires the explicit
private setting on both the web and API processes. Compose supplies it
to both from the same variable.

## Backup the SQLite volume

`market.sqlite` is a cache, not user data, but back it up before updates if
you want the warm cache back immediately. Use SQLite's online backup API in
the running container; it produces a consistent copy without stopping the
service:

```sh
docker compose exec api .venv/bin/python -c \
  "import sqlite3; s=sqlite3.connect('/app/data/market.sqlite'); d=sqlite3.connect('/app/data/backup.sqlite'); s.backup(d); d.close(); s.close()"
docker compose cp api:/app/data/backup.sqlite "./market-backup-$(date +%F).sqlite"
docker compose exec api rm /app/data/backup.sqlite
```

Backups are local cache snapshots (gitignored `*.sqlite`); keep them off
the public internet. To restore while the API is stopped, mount the backup
file read-only into a one-off container that shares the `market-data`
volume and copy it back with SQLite's backup API:

```sh
docker compose stop api
docker compose run --rm --no-deps \
  -v "$PWD/market-backup-YYYY-MM-DD.sqlite:/restore.sqlite:ro" \
  api .venv/bin/python -c \
  "import sqlite3; s=sqlite3.connect('/restore.sqlite'); d=sqlite3.connect('/app/data/market.sqlite'); s.backup(d); d.close(); s.close()"
docker compose start api
```

The named volume `market-data` is what persists; deleting containers does
not delete it.

## Rotate the shared secret

```sh
openssl rand -hex 32
# Edit .env and replace API_SHARED_SECRET with the new value (chmod 600 .env)
docker compose --profile tunnel up -d --force-recreate api
# If web runs in this Compose stack, also recreate it:
docker compose --profile tunnel up -d --force-recreate web
```

Restart or recreate any local web process (and update the Vercel env later)
with the same new value. The tunnel token is a separate credential and does
not change. Verify from the host without putting the secret in a URL:

```sh
set -a; . ./.env; set +a
curl -sS -o /dev/null -w 'health %{http_code}\n' http://127.0.0.1:8000/health
curl -sS -o /dev/null -w 'missing key %{http_code}\n' http://127.0.0.1:8000/openapi.json
curl -sS -o /dev/null -w 'new key %{http_code}\n' -H "X-Meridian-Key: $API_SHARED_SECRET" http://127.0.0.1:8000/openapi.json
```

Expected: `health 200`, `missing key 401`, `new key 200`. Do not run these
with `set -x`; shell tracing would log the header.

## When the frontend says unavailable

Work from the inside out and check the failure envelope/source in the
browser network tab or logs:

1. **Container state:** `docker compose --profile tunnel ps` and `docker
   compose --profile tunnel logs --tail=100 api web cloudflared`.
   `api` must be `healthy` and `cloudflared` running; a restart loop is
   usually a missing/empty `API_SHARED_SECRET` or an unwritable data volume.
2. **API locally:** `curl -sS http://127.0.0.1:8000/health` must return
   `{"data":{"status":"ok"},"source":"Meridian API","stale":false,...}`.
   A `503` with `API_SHARED_SECRET is not configured.` means `.env` was not
   loaded or the value is empty; fix `.env` and recreate `api`.
3. **Web proxy:** the Next server must have `API_URL` reachable from its
   container (`http://api:8000` in Compose) and the same
   `API_SHARED_SECRET` as the API. The proxy returns `503` with source
   `Meridian web` and `"Cannot reach the data service."` when it cannot
   reach the API, and `"The data service is not configured."` when its
   secret is missing. `401` from the API means the two secrets differ; fix
   `.env` and recreate both `api` and `web`. If a browser directly calls
   the API URL, it must send the key header; the normal browser path only
   calls the Next proxy, which adds the header server-side.
4. **Tunnel:** `docker compose --profile tunnel logs cloudflared` should show
   a registered connection; Cloudflare dashboard tunnel status should be
   Healthy and the Public Hostname service must be `http://api:8000` for
   wiring A or `http://127.0.0.1:8000` for wiring B. Test `curl -sS
   https://meridian-api.example.com/health` (200, no key) and expect `401`
   from `https://meridian-api.example.com/quote/AAPL` without the key. A
   Cloudflare `502`/`530` points at the connector/ingress, not the API.
5. **Rate limit or upstream state:** `429` with `Retry-After` is the
   per-IP edge limit (600 requests/60 s coarse pre-auth or 60 authenticated
   requests/60 s); wait the indicated seconds. `429`/`503` with source
   `Yahoo Finance`/`SEC EDGAR`/`Stooq` is the upstream provider budget or
   outage, not the edge limit. Browser `/api/openapi.json` is always `404`
   by allowlist design; request `/openapi.json` directly with the header if
   you need the schema.
