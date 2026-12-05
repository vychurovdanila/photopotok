"""Модели SQLAlchemy 2.0."""
from __future__ import annotations

import enum
from datetime import date, datetime, timezone

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Enum as SAEnum,
    Float,
    ForeignKey,
    Integer,
    String,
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
    """Статус часового слота в календаре владельца (площадка/специалист).

    free  — слот свободен, можно бронировать;
    booked — слот зарезервирован под заявку (Booking);
    off   — владелец вручную закрыл окно (нерабочее время).
    """

    free = "free"
    booked = "booked"
    off = "off"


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


class Product(Base):
    """Услуга владельца календаря (площадка/специалист): название + длительность.

    duration_hours задаёт, сколько часов занимает слот под эту услугу
    (дробное значение допустимо, например 1.5 часа).
    """

    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    duration_hours: Mapped[float] = mapped_column(Float, nullable=False)

    owner: Mapped[User] = relationship("User", backref="products")

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return f"<Product id={self.id} owner_id={self.owner_id} name={self.name!r}>"


class WorkSchedule(Base):
    """Регулярное рабочее расписание владельца: окно в рамках дня недели.

    day_of_week: 0=Пн .. 6=Вс. start_hour/end_hour — целые часы (0..24).
    """

    __tablename__ = "work_schedules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    day_of_week: Mapped[int] = mapped_column(Integer, nullable=False)
    start_hour: Mapped[int] = mapped_column(Integer, nullable=False)
    end_hour: Mapped[int] = mapped_column(Integer, nullable=False)

    owner: Mapped[User] = relationship("User", backref="work_schedules")

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return (
            f"<WorkSchedule id={self.id} owner_id={self.owner_id} "
            f"dow={self.day_of_week} {self.start_hour}-{self.end_hour}>"
        )


class ScheduleException(Base):
    """Исключение в расписании владельца на конкретную дату.

    is_full_day=True — выходной на весь день; иначе — особый режим (уточняется
    на уровне эндпоинтов).
    """

    __tablename__ = "schedule_exceptions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    is_full_day: Mapped[bool] = mapped_column(nullable=False, default=False)
    # Название выходных (например, «Экспедиция»). Показывается в календаре.
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)

    owner: Mapped[User] = relationship("User", backref="schedule_exceptions")

    def __repr__(self) -> str:  # pragma: no cover - отладочное
        return (
            f"<ScheduleException id={self.id} owner_id={self.owner_id} "
            f"date={self.date} full_day={self.is_full_day}>"
        )


class AvailabilitySlot(Base):
    """Часовой слот занятости владельца календаря (площадка или специалист).

    Занятость хранится с точностью до времени: start_time + end_time (DateTime).
    status: free | booked | off (по умолчанию free).
    booking_id связывает слот с заявкой, под которую он зарезервирован (или None).

    Правило «владелец — только venue/specialist» проверяется на уровне эндпоинта,
    а не БД (сознательное упрощение MVP).
    """

    __tablename__ = "availability_slots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("users.id"),
        nullable=False,
        index=True,
    )
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    status: Mapped[AvailabilityStatus] = mapped_column(
        SAEnum(AvailabilityStatus, name="availability_status", native_enum=False, length=20),
        nullable=False,
        default=AvailabilityStatus.free,
    )
    # Заявка, под которую зарезервирован слот (None — слот не зарезервирован).
    booking_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("bookings.id", use_alter=True, name="fk_slot_booking"),
        nullable=True,
    )

    # --- Служебные поля календаря ---
    note: Mapped[str | None] = mapped_column(String(500), nullable=True)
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
            f"start={self.start_time} end={self.end_time} status={self.status}>"
        )


class Booking(Base):
    """Заявка фотографа на слот к площадке/специалисту (target).

    Резервирование слота:
    - при создании заявки AvailabilitySlot(target).booking_id = Booking.id;
    - при reject/cancel слот освобождается (booking_id = None).

    Хранит ссылку на услугу (product_id) и планируемое время начала (start_time)
    с длительностью (duration_hours). Правило «фотограф != target» и корректность
    ролей проверяются на уровне эндпоинта (сознательное упрощение MVP).
    """

    __tablename__ = "bookings"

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
    product_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("products.id"),
        nullable=False,
        index=True,
    )
    start_time: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, index=True
    )
    duration_hours: Mapped[int] = mapped_column(Integer, nullable=False)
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
            f"target_id={self.target_id} product_id={self.product_id} "
            f"start={self.start_time} status={self.status}>"
        )
