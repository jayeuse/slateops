"""Implemented department-link and record-calculated routes exercised by the sample control."""

CALCULATED_LINK_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/api/modules/{module_id}/links"),
        ("GET", "/api/records/{record_id}/calculated"),
        ("DELETE", "/api/links/{field_id}"),
    }
)
