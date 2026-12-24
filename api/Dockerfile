FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev
COPY meridian ./meridian
RUN mkdir data && chown nobody data
USER nobody
CMD [".venv/bin/uvicorn", "meridian.main:app", "--host", "0.0.0.0"]
