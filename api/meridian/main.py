from datetime import UTC, datetime
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from .models import Envelope, Failure, Health, Problem

app = FastAPI(title="Meridian", version="1")


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException) -> JSONResponse:
    failure = Failure(
        error=Problem(
            code=HTTPStatus(exc.status_code).name.lower(), message=exc.detail
        ),
        source="Meridian API",
        asOf=datetime.now(UTC),
    )
    return JSONResponse(
        failure.model_dump(mode="json"),
        status_code=exc.status_code,
        headers=exc.headers,
    )


@app.get("/health")
def health() -> Envelope[Health]:
    return Envelope(
        data=Health(status="ok"),
        asOf=datetime.now(UTC),
        source="Meridian API",
        stale=False,
    )
