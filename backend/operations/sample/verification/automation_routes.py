"""Implemented module-automation routes exercised by the sample automation control."""

AUTOMATION_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/api/modules/{module_id}/automations"),
        ("POST", "/api/modules/{module_id}/automations"),
        ("GET", "/api/automations/{automation_id}"),
        ("PATCH", "/api/automations/{automation_id}"),
        ("DELETE", "/api/automations/{automation_id}"),
        ("GET", "/api/automations/{automation_id}/runs"),
        ("POST", "/api/modules/{module_id}/automation-trials"),
        ("GET", "/api/modules/{module_id}/automation-targets"),
        ("GET", "/api/departments/{department_id}/automations"),
        ("GET", "/api/departments/{department_id}/automation-approvals"),
        ("POST", "/api/departments/{department_id}/automation-approvals/{automation_id}/approve"),
        ("DELETE", "/api/departments/{department_id}/automation-approvals/{automation_id}"),
    }
)
