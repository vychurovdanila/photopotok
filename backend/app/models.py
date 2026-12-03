"""Модели SQLAlchemy 2.0."""
from __future__ import annotations

import enum
from datetime import datetime, timezone

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Enum as SAEnum,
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
