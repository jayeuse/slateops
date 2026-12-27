"""Headers that whole routers share: a request header type and response headers."""

from typing import Annotated

from fastapi import Response
from pydantic import StringConstraints

# The value of an ``Idempotency-Key`` header that names one durable request.
IdempotencyKey = Annotated[
    str, StringConstraints(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:-]+$")
]


def private_no_store(response: Response) -> None:
    """The reply belongs to one person: no browser or proxy keeps a copy."""
    response.headers["Cache-Control"] = "private, no-store"


def no_store(response: Response) -> None:
    """No browser or proxy keeps a copy of the reply."""
    response.headers["Cache-Control"] = "no-store"
