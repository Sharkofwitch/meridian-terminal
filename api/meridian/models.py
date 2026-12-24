from typing import Literal

from pydantic import AwareDatetime, BaseModel


class Envelope[T](BaseModel):
    data: T
    asOf: AwareDatetime
    source: str
    stale: bool


class Health(BaseModel):
    status: Literal["ok"]


class Problem(BaseModel):
    code: str
    message: str


class Failure(BaseModel):
    error: Problem
    asOf: AwareDatetime
    source: str
