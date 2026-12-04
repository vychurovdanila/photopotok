"""Роутер заявок (bookings) на многочасовые интервалы.

Жизненный цикл заявки:
- POST /bookings                 — фотограф создаёт заявку (status=pending);
                                   слоты target'а в интервале резервируются
                                   (status="booked", booking_id).
- PATCH /bookings/{id}/confirm   — только target (владелец слотов) -> confirmed.
- PATCH /bookings/{id}/reject    — только target -> rejected, слоты освобождаются.
- PATCH /bookings/{id}/cancel    — только photographer -> cancelled, слоты освобождаются.
- GET /bookings/my               — заявки фотографа (все).
- GET /bookings/incoming         — заявки к target (только pending).

Правила MVP:
- Заявку создаёт только роль photographer.
- target должен существовать, иметь роль venue/specialist и статус approved.
- У target должен быть указанный product.
- В интервале [start_time, start_time + duration_hours) должно быть ровно
  duration_hours слотов и все "free" (иначе 409 Conflict).
- Резервирование слотов атомарно в одной транзакции.

ВНЕ этой задачи: email-уведомления, фронтенд.
"""
from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    AvailabilitySlot,
    AvailabilityStatus,
    Booking,
    BookingStatus,
    Product,
    User,
    UserRole,
    UserStatus,
)
from app.schemas import BookingCreate, BookingOut
from app.security import get_current_user

router = APIRouter(prefix="/bookings", tags=["bookings"])

# Роли, к которым можно подать заявку (площадка/специалист).
_TARGET_ROLES = (UserRole.venue, UserRole.specialist)


def _load_booking(db: Session, booking_id: int) -> Booking:
    """Возвращает заявку или 404."""
    booking = db.get(Booking, booking_id)
    if booking is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Заявка не найдена",
        )
    return booking


def _set_slots_status(
    db: Session,
    booking: Booking,
    slot_status: AvailabilityStatus,
    booking_id: int | None,
) -> None:
    """Переводит все слоты заявки (интервал target'а) в нужный статус."""
    end_time = booking.start_time + timedelta(hours=booking.duration_hours)
    slots = db.scalars(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == booking.target_id,
            AvailabilitySlot.start_time >= booking.start_time,
            AvailabilitySlot.start_time < end_time,
        )
    ).all()
    for slot in slots:
        slot.status = slot_status
        slot.booking_id = booking_id


@router.post("", response_model=BookingOut, status_code=status.HTTP_201_CREATED)
def create_booking(
    payload: BookingCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Создание заявки фотографа с резервированием непрерывного интервала."""
    if current_user.role != UserRole.photographer:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Создавать заявки может только фотограф",
        )

    if payload.target_id == current_user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Нельзя создать заявку на самого себя",
        )

    target = db.get(User, payload.target_id)
    if (
        target is None
        or target.role not in _TARGET_ROLES
        or target.status != UserStatus.approved
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Площадка или специалист не найдены",
        )

    product = db.get(Product, payload.product_id)
    if product is None or product.owner_id != target.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Услуга не найдена у этого пользователя",
        )

    start_time = payload.start_time
    end_time = start_time + timedelta(hours=payload.duration_hours)

    slots = db.scalars(
        select(AvailabilitySlot)
        .where(
            AvailabilitySlot.owner_id == target.id,
            AvailabilitySlot.start_time >= start_time,
            AvailabilitySlot.start_time < end_time,
        )
        .order_by(AvailabilitySlot.start_time.asc())
    ).all()

    # Непрерывность и доступность: ровно duration_hours слотов, все free.
    if len(slots) != payload.duration_hours or any(
        slot.status != AvailabilityStatus.free or slot.booking_id is not None
        for slot in slots
    ):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Запрошенное время недоступно",
        )

    booking = Booking(
        photographer_id=current_user.id,
        target_id=target.id,
        product_id=product.id,
        start_time=start_time,
        duration_hours=payload.duration_hours,
        status=BookingStatus.pending,
    )
    db.add(booking)
    db.flush()  # получаем booking.id для проставления в слоты

    for slot in slots:
        slot.status = AvailabilityStatus.booked
        slot.booking_id = booking.id

    db.commit()
    db.refresh(booking)
    return booking


@router.get("/my", response_model=list[BookingOut])
def list_my_bookings(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[Booking]:
    """Заявки, созданные текущим фотографом (все)."""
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
    """Входящие заявки к текущему target со статусом pending."""
    stmt = (
        select(Booking)
        .where(
            Booking.target_id == current_user.id,
            Booking.status == BookingStatus.pending,
        )
        .order_by(Booking.created_at.desc(), Booking.id.desc())
    )
    return list(db.scalars(stmt).all())


@router.patch("/{booking_id}/confirm", response_model=BookingOut)
def confirm_booking(
    booking_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Подтверждение заявки владельцем (только target), pending -> confirmed."""
    booking = _load_booking(db, booking_id)
    if booking.target_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Подтвердить заявку может только её получатель",
        )
    if booking.status != BookingStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Подтвердить можно только заявку в статусе pending",
        )

    booking.status = BookingStatus.confirmed
    db.commit()
    db.refresh(booking)
    return booking


@router.patch("/{booking_id}/reject", response_model=BookingOut)
def reject_booking(
    booking_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Отклонение заявки владельцем (только target), pending -> rejected.

    Все слоты заявки освобождаются.
    """
    booking = _load_booking(db, booking_id)
    if booking.target_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Отклонить заявку может только её получатель",
        )
    if booking.status != BookingStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Отклонить можно только заявку в статусе pending",
        )

    booking.status = BookingStatus.rejected
    _set_slots_status(db, booking, AvailabilityStatus.free, None)
    db.commit()
    db.refresh(booking)
    return booking


@router.patch("/{booking_id}/cancel", response_model=BookingOut)
def cancel_booking(
    booking_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Booking:
    """Отмена заявки фотографом (только автор), pending/confirmed -> cancelled.

    Все слоты заявки освобождаются.
    """
    booking = _load_booking(db, booking_id)
    if booking.photographer_id != current_user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Отменить заявку может только её автор",
        )
    if booking.status not in (BookingStatus.pending, BookingStatus.confirmed):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Отменить можно только активную заявку",
        )

    booking.status = BookingStatus.cancelled
    _set_slots_status(db, booking, AvailabilityStatus.free, None)
    db.commit()
    db.refresh(booking)
    return booking

