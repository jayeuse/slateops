"""Implemented calculated-field routes exercised by the sample automation control."""

CALCULATED_FIELD_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/api/modules/{module_id}/calculated-field-checks"),
        ("POST", "/api/modules/{module_id}/calculated-fields"),
        ("PATCH", "/api/calculated-fields/{field_id}"),
        ("DELETE", "/api/calculated-fields/{field_id}"),
    }
)
