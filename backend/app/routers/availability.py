"""Роутер календаря занятости (слоты).

Весь роутер закрыт зависимостью get_current_user: любой аутентифицированный
пользователь может читать занятость других (публичный вид), но вести календарь
(создавать/обновлять/удалять слоты) разрешено только ролям venue и specialist.

Правила MVP:
- Занятость хранится по календарным дням (date, без времени).
- Один слот на дату на владельца (UniqueConstraint uq_owner_date) -> POST upsert.
- owner_id всегда берётся из токена (current_user.id), НЕ из тела запроса.
- Чужой/несуществующий слот -> 404 (факт существования не раскрывается).
- Публичный вид занятости отдаёт только date + status (без note и служебных полей).
- pending/rejected пользователи невидимы для публичного просмотра -> 404.

ВНЕ этой задачи: поиск свободных окон, заявки, резервирование, погода, email.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AvailabilitySlot, AvailabilityStatus, User, UserRole, UserStatus
from app.services import weather as weather_service
from app.schemas import (
    FreeSlotOut,
    SlotOwnerOut,
    SlotPublicOut,
    SlotUpsert,
    SlotsRangeQuery,
)
from app.security import get_current_user

router = APIRouter(
    prefix="/availability",
    tags=["availability"],
    dependencies=[Depends(get_current_user)],
)

# Роли, которым разрешено вести календарь занятости.
_CALENDAR_ROLES = (UserRole.venue, UserRole.specialist)

# Роли, чью занятость можно смотреть публично (фотографу).
_PUBLIC_ROLES = (UserRole.venue, UserRole.specialist)


@router.get("/weather")
def get_venue_weather(
    target_id: int = Query(..., description="id площадки (role=venue)"),
    date_: date = Query(..., alias="date", description="Дата в формате YYYY-MM-DD"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Виджет погоды для площадки на дату.

    Доступ: любой авторизованный пользователь (роутер уже закрыт get_current_user).
    target_id должен быть venue со статусом approved, иначе 404 (не раскрываем факт).
    Без координат -> source="unavailable". Доступен кэш на 1 час; горизонт 10 дней.
    """
    target = db.get(User, target_id)
    if (
        target is None
        or target.role != UserRole.venue
        or target.status != UserStatus.approved
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Площадка не найдена",
        )

    if target.latitude is None or target.longitude is None:
        return {"source": "unavailable", "message": "Координаты не заданы"}

    result = weather_service.format_weather_for_date(
        target.latitude, target.longitude, date_.isoformat()
    )
    result["target_id"] = target.id
    if target.city:
        result["city"] = target.city
    return result


def _require_calendar_owner(current_user: User) -> None:
    """Пропускает только venue/specialist, иначе 403.

    Фотограф и админ календарь занятости не ведут.
    """
    if current_user.role not in _CALENDAR_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Календарь занятости доступен только площадкам и специалистам",
        )


def _validate_range(from_date: date, to_date: date) -> SlotsRangeQuery:
    """Проверяет диапазон дат через схему (иначе 422)."""
    try:
        return SlotsRangeQuery(from_date=from_date, to_date=to_date)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        )


@router.post("/slots", response_model=SlotOwnerOut)
def upsert_slot(
    payload: SlotUpsert,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> AvailabilitySlot:
    """UPSERT слота владельца на дату.

    Создаёт новый слот (201) или обновляет существующий на ту же дату (200).
    owner_id берётся из токена, не из тела запроса.
    """
    _require_calendar_owner(current_user)

    slot = db.scalar(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == current_user.id,
            AvailabilitySlot.date == payload.date,
        )
    )

    if slot is None:
        slot = AvailabilitySlot(
            owner_id=current_user.id,
            date=payload.date,
            status=AvailabilityStatus.free,
            note=payload.note,
        )
        db.add(slot)
        response.status_code = status.HTTP_201_CREATED
    else:
        # Слоты создаются и обновляются только как "free" (статус задаёт бэкенд).
        slot.status = AvailabilityStatus.free
        slot.note = payload.note
        response.status_code = status.HTTP_200_OK

    db.commit()
    db.refresh(slot)
    return slot


@router.get("/slots/me", response_model=list[SlotOwnerOut])
def list_my_slots(
    from_date: date = Query(..., description="Начало диапазона (включительно)."),
    to_date: date = Query(..., description="Конец диапазона (включительно)."),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[AvailabilitySlot]:
    """Список собственных слотов в диапазоне (только владелец).

    Диапазон: from_date <= to_date, не больше 90 дней, иначе 422.
    """
    _require_calendar_owner(current_user)
    rng = _validate_range(from_date, to_date)

    stmt = (
        select(AvailabilitySlot)
        .where(
            AvailabilitySlot.owner_id == current_user.id,
            AvailabilitySlot.date >= rng.from_date,
            AvailabilitySlot.date <= rng.to_date,
        )
        .order_by(AvailabilitySlot.date.asc())
    )
    return list(db.scalars(stmt).all())

@router.delete("/slots/{slot_date}", status_code=status.HTTP_204_NO_CONTENT)
def delete_slot(
    slot_date: date,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Response:
    """Удаляет собственный слот на дату (owner_id + date).

    Чужой/несуществующий слот -> 404 (существование не раскрывается).
    """
    _require_calendar_owner(current_user)

    slot = db.scalar(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == current_user.id,
            AvailabilitySlot.date == slot_date,
        )
    )
    if slot is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Слот не найден",
        )

    db.delete(slot)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/search", response_model=list[FreeSlotOut])
def search_free_slots(
    booking_date: date = Query(..., alias="date", description="Дата поиска (YYYY-MM-DD)."),
    db: Session = Depends(get_db),
) -> list[FreeSlotOut]:
    """Поиск свободных площадок/специалистов на дату.

    Свободным считается утверждённый (approved) пользователь роли venue/specialist,
    у которого на эту дату НЕТ слота вовсе ИЛИ есть слот со status="free" и без
    зарезервированной заявки (booking_id IS NULL). Занятые (status="busy") или уже
    зарезервированные (booking_id IS NOT NULL) цели исключаются.

    Для каждой цели отдаём role и name (name — часть email до @).
    """
    occupied_owner_ids = select(AvailabilitySlot.owner_id).where(
        AvailabilitySlot.date == booking_date,
        (AvailabilitySlot.status == AvailabilityStatus.busy)
        | (AvailabilitySlot.booking_id.is_not(None)),
    )

    stmt = (
        select(User)
        .where(
            User.role.in_(_PUBLIC_ROLES),
            User.status == UserStatus.approved,
            User.id.not_in(occupied_owner_ids),
        )
        .order_by(User.id.asc())
    )
    return [
        FreeSlotOut(
            target_id=user.id,
            date=booking_date,
            role=user.role.value,
            name=user.email.split("@", 1)[0],
        )
        for user in db.scalars(stmt).all()
    ]


@router.get("/users/{user_id}", response_model=list[SlotPublicOut])
def list_user_slots(
    user_id: int,
    from_date: date = Query(..., description="Начало диапазона (включительно)."),
    to_date: date = Query(..., description="Конец диапазона (включительно)."),
    db: Session = Depends(get_db),
) -> list[AvailabilitySlot]:
    """Публичный просмотр занятости пользователя (для фотографов).

    Отдаёт только date + status. Видны только пользователи роли venue/specialist
    со статусом approved; иначе 404 (в т.ч. pending/rejected невидимы).
    Диапазон: from_date <= to_date, не больше 90 дней, иначе 422.
    """
    rng = _validate_range(from_date, to_date)

    target = db.get(User, user_id)
    if (
        target is None
        or target.role not in _PUBLIC_ROLES
        or target.status != UserStatus.approved
    ):
        # Единый 404: не раскрываем ни существование, ни статус пользователя.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Пользователь не найден",
        )

    stmt = (
        select(AvailabilitySlot)
        .where(
            AvailabilitySlot.owner_id == user_id,
            AvailabilitySlot.date >= rng.from_date,
            AvailabilitySlot.date <= rng.to_date,
        )
        .order_by(AvailabilitySlot.date.asc())
    )
    return list(db.scalars(stmt).all())
