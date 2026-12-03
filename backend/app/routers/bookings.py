"""Роутер заявок фотографа на дату и резервирования слота.

Жизненный цикл заявки:
- POST /bookings                 — фотограф создаёт заявку (status=pending);
                                   слот target'а на дату резервируется (booking_id).
- PATCH /bookings/{id}/confirm   — только target (владелец слота) -> confirmed.
- PATCH /bookings/{id}/reject    — только target -> rejected, слот освобождается.
- PATCH /bookings/{id}/cancel    — только photographer -> cancelled, слот освобождается.
- GET /bookings/my               — заявки фотографа (исходящие).
- GET /bookings/incoming         — заявки к target (входящие).

Правила MVP:
- Заявку создаёт только роль photographer.
- target должен существовать, иметь роль venue/specialist и статус approved.
- Занятая дата (busy) или уже существующая активная заявка -> 409.
- Резервирование атомарно в одной транзакции: заявка + booking_id на слоте.

ВНЕ этой задачи: email-уведомления (только статусы в БД), фронтенд.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    AvailabilitySlot,
    AvailabilityStatus,
    Booking,
    BookingStatus,
    User,
    UserRole,
    UserStatus,
)
from app.schemas import BookingCreate, BookingOut
from app.security import get_current_user
from app.services import email as email_service

router = APIRouter(prefix="/bookings", tags=["bookings"])

# Роли, к которым можно подать заявку (площадка/специалист).
_TARGET_ROLES = (UserRole.venue, UserRole.specialist)

# Активные статусы заявки (занимают слот и блокируют дубли).
_ACTIVE_STATUSES = (BookingStatus.pending, BookingStatus.confirmed)


def _load_booking(db: Session, booking_id: int) -> Booking:
    """Возвращает заявку или 404 (существование не раскрывается)."""
    booking = db.get(Booking, booking_id)
    if booking is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Заявка не найдена",
        )
    return booking


def _release_slot(db: Session, target_id: int, slot_date: date) -> None:
    """Снимает резервирование со слота target'а на дату (если слот есть)."""
    slot = db.scalar(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == target_id,
            AvailabilitySlot.date == slot_date,
        )
    )
    if slot is not None:
        slot.booking_id = None


@router.post("", response_model=BookingOut, status_code=status.HTTP_201_CREATED)
def create_booking(
    payload: BookingCreate,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Создаёт заявку фотографа на дату и резервирует слот target'а.

    Только роль photographer. target: venue/specialist + approved.
    Занятая дата (busy) -> 409; активная заявка на ту же пару -> 409.
    """
    if current_user.role != UserRole.photographer:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Заявки может создавать только фотограф",
        )

    target = db.get(User, payload.target_id)
    if (
        target is None
        or target.role not in _TARGET_ROLES
        or target.status != UserStatus.approved
    ):
        # Единый 404: не раскрываем существование/статус цели.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Площадка или специалист не найдены",
        )

    # Слот target'а на дату (может отсутствовать — тогда просто создаём заявку).
    slot = db.scalar(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == payload.target_id,
            AvailabilitySlot.date == payload.date,
        )
    )
    if slot is not None and (
        slot.status == AvailabilityStatus.busy or slot.booking_id is not None
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Дата недоступна: цель занята на этот день",
        )

    # Защита от дублей: активная заявка фотографа к этой же цели на эту дату.
    existing = db.scalar(
        select(Booking).where(
            Booking.photographer_id == current_user.id,
            Booking.target_id == payload.target_id,
            Booking.date == payload.date,
            Booking.status.in_(_ACTIVE_STATUSES),
        )
    )
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Активная заявка на эту дату уже существует",
        )

    booking = Booking(
        photographer_id=current_user.id,
        target_id=payload.target_id,
        date=payload.date,
        status=BookingStatus.pending,
    )
    db.add(booking)

    # Резервирование слота под новую заявку (атомарно в одной транзакции).
    if slot is None:
        slot = AvailabilitySlot(
            owner_id=payload.target_id,
            date=payload.date,
            status=AvailabilityStatus.free,
            booking_id=None,
        )
        db.add(slot)

    try:
        db.flush()  # присваиваем booking.id
        slot.booking_id = booking.id
        db.commit()
    except IntegrityError:
        # Гонка на уникальный ключ (booking) — трактуем как конфликт.
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Активная заявка на эту дату уже существует",
        )

    db.refresh(booking)

    # Уведомление target'у — в фоновой задаче, чтобы не блокировать ответ.
    background_tasks.add_task(
        email_service.booking_created, target.email, current_user.email, booking.date
    )
    return booking


@router.patch("/{booking_id}/confirm", response_model=BookingOut)
def confirm_booking(
    booking_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Подтверждает заявку. Только target (владелец слота).

    Фотограф не может подтвердить свою же заявку -> 403.
    """
    booking = _load_booking(db, booking_id)

    if booking.target_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Подтвердить заявку может только её адресат",
        )

    if booking.status not in _ACTIVE_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Заявка уже завершена",
        )

    booking.status = BookingStatus.confirmed
    db.commit()
    db.refresh(booking)

    # Уведомление фотографу о подтверждении (в фоне).
    photographer = db.get(User, booking.photographer_id)
    if photographer is not None:
        background_tasks.add_task(
            email_service.booking_confirmed,
            photographer.email,
            current_user.email,
            booking.date,
        )
    return booking


@router.patch("/{booking_id}/reject", response_model=BookingOut)
def reject_booking(
    booking_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Отклоняет заявку. Только target. Слот освобождается (booking_id=None)."""
    booking = _load_booking(db, booking_id)

    if booking.target_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Отклонить заявку может только её адресат",
        )

    if booking.status not in _ACTIVE_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Заявка уже завершена",
        )

    booking.status = BookingStatus.rejected
    _release_slot(db, booking.target_id, booking.date)
    db.commit()
    db.refresh(booking)

    # Уведомление фотографу об отклонении (в фоне).
    photographer = db.get(User, booking.photographer_id)
    if photographer is not None:
        background_tasks.add_task(
            email_service.booking_rejected,
            photographer.email,
            current_user.email,
            booking.date,
        )
    return booking


@router.patch("/{booking_id}/cancel", response_model=BookingOut)
def cancel_booking(
    booking_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Отменяет заявку. Только photographer. Слот освобождается (booking_id=None)."""
    booking = _load_booking(db, booking_id)

    if booking.photographer_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Отменить заявку может только её автор",
        )

    if booking.status not in _ACTIVE_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Заявка уже завершена",
        )

    booking.status = BookingStatus.cancelled
    _release_slot(db, booking.target_id, booking.date)
    db.commit()
    db.refresh(booking)

    # Уведомление target'у об отмене (в фоне).
    target = db.get(User, booking.target_id)
    if target is not None:
        background_tasks.add_task(
            email_service.booking_cancelled,
            target.email,
            current_user.email,
            booking.date,
        )
    return booking


@router.get("/my", response_model=list[BookingOut])
def list_my_bookings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[Booking]:
    """Исходящие заявки текущего фотографа."""
    stmt = (
        select(Booking)
        .where(Booking.photographer_id == current_user.id)
        .order_by(Booking.created_at.desc(), Booking.id.desc())
    )
    return list(db.scalars(stmt).all())


@router.get("/incoming", response_model=list[BookingOut])
def list_incoming_bookings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[Booking]:
    """Входящие заявки к текущему target (владельцу слота)."""
    stmt = (
        select(Booking)
        .where(Booking.target_id == current_user.id)
        .order_by(Booking.created_at.desc(), Booking.id.desc())
    )
    return list(db.scalars(stmt).all())
