"""Модели SQLAlchemy 2.0."""
from __future__ import annotations

import enum
from datetime import date, datetime, timezone

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    Enum as SAEnum,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


class UserRole(str, enum.Enum):
    """Роли пользователей.

    admin назначается только скриптом scripts/create_admin.py (self-elevation запрещён).
    """

    photographer = "photographer"
    specialist = "specialist"
    venue = "venue"
    admin = "admin"


class UserStatus(str, enum.Enum):
    """Статусы пользователя (модерация специалистов/площадок — routers/admin.py)."""

    pending = "pending"
    approved = "approved"
    rejected = "rejected"


class ContactType(str, enum.Enum):
    """Тип контакта в приватной базе фотографа."""

    specialist = "specialist"
    venue = "venue"


class BookingStatus(str, enum.Enum):
    """Жизненный цикл заявки фотографа на дату.

    pending -> confirmed (владелец слота);
    pending -> rejected (владелец слота);
    pending/confirmed -> cancelled (сам фотограф).
    """

    pending = "pending"
    confirmed = "confirmed"
    rejected = "rejected"
    cancelled = "cancelled"


class AvailabilityStatus(str, enum.Enum):
    """Статус занятости слота в календаре владельца (площадка/специалист).

    Для фотографа статус отдаётся как есть (только date + status),
    внутренняя заметка (note) наружу не уходит.
    """

    free = "free"
    busy = "busy"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    """Пользователь сервиса."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    role: Mapped[UserRole] = mapped_column(
        SAEnum(UserRole, name="user_role", native_enum=False, length=20),
        nullable=False,
    )
    status: Mapped[UserStatus] = mapped_column(
        SAEnum(UserStatus, name="user_status", native_enum=False, length=20),
        nullable=False,
        default=UserStatus.pending,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )

    # --- Модерация (аппрув / реджект) ---
    rejection_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    moderated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    moderated_by_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=True,
    )

    # --- Геолокация площадки (только для role=venue; используется виджетом погоды) ---
    city: Mapped[str | None] = mapped_column(String(120), nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return f"<User id={self.id} email={self.email!r} role={self.role} status={self.status}>"


class Contact(Base):
    """Приватный контакт в базе фотографа.

    Виден ТОЛЬКО владельцу (owner_id). Специалисты и площадки контакты не ведут.
    """

    __tablename__ = "contacts"
    __table_args__ = (
        CheckConstraint("rating IN (0, 1)", name="ck_contacts_rating"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    type: Mapped[ContactType] = mapped_column(
        SAEnum(ContactType, name="contact_type", native_enum=False, length=20),
        nullable=False,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    role: Mapped[str | None] = mapped_column(String(100), nullable=True)
    notes: Mapped[str | None] = mapped_column(String(2000), nullable=True)
    rating: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )

    owner: Mapped[User] = relationship("User", backref="contacts")

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return f"<Contact id={self.id} owner_id={self.owner_id} type={self.type} name={self.name!r}>"


class AvailabilitySlot(Base):
    """Слот занятости владельца календаря (площадка или специалист) на дату.

    MVP-упрощение: занятость хранится по календарным дням (date, без времени).
    На пару (owner_id, date) допускается ровно одна запись (UniqueConstraint),
    поэтому POST выполняет upsert (создание или обновление существующего слота).

    Правило «владелец — только venue/specialist» проверяется на уровне эндпоинта,
    а не БД (сознательное упрощение MVP).
    """

    __tablename__ = "availability_slots"
    __table_args__ = (
        UniqueConstraint("owner_id", "date", name="uq_owner_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    status: Mapped[AvailabilityStatus] = mapped_column(
        SAEnum(AvailabilityStatus, name="availability_status", native_enum=False, length=20),
        nullable=False,
        default=AvailabilityStatus.free,
    )
    # Внутренняя заметка владельца — фотографу НЕ отдаётся.
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
    # Заявка, под которую зарезервирован слот (None — слот не зарезервирован).
    booking_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("bookings.id", use_alter=True, name="fk_slot_booking"),
        nullable=True,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
        onupdate=_utcnow,
    )

    owner: Mapped[User] = relationship("User", backref="availability_slots")

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return (
            f"<AvailabilitySlot id={self.id} owner_id={self.owner_id} "
            f"date={self.date} status={self.status}>"
        )


class Booking(Base):
    """Заявка фотографа на дату к площадке/специалисту (target).

    Резервирование слота:
    - при создании заявки AvailabilitySlot(target_id, date).booking_id = Booking.id;
    - при reject/cancel слот освобождается (booking_id = None).

    Правило «фотограф != target» и корректность ролей проверяются на уровне
    эндпоинта (сознательное упрощение MVP, как и для AvailabilitySlot.owner_id).
    На пару (photographer_id, target_id, date) допускается одна запись
    (UniqueConstraint) — защита от дублей заявок на уровне БД.
    """

    __tablename__ = "bookings"
    __table_args__ = (
        UniqueConstraint(
            "photographer_id", "target_id", "date", name="uq_booking_photographer_target_date"
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    photographer_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    target_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    status: Mapped[BookingStatus] = mapped_column(
        SAEnum(BookingStatus, name="booking_status", native_enum=False, length=20),
        nullable=False,
        default=BookingStatus.pending,
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=_utcnow,
    )

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return (
            f"<Booking id={self.id} photographer_id={self.photographer_id} "
            f"target_id={self.target_id} date={self.date} status={self.status}>"
        )
