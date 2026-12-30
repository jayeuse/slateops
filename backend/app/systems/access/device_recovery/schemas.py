"""Request, response and validation-redaction schemas for device recovery routes."""

from collections.abc import Callable, Coroutine
from datetime import datetime
from typing import Any, Literal

from fastapi import HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

from app.systems.server.license_schemas import PasswordField, _strict_password

_REDACTED_FIELDS = frozenset({"password", "code", "token_hash"})


def _strict_text(value: Any, label: str) -> Any:
    if type(value) is not str:
        raise ValueError(f"{label} must be text")
    return value


class RedactedBodyRoute(APIRoute):
    """Strip input values from validation errors on password, code and link routes."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        original = super().get_route_handler()

        async def sanitize_validation(request: Request) -> Response:
            try:
                return await original(request)
            except RequestValidationError as error:
                problems: list[dict[str, Any]] = []
                for problem in error.errors():
                    loc = list(problem.get("loc", ()))
                    if any(field in loc for field in _REDACTED_FIELDS):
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


class PasswordOnlyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: PasswordField

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)


class RecoveryCodesResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    recovery_codes: list[str] = Field(min_length=10, max_length=10)


class UseRecoveryCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: PasswordField
    code: SecretStr = Field(min_length=1, max_length=64)

    @field_validator("password", mode="before")
    @classmethod
    def check_password(cls, value: Any) -> Any:
        return _strict_password(value)

    @field_validator("code", mode="before")
    @classmethod
    def check_code(cls, value: Any) -> Any:
        return _strict_text(value, "Code")


class RecoveryCodeRemovedResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    removed: Literal[True] = True


class LostDeviceSentResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: Literal["sent"] = "sent"


class LostDeviceRunningResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    state: Literal["waiting", "ready"]
    ready_at: datetime


class LostDeviceConfirmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token_hash: SecretStr = Field(min_length=56, max_length=56)

    @field_validator("token_hash", mode="before")
    @classmethod
    def check_token_hash(cls, value: Any) -> Any:
        value = _strict_text(value, "Token")
        if not all(char in "0123456789abcdef" for char in value):
            raise ValueError("Invalid token")
        return value


class LostDeviceConfirmResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ready_at: datetime
