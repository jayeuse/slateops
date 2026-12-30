"""Request, response and safe validation models for server account and license routes."""

from collections.abc import Callable, Coroutine
from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from app.common.listing import StandardListRequest
from app.systems.access.users.models import UserStatus
from app.systems.manage.licensing.editions import HIGHEST_NUMBERS, Level, Limit, lowest_number
from app.systems.manage.licensing.state import Phase

MAX_LICENSE_YEARS = 5


def _strict_password(value: Any) -> Any:
    if type(value) is not str:
        raise ValueError("Password must be text")
    return value


def _strict_date(value: Any) -> Any:
    if isinstance(value, datetime):
        raise ValueError("Date must not include a time")
    return value


def _validate_limits(values: dict[Limit, int]) -> dict[Limit, int]:
    for limit, number in values.items():
        if type(number) is not int:
            raise ValueError(f"{limit.value} must be an integer")
        low = lowest_number(limit)
        high = HIGHEST_NUMBERS[limit]
        if number < low or number > high:
            raise ValueError(f"{limit.value} must be between {low} and {high}")
    return values


def _check_query_limit(limit: Limit, value: int | None) -> None:
    if value is None:
        return
    low = lowest_number(limit)
    high = HIGHEST_NUMBERS[limit]
    if value < low or value > high:
        raise ValueError(f"{limit.value} must be between {low} and {high}")


PasswordField = Annotated[SecretStr, Field(min_length=1, max_length=128)]
PaidLevel = Literal[Level.OFFICE, Level.HEADQUARTERS]


class SecretBodyRoute(APIRoute):
    """Strip echoed input values from validation errors on routes that accept passwords."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def sanitize_validation(request: Request) -> Response:
            try:
                return await original(request)
            except RequestValidationError as error:
                problems: list[dict[str, Any]] = []
                for problem in error.errors():
                    loc = list(problem.get("loc", ()))
                    if "password" in loc:
                        problems.append(
                            {
                                "loc": loc,
                                "type": "invalid_request",
                                "msg": "Invalid request value",
                            }
                        )
                    else:
                        problems.append(
                            {
                                "loc": loc,
                                "type": str(problem.get("type", "invalid_request")),
                                "msg": str(problem.get("msg", "Invalid request value")),
                            }
                        )
                raise HTTPException(
                    422,
                    detail=problems,
                    headers={"Cache-Control": "no-store"},
                ) from None

        return sanitize_validation


class ServerAccountSortField(StrEnum):
    EMAIL = "email"
    CREATED_AT = "created_at"
    LAST_SIGN_IN_AT = "last_sign_in_at"


class ServerAccountListRequest(StandardListRequest[ServerAccountSortField]):
    level: Level | None = None
    status: UserStatus | None = None


class ServerAccountLicenseResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: PaidLevel
    starts: date
    ends: date
    own_limits: dict[str, int]
    revision: int = Field(ge=1)
    phase: Phase


class ServerOwnOrganizationResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    name: str
    people: int = Field(ge=0)


class ServerAccountRow(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    email: str
    display_name: str | None
    status: UserStatus
    level: Level
    license: ServerAccountLicenseResponse | None
    own_organization: ServerOwnOrganizationResponse | None
    last_sign_in_at: datetime | None


class AccountLicenseUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: PaidLevel
    starts: date
    ends: date
    own_limits: dict[Limit, StrictInt] = Field(default_factory=dict)
    revision: StrictInt | None = Field(ge=1)
    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)

    @field_validator("starts", "ends", mode="before")
    @classmethod
    def check_date(cls, value: Any) -> Any:
        return _strict_date(value)

    @field_validator("own_limits")
    @classmethod
    def check_own_limits(cls, value: dict[Limit, int]) -> dict[Limit, int]:
        return _validate_limits(value)

    @model_validator(mode="after")
    def check_dates(self) -> "AccountLicenseUpdate":
        if self.ends < self.starts:
            raise ValueError("ends must be on or after starts")
        return self


class AccountLicenseDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: StrictInt = Field(ge=1)
    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)


class AccountDisableRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: PasswordField
    reason: StrictStr = Field(min_length=1, max_length=200)

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)

    @field_validator("reason", mode="before")
    @classmethod
    def clean_reason(cls, value: Any) -> Any:
        if type(value) is not str:
            raise ValueError("Reason must be text")
        cleaned = value.strip()
        if not cleaned or len(cleaned) > 200:
            raise ValueError("Reason must be between 1 and 200 characters")
        return cleaned


class AccountActionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)


class ServerAccountActionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    status: UserStatus
    revoked_sessions: int = Field(ge=0)


class ServerEndSessionsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    revoked_sessions: int = Field(ge=0)


class LicenseLevelLimitResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limit: Limit
    value: int | None
    default_value: int | None
    min_value: int = Field(ge=0)
    max_value: int = Field(ge=0)
    can_be_unlimited: bool


class LicenseLevelResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    level: Level
    name: str
    limits: list[LicenseLevelLimitResponse]
    revision: int = Field(ge=0)
    account_count: int = Field(ge=0)


class LicenseLevelsResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[LicenseLevelResponse]


class LicenseLevelUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    limits: dict[Limit, StrictInt]
    revision: StrictInt = Field(ge=0)
    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)

    @field_validator("limits")
    @classmethod
    def check_limits(cls, value: dict[Limit, int]) -> dict[Limit, int]:
        return _validate_limits(value)


class LicenseLevelPreviewQuery(BaseModel):
    model_config = ConfigDict(extra="forbid")

    seats: int | None = None
    guests: int | None = None
    departments: int | None = None
    modules: int | None = None
    records: int | None = None
    sheets: int | None = None
    sheet_rows: int | None = None
    invitation_emails: int | None = None

    @model_validator(mode="after")
    def check_bounds(self) -> "LicenseLevelPreviewQuery":
        for limit in Limit:
            _check_query_limit(limit, getattr(self, limit.value))
        return self

    def as_overrides(self) -> dict[str, int]:
        return {
            limit.value: value
            for limit in Limit
            if (value := getattr(self, limit.value)) is not None
        }


class LicenseLevelPreviewResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    organizations_above: int = Field(ge=0)
    checked: int = Field(ge=0)
    more: bool
