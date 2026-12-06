"""Implemented module-guard routes exercised by the sample automation control."""

GUARD_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/api/modules/{module_id}/guards"),
        ("POST", "/api/modules/{module_id}/guards"),
        ("PATCH", "/api/guards/{guard_id}"),
        ("DELETE", "/api/guards/{guard_id}"),
    }
)
