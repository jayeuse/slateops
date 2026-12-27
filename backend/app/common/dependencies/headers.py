"""Response headers that whole routers share, as dependencies or direct calls."""

from fastapi import Response


def private_no_store(response: Response) -> None:
    """The reply belongs to one person: no browser or proxy keeps a copy."""
    response.headers["Cache-Control"] = "private, no-store"


def no_store(response: Response) -> None:
    """No browser or proxy keeps a copy of the reply."""
    response.headers["Cache-Control"] = "no-store"
