import re
from typing import Any
from unicodedata import category, normalize
from uuid import UUID


def trim_text(value: Any) -> Any:
    """The text without the space around it; any other value goes to the check of its type."""

    return value.strip() if isinstance(value, str) else value


def normalize_email(value: Any) -> Any:
    if not isinstance(value, str):
        return value
    normalized = value.strip().lower()
    if (
        normalized.count("@") != 1
        or normalized.startswith("@")
        or normalized.endswith("@")
        or any(character.isspace() or category(character) == "Cc" for character in normalized)
    ):
        raise ValueError("Invalid email address")
    local, _, domain = normalized.rpartition("@")
    if not local or "." not in domain or domain.startswith(".") or domain.endswith("."):
        raise ValueError("Invalid email address")
    return normalized


def normalize_username(value: Any) -> Any:
    return value.strip().lower() if isinstance(value, str) else value


def parse_uuid(raw: Any) -> UUID | None:
    """The UUID of a stored value, or nothing for a value that is not one."""

    if isinstance(raw, UUID):
        return raw
    if not isinstance(raw, str):
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def slug_component(value: str, fallback: str) -> str:
    """One part of a file name: small letters, digits and dashes, 80 at most."""

    ascii_name = normalize("NFKD", value).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")[:80] or fallback
