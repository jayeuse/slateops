"""Small fakes of one event stream request."""

from types import SimpleNamespace

from app.systems.platform.events.hub import EventHub
from app.systems.platform.events.router import EventPrincipal


def request_with_hub(hub: EventHub) -> object:
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(events_hub=hub)))


async def never_disconnected() -> bool:
    return False


def sequence_authorizer(*users: object | None):
    """Answers each check of the session with the next of `users`."""
    results = iter(users)

    async def reauthorize(_principal: EventPrincipal) -> object | None:
        return next(results)

    return reauthorize
