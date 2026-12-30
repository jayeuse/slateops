"""Generation, normalization, hashing and status rules for registration codes."""

import re
import secrets
from datetime import datetime
from hmac import digest as hmac_digest
from typing import Literal

from app.core.config import get_settings
from app.systems.access.registration.models import RegistrationCode

# 31 unambiguous characters (omits 0, O, 1, I, L).
CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"
CODE_LENGTH = 12
_SEPARATOR_PATTERN = re.compile(r"[\s-]+")

RegistrationCodeStatus = Literal["active", "ended", "expired", "used_up"]


def format_code(normalized: str) -> str:
    return f"{normalized[0:4]}-{normalized[4:8]}-{normalized[8:12]}"


def generate_code() -> str:
    raw = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
    return format_code(raw)


def normalize_code(raw: str) -> str:
    cleaned = _SEPARATOR_PATTERN.sub("", raw).upper()
    if len(cleaned) != CODE_LENGTH or any(char not in CODE_ALPHABET for char in cleaned):
        raise ValueError("Invalid registration code")
    return cleaned


def hash_code(raw: str) -> str:
    normalized = normalize_code(raw)
    secret = get_settings().security_event_server_key.get_secret_value().encode("utf-8")
    content = b"slateops:registration-code:v1:" + normalized.encode("ascii")
    return hmac_digest(secret, content, "sha256").hex()


def code_status(
    row: RegistrationCode, *, uses: int, now: datetime
) -> RegistrationCodeStatus:
    if row.ended_at is not None:
        return "ended"
    if row.ends_at <= now:
        return "expired"
    if uses >= row.max_uses:
        return "used_up"
    return "active"
