"""Pydantic-схемы (валидация ввода / сериализация вывода)."""
from __future__ import annotations

import re
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models import UserRole, UserStatus

# Простая проверка email без внешней зависимости (email-validator не входит в стек).
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _validate_email(value: str) -> str:
    value = value.strip()
    if not _EMAIL_RE.match(value):
        raise ValueError("Некорректный email")
    return value


class UserRegister(BaseModel):
    """Тело запроса регистрации.

    role задаёт клиент, но status НЕ принимается — его назначает сервер
    по роли (photographer -> approved, specialist/venue -> pending).
    """

    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=8, max_length=128)
    role: UserRole

    @field_validator("email")
    @classmethod
    def _check_email(cls, value: str) -> str:
        return _validate_email(value)


class UserLogin(BaseModel):
    """Тело запроса логина."""

    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def _check_email(cls, value: str) -> str:
        return _validate_email(value)


class UserOut(BaseModel):
    """Публичное представление пользователя (без password_hash)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    role: UserRole
    status: UserStatus
    created_at: datetime


class TokenOut(BaseModel):
    """Ответ с JWT-токеном."""

    access_token: str
    token_type: str = "bearer"


# ---------------------------------------------------------------------------
# Модерация (только для admin)
# ---------------------------------------------------------------------------


class AdminUserOut(BaseModel):
    """Представление пользователя в админ-панели модерации."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    email: str
    role: UserRole
    status: UserStatus
    created_at: datetime
    rejection_reason: str | None = None
    moderated_at: datetime | None = None
    moderated_by_id: int | None = None


class RejectIn(BaseModel):
    """Тело запроса отклонения: причина обязательна (5..500 символов)."""

    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=5, max_length=500)

    @field_validator("reason")
    @classmethod
    def _strip_reason(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 5:
            raise ValueError("Причина отклонения должна содержать минимум 5 символов")
        return value


class ModerationOut(BaseModel):
    """Результат approve / reject."""

    id: int
    status: UserStatus
    rejection_reason: str | None = None
    moderated_at: datetime | None = None
    moderated_by_id: int | None = None
    message: str
