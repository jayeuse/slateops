"""Shared synthetic identities for Comms sample executor tests."""

from operations.sample.controls.actions import plan_controls

ORIGIN = "http://localhost:3000"
PRIMARY = "0190a000-0000-7000-8000-000000000001"
PARTNER = "0190a000-0000-7000-8000-000000000002"
ADMIN = "0190a000-0000-7000-8000-000000000003"
# The installation operator administers the partner organization.
OPERATOR = "0190a000-0000-7000-8000-00000000000c"
CHANNEL = "0190a000-0000-7000-8000-000000000004"
MESSAGE = "0190a000-0000-7000-8000-000000000005"
CATEGORY = "0190a000-0000-7000-8000-000000000006"
DIRECT = "0190a000-0000-7000-8000-000000000007"
GROUP = "0190a000-0000-7000-8000-000000000008"
INVITATION = "0190a000-0000-7000-8000-000000000009"
PRIMARY_DEPARTMENT = "0190a000-0000-7000-8000-00000000000a"
PRIMARY_GROUP = "0190a000-0000-7000-8000-00000000000b"
AT = "2026-10-01T09:00:00+00:00"
EDITED_AT = "2026-10-01T10:00:00+00:00"

C = "/api/comms/conversations/{conversation_id}"
STRUCTURE_ROUTES = frozenset(
    {
        ("GET", "/api/comms/conversations"),
        ("POST", "/api/comms/conversations"),
        ("GET", C),
        ("PATCH", C),
        ("POST", C + "/archive"),
        ("POST", C + "/restore"),
        ("GET", "/api/comms/categories"),
        ("POST", "/api/comms/categories"),
        ("GET", "/api/comms/categories/{category_id}"),
        ("PUT", "/api/comms/categories/{category_id}"),
        ("POST", "/api/comms/directs"),
        ("POST", "/api/comms/groups"),
        ("GET", C + "/members"),
        ("PUT", C + "/members/{user_id}"),
        ("DELETE", C + "/members/{user_id}"),
        ("POST", C + "/duplicates"),
        ("GET", "/api/comms/direct-blocks"),
        ("POST", "/api/comms/direct-blocks"),
        ("DELETE", "/api/comms/direct-blocks/{user_id}"),
    }
)

T = C + "/threads/{root_message_id}"
M = C + "/messages/{message_id}"
CONTENT_ROUTES = frozenset(
    {
        ("GET", T),
        ("POST", T),
        ("GET", T + "/replies"),
        ("PATCH", T),
        ("POST", T + "/replies"),
        ("PUT", T + "/follow"),
        ("GET", "/api/comms/threads"),
        ("POST", M + "/reactions"),
        ("DELETE", M + "/reactions"),
        ("PUT", M + "/pin"),
        ("GET", C + "/pins"),
        ("POST", C + "/files"),
        ("PUT", C + "/files/{file_id}/content"),
        ("GET", C + "/files/{file_id}/content"),
        ("GET", C + "/record-references/{reference_id}"),
        ("GET", "/api/comms/record-references"),
    }
)

SETTINGS_ROUTES = frozenset(
    {
        ("GET", "/api/comms/preferences"),
        ("PUT", "/api/comms/preferences"),
        ("GET", C + "/preferences"),
        ("PATCH", C + "/preferences"),
        ("GET", "/api/comms/categories/{category_id}/preferences"),
        ("PUT", "/api/comms/categories/{category_id}/preferences"),
        ("PUT", "/api/comms/settings/workspace/locks"),
        ("GET", "/api/comms/settings/workspace/capability-locks"),
        ("PUT", "/api/comms/settings/workspace/capability-locks"),
        ("GET", C + "/capabilities"),
        ("GET", C + "/capabilities/{user_id}"),
        ("GET", "/api/comms/capabilities/channel-creation"),
        *(
            (method, "/api/comms/settings/" + scope + suffix)
            for scope in ("workspace", "category/{category_id}", "channel/{conversation_id}")
            for method, suffix in (
                ("GET", ""),
                ("PATCH", ""),
                ("POST", "/reset"),
                ("GET", "/capabilities"),
                ("PUT", "/capabilities"),
            )
        ),
    }
)

MESSAGE_ROUTES = frozenset(
    {
        ("GET", "/api/comms/bootstrap"),
        ("GET", f"{C}/messages"),
        ("POST", f"{C}/messages"),
        ("GET", f"{C}/messages/{{message_id}}"),
        ("GET", f"{C}/messages/by-sequence/{{seq}}"),
        ("PATCH", f"{C}/messages/{{message_id}}"),
        ("DELETE", f"{C}/messages/{{message_id}}"),
        ("PUT", f"{C}/read"),
    }
)


def _planned(dataset, operation):
    matches = [
        row
        for row in plan_controls(dataset)
        if row.kind == "comms_controls" and row.values.get("operation") == operation
    ]
    assert len(matches) == 1, "The actual run planner must reach this Comms journey"
    return matches[0]


def _resource(identifier, org):
    return {"id": identifier, "org_id": org, "created_at": AT, "updated_at": AT}
