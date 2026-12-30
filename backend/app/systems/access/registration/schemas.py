"""Request and response schemas for public and server-admin registration routes."""

from datetime import date, datetime
from typing import Any, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    field_validator,
    model_validator,
)

from app.common.normalization import normalize_email
from app.systems.access.registration.codes import RegistrationCodeStatus
from app.systems.server.license_schemas import PasswordField, _strict_password

RegistrationMode = Literal["closed", "code", "open"]


def _optional_trimmed(value: Any, *, max_length: int, label: str) -> str | None:
    if value is None:
        return None
    if type(value) is not str:
        raise ValueError(f"{label} must be text")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > max_length:
        raise ValueError(f"{label} must be at most {max_length} characters")
    return cleaned


def _validate_terms_url(value: str | None) -> str | None:
    if value is None:
        return None
    if not value.startswith("https://") or any(char.isspace() for char in value):
        raise ValueError("Terms address must start with https://")
    parsed = urlsplit(value)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError("Terms address must start with https://")
    return value


def _validate_email_value(value: Any) -> str:
    if type(value) is not str:
        raise ValueError("Invalid email address")
    normalized = normalize_email(value)
    if (
        not isinstance(normalized, str)
        or len(normalized) > 320
        or len(normalized.encode("utf-8")) > 255
    ):
        raise ValueError("Invalid email address")
    return normalized


class RegistrationTerms(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str
    version: str


class PublicRegistrationSettingsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: RegistrationMode
    terms: RegistrationTerms | None
    support_email: str | None


class RegistrationCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=320)
    name: str = Field(min_length=1, max_length=200)
    code: str | None = Field(default=None, max_length=64)
    terms_version: str | None = Field(default=None, max_length=50)

    @field_validator("email", mode="before")
    @classmethod
    def check_email(cls, value: Any) -> str:
        return _validate_email_value(value)

    @field_validator("name", mode="before")
    @classmethod
    def check_name(cls, value: Any) -> str:
        if type(value) is not str:
            raise ValueError("Name must be text")
        cleaned = value.strip()
        if not cleaned or len(cleaned) > 200:
            raise ValueError("Name must be between 1 and 200 characters")
        return cleaned

    @field_validator("code", mode="before")
    @classmethod
    def check_code(cls, value: Any) -> str | None:
        return _optional_trimmed(value, max_length=64, label="Code")

    @field_validator("terms_version", mode="before")
    @classmethod
    def check_terms_version(cls, value: Any) -> str | None:
        return _optional_trimmed(value, max_length=50, label="Terms version")


class RegistrationAcceptedResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["accepted"] = "accepted"


class RegistrationCodeItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    note: str
    ends_at: datetime
    max_uses: int = Field(ge=1, le=1000)
    uses: int = Field(ge=0)
    status: RegistrationCodeStatus
    created_at: datetime


class RegistrationDayCount(BaseModel):
    model_config = ConfigDict(extra="forbid")

    day: date
    started: int = Field(ge=0)
    finished: int = Field(ge=0)
    refused: int = Field(ge=0)


class ServerRegistrationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: RegistrationMode
    support_email: str | None
    terms_url: str | None
    terms_version: str | None
    revision: int = Field(ge=1)
    email_ready: bool
    codes: list[RegistrationCodeItem]
    days: list[RegistrationDayCount]


class ServerRegistrationUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: RegistrationMode
    support_email: str | None = Field(default=None, max_length=320)
    terms_url: str | None = Field(default=None, max_length=500)
    terms_version: str | None = Field(default=None, max_length=50)
    revision: StrictInt = Field(ge=1)
    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)

    @field_validator("support_email", mode="before")
    @classmethod
    def check_support_email(cls, value: Any) -> str | None:
        cleaned = _optional_trimmed(value, max_length=320, label="Support email")
        return _validate_email_value(cleaned) if cleaned is not None else None

    @field_validator("terms_url", mode="before")
    @classmethod
    def check_terms_url(cls, value: Any) -> str | None:
        cleaned = _optional_trimmed(value, max_length=500, label="Terms address")
        return _validate_terms_url(cleaned)

    @field_validator("terms_version", mode="before")
    @classmethod
    def check_terms_version(cls, value: Any) -> str | None:
        return _optional_trimmed(value, max_length=50, label="Terms version")

    @model_validator(mode="after")
    def check_terms_pair(self) -> "ServerRegistrationUpdate":
        if (self.terms_url is None) != (self.terms_version is None):
            raise ValueError("Terms address and version must be set together")
        return self


class RegistrationCodeCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: str = Field(default="", max_length=100)
    ends_at: AwareDatetime
    max_uses: StrictInt = Field(ge=1, le=1000)

    @field_validator("note", mode="before")
    @classmethod
    def check_note(cls, value: Any) -> str:
        if type(value) is not str:
            raise ValueError("Note must be text")
        cleaned = value.strip()
        if len(cleaned) > 100:
            raise ValueError("Note must be at most 100 characters")
        return cleaned


class RegistrationCodeCreatedResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str
    item: RegistrationCodeItem
