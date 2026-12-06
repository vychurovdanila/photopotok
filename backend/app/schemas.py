"""Pydantic-схемы (валидация ввода / сериализация вывода)."""
from __future__ import annotations

import re
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models import AvailabilityStatus, BookingStatus, ContactType, UserRole, UserStatus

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


# ---------------------------------------------------------------------------
# Календарь занятости (слоты): владелец (venue/specialist) и публичный вид
# ---------------------------------------------------------------------------


class ProductCreate(BaseModel):
    """Тело POST /availability/products — создать услугу владельца.

    owner_id НЕ принимается: он берётся из токена (current_user.id).
    duration_hours — только целое число часов (1, 2, 3…), дробные отклоняются.
    """

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=200)
    duration_hours: float = Field(gt=0)

    @field_validator("duration_hours")
    @classmethod
    def _check_whole_hours(cls, value: float) -> float:
        if value != int(value):
            raise ValueError("Длительность должна быть целым числом часов")
        return value


class ProductOut(BaseModel):
    """Представление услуги владельца."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    duration_hours: float


class ScheduleCreate(BaseModel):
    """Тело POST /availability/schedule — окно рабочего расписания на день недели.

    day_of_week: 0=Пн .. 6=Вс. start_hour/end_hour — целые часы (0..24).
    """

    model_config = ConfigDict(extra="forbid")

    day_of_week: int = Field(ge=0, le=6)
    start_hour: int = Field(ge=0, le=24)
    end_hour: int = Field(ge=0, le=24)

    @model_validator(mode="after")
    def _check_hours(self) -> "ScheduleCreate":
        if self.start_hour >= self.end_hour:
            raise ValueError("start_hour должен быть меньше end_hour")
        return self


class ExceptionCreate(BaseModel):
    """Тело POST /availability/exceptions — исключение в расписании на дату.

    note — необязательное название выходных (например, «Экспедиция»).
    """

    model_config = ConfigDict(extra="forbid")

    date: date
    is_full_day: bool = False
    note: str | None = Field(default=None, max_length=500)


class ScheduleExceptionOut(BaseModel):
    """Представление исключения расписания (выходной/нерабочий день)."""

    model_config = ConfigDict(from_attributes=True)

    date: date
    is_full_day: bool
    note: str | None = None


class OffSlotItem(BaseModel):
    """Один закрываемый час внутри bulk-запроса: hour (0..23) + необязательная заметка."""

    model_config = ConfigDict(extra="forbid")

    hour: int = Field(ge=0, le=23)
    note: str | None = Field(default=None, max_length=500)


class OffSlotCreate(BaseModel):
    """Тело POST /availability/slots/off — закрыть конкретный час для брони.

    date — дата в формате YYYY-MM-DD, hour — целый час начала (0..23),
    note — необязательное название занятого часа (например, «Обед»).
    """

    model_config = ConfigDict(extra="forbid")

    date: date
    hour: int = Field(ge=0, le=23)
    note: str | None = Field(default=None, max_length=500)


class SlotsOffCreate(BaseModel):
    """Тело POST /availability/slots/off/bulk — закрыть несколько часов одной даты.

    hours — список часов (0..23) без повторов; note применяется ко всем часам.
    delete — если True, вместо закрытия (status="off") часы удаляются: слоты
    (кроме забронированных) убираются из БД (протяжка по уже занятым часам).
    """

    model_config = ConfigDict(extra="forbid")

    date: date
    hours: list[int] = Field(min_length=1, max_length=24)
    note: str | None = Field(default=None, max_length=500)
    delete: bool = False

    @field_validator("hours")
    @classmethod
    def _check_hours(cls, value: list[int]) -> list[int]:
        for hour in value:
            if hour < 0 or hour > 23:
                raise ValueError("hour должен быть в диапазоне 0..23")
        if len(set(value)) != len(value):
            raise ValueError("Часы не должны повторяться")
        return value


class SlotOut(BaseModel):
    """Представление часового слота: id + интервал времени + статус + заметка."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    start_time: datetime
    end_time: datetime
    status: AvailabilityStatus
    note: str | None = None


class SlotsRangeQuery(BaseModel):
    """Диапазон дат для выборки слотов.

    Валидация: from_date <= to_date и диапазон не больше 90 дней.
    """

    model_config = ConfigDict(extra="forbid")

    from_date: date
    to_date: date

    @model_validator(mode="after")
    def _check_range(self) -> "SlotsRangeQuery":
        if self.from_date > self.to_date:
            raise ValueError("from_date не может быть позже to_date")
        if (self.to_date - self.from_date).days > 90:
            raise ValueError("Диапазон не может превышать 90 дней")
        return self


# ---------------------------------------------------------------------------
# Поиск свободных окон и заявки (bookings)
# ---------------------------------------------------------------------------


class FreeSlotOut(BaseModel):
    """Свободная цель на дату: target_id + date + роль и имя владельца.

    role — "venue" или "specialist", name — отображаемое имя (часть email до @,
    т.к. отдельного поля name у User нет).
    """

    model_config = ConfigDict(extra="forbid")

    target_id: int
    date: date
    role: str
    name: str


class SearchRequest(BaseModel):
    """Параметры поиска непрерывного свободного интервала.

    duration_hours — необязательная ручная длительность (float).
    Если не задана, длительность берётся из Product.duration_hours.
    start_hour — целый час начала (0..23).
    """

    model_config = ConfigDict(extra="forbid")

    product_id: int = Field(gt=0)
    date: date
    start_hour: int = Field(ge=0, le=23)
    duration_hours: float | None = Field(default=None, gt=0)


class BookingCreate(BaseModel):
    """Тело POST /bookings — заявка фотографа на слот к площадке/специалисту.

    photographer_id НЕ принимается: он берётся из токена (current_user.id).
    """

    model_config = ConfigDict(extra="forbid")

    target_id: int
    product_id: int
    start_time: datetime
    duration_hours: int = Field(gt=0, le=24)


class BookingOut(BaseModel):
    """Представление заявки."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    photographer_id: int
    target_id: int
    product_id: int
    start_time: datetime
    duration_hours: int
    status: BookingStatus
    created_at: datetime
