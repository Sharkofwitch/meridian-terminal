FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /usr/local/bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
ARG SENTIMENT_MODEL=ProsusAI/finbert
RUN if [ "$SENTIMENT_MODEL" = ProsusAI/finbert ]; then \
      uv sync --locked --no-dev --extra sentiment; \
    else \
      uv sync --locked --no-dev; \
    fi
COPY meridian ./meridian
RUN mkdir data && chown nobody data
ENV HF_HOME=/app/data/models/hub
USER nobody
CMD [".venv/bin/uvicorn", "meridian.main:app", "--host", "0.0.0.0"]
