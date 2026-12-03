"""Pydantic-схемы (валидация ввода / сериализация вывода)."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models import ContactType, UserRole, UserStatus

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


# ---------------------------------------------------------------------------
# Приватная база контактов фотографа
# ---------------------------------------------------------------------------


class ContactCreate(BaseModel):
    """Тело запроса создания контакта.

    owner_id НЕ принимается — он берётся из токена (current_user.id).
    """

    model_config = ConfigDict(extra="forbid")

    type: Literal["specialist", "venue"]
    name: str = Field(min_length=1, max_length=200)
    role: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=2000)
    rating: Literal[0, 1]

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("name не может быть пустым")
        return value


class ContactUpdate(BaseModel):
    """Тело запроса обновления контакта.

    Обновляются только notes и rating. Должно быть передано хотя бы одно поле.
    """

    model_config = ConfigDict(extra="forbid")

    notes: str | None = Field(default=None, max_length=2000)
    rating: Literal[0, 1] | None = None

    @model_validator(mode="after")
    def _at_least_one_field(self) -> "ContactUpdate":
        if self.notes is None and self.rating is None:
            raise ValueError("Нужно передать хотя бы одно поле: notes или rating")
        return self


class ContactOut(BaseModel):
    """Представление контакта для владельца."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    owner_id: int
    type: ContactType
    name: str
    role: str | None = None
    notes: str | None = None
    rating: int
    created_at: datetime
