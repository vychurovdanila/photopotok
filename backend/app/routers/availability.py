"""Роутер календаря занятости владельца (площадка/специалист).

Модель занятости — часовые слоты (AvailabilitySlot: start_time/end_time).

Эндпоинты:
- GET  /availability/weather                  — виджет погоды для площадки;
- POST /availability/products                 — создать услугу владельца;
- GET  /availability/products/{user_id}       — список услуг пользователя (публично);
- POST /availability/schedule                 — задать рабочее расписание (дни недели);
- POST /availability/exceptions               — задать исключение на дату;
- GET  /availability/exceptions               — список выходных (исключений) владельца;
- GET  /availability/slots/me                 — слоты владельца на 30 дней вперёд;
- POST /availability/slots/off                — закрыть конкретный час для брони (status="off");
- POST /availability/slots/generate           — СЛУЖЕБНЫЙ (dev): сгенерировать слоты;
- GET  /availability/search                   — поиск свободных целей (упрощённо);
- GET  /availability/users/{user_id}          — публичный вид слотов пользователя.

Весь роутер закрыт get_current_user, КРОМЕ служебного /slots/generate (dev, без auth).
Правило «владелец календаря — только venue/specialist» проверяется на уровне эндпоинта.
"""
from __future__ import annotations

import math
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    AvailabilitySlot,
    AvailabilityStatus,
    Product,
    ScheduleException,
    User,
    UserRole,
    UserStatus,
    WorkSchedule,
)
from app.schemas import (
    ExceptionCreate,
    FreeSlotOut,
    OffSlotCreate,
    ProductCreate,
    ProductOut,
    ScheduleCreate,
    ScheduleExceptionOut,
    SlotOut,
    SlotsOffCreate,
    SlotsRangeQuery,
)
from app.security import get_current_user
from app.services import weather as weather_service

router = APIRouter(
    prefix="/availability",
    tags=["availability"],
    dependencies=[Depends(get_current_user)],
)

# Публичный роутер (без авторизации): каталог услуг и вид занятости владельца.
public_router = APIRouter(prefix="/availability", tags=["availability-public"])

# Роли, которым разрешено вести календарь занятости.
# Фотограф тоже ведёт свой календарь и может создавать продукты (услуги).
_CALENDAR_ROLES = (UserRole.venue, UserRole.specialist, UserRole.photographer)

# Роли, чью занятость можно смотреть публично (фотографу).
_PUBLIC_ROLES = (UserRole.venue, UserRole.specialist)

# Горизонт генерации слотов (дни вперёд).
_GENERATE_DAYS = 30


def _require_calendar_owner(current_user: User) -> None:
    """Пропускает venue/specialist/photographer, иначе 403.

    Админ календарь занятости не ведёт.
    """
    if current_user.role not in _CALENDAR_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Календарь занятости доступен только площадкам, специалистам и фотографам",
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


@router.get("/weather")
def get_venue_weather(
    target_id: int = Query(..., description="id площадки (role=venue)"),
    date_: date = Query(..., alias="date", description="Дата в формате YYYY-MM-DD"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Виджет погоды для площадки на дату.

    Доступ: любой авторизованный пользователь (роутер закрыт get_current_user).
    target_id должен быть venue со статусом approved, иначе 404 (не раскрываем факт).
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


# ---------------------------------------------------------------------------
# Продукты (услуги владельца)
# ---------------------------------------------------------------------------


@router.post("/products", response_model=ProductOut, status_code=status.HTTP_201_CREATED)
def create_product(
    payload: ProductCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Product:
    """Создаёт услугу владельца (venue/specialist/photographer). owner_id — из токена.

    После создания услуги слоты владельца пересобираются автоматически
    (чтобы изменения длительности/набора услуг сразу отражались в календаре).
    """
    _require_calendar_owner(current_user)

    product = Product(
        owner_id=current_user.id,
        name=payload.name,
        duration_hours=payload.duration_hours,
    )
    db.add(product)
    db.commit()
    db.refresh(product)
    # Автогенерация: создаём недостающие слоты по текущему расписанию владельца.
    _generate_slots_for_owner(db, current_user.id)
    db.commit()
    return product


@public_router.get("/products/{user_id}", response_model=list[ProductOut])
def list_products(
    user_id: int,
    db: Session = Depends(get_db),
) -> list[Product]:
    """Публичный список услуг пользователя (для выбора при бронировании)."""
    stmt = (
        select(Product)
        .where(Product.owner_id == user_id)
        .order_by(Product.id.asc())
    )
    return list(db.scalars(stmt).all())


# ---------------------------------------------------------------------------
# Рабочее расписание и исключения
# ---------------------------------------------------------------------------


@router.post("/schedule", status_code=status.HTTP_200_OK)
def set_schedule(
    payload: list[ScheduleCreate],
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Задаёт рабочее расписание владельца (дни недели + часы).

    Перезаписывает прежнее расписание: старые записи удаляются, новые создаются.
    owner_id берётся из токена. После сохранения слоты генерируются автоматически.
    """
    _require_calendar_owner(current_user)

    db.execute(delete(WorkSchedule).where(WorkSchedule.owner_id == current_user.id))
    for item in payload:
        db.add(
            WorkSchedule(
                owner_id=current_user.id,
                day_of_week=item.day_of_week,
                start_hour=item.start_hour,
                end_hour=item.end_hour,
            )
        )
    db.commit()
    # Автогенерация: собираем слоты по новому расписанию (дубликаты не создаются).
    created = _generate_slots_for_owner(db, current_user.id)
    db.commit()
    return {"owner_id": current_user.id, "saved": len(payload), "slots_created": created}


@router.post("/exceptions", status_code=status.HTTP_201_CREATED)
def create_exception(
    payload: ExceptionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Создаёт исключение в расписании владельца на дату (например, выходной).

    owner_id берётся из токена. На одну дату — одно исключение (перезапись).
    """
    _require_calendar_owner(current_user)

    existing = db.scalar(
        select(ScheduleException).where(
            ScheduleException.owner_id == current_user.id,
            ScheduleException.date == payload.date,
        )
    )
    if existing is None:
        db.add(
            ScheduleException(
                owner_id=current_user.id,
                date=payload.date,
                is_full_day=payload.is_full_day,
            )
        )
    else:
        existing.is_full_day = payload.is_full_day
    db.commit()
    return {"owner_id": current_user.id, "date": payload.date, "is_full_day": payload.is_full_day}


@router.get("/exceptions", response_model=list[ScheduleExceptionOut])
def list_exceptions(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[ScheduleException]:
    """Список исключений (выходных) владельца календаря.

    Используется фронтендом для отображения выходных в календаре.
    owner_id берётся из токена. Возвращаются только будущие и текущие даты,
    отсортированные по возрастанию.
    """
    _require_calendar_owner(current_user)

    today = datetime.now(timezone.utc).date()
    stmt = (
        select(ScheduleException)
        .where(
            ScheduleException.owner_id == current_user.id,
            ScheduleException.date >= today,
        )
        .order_by(ScheduleException.date.asc())
    )
    return list(db.scalars(stmt).all())


# ---------------------------------------------------------------------------
# Генерация и чтение часовых слотов
# ---------------------------------------------------------------------------


def _naive_utc(dt: datetime) -> datetime:
    """Приводит datetime к naive-UTC (SQLite хранит/отдаёт naive значения)."""
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


def _slot_status_for_day(db: Session, owner_id: int, day: date) -> AvailabilityStatus | None:
    """Определяет статус слотов на день с учётом исключений.

    Возвращает:
    - None, если день рабочий (генерируем часы по WorkSchedule);
    - AvailabilityStatus.off, если на день есть ScheduleException(is_full_day=True).
    """
    exception = db.scalar(
        select(ScheduleException).where(
            ScheduleException.owner_id == owner_id,
            ScheduleException.date == day,
        )
    )
    if exception is not None and exception.is_full_day:
        return AvailabilityStatus.off
    return None


def _generate_slots_for_owner(db: Session, owner_id: int) -> int:
    """Генерирует часовые слоты одного владельца на 30 дней вперёд.

    Логика:
    - берём WorkSchedule владельца (дни недели + часы);
    - цикл по дням от сегодня до +30 дней;
    - если на день есть ScheduleException(is_full_day=True) — один слот
      00:00..23:59 со статусом "off";
    - если день рабочий (совпал day_of_week) — слоты по 1 часу (start_hour..end_hour);
    - уже существующие слоты (по start_time) пропускаются.

    Возвращает число созданных слотов.
    """
    today = datetime.now(timezone.utc).date()
    last_day = today + timedelta(days=_GENERATE_DAYS)

    schedules = list(
        db.scalars(select(WorkSchedule).where(WorkSchedule.owner_id == owner_id)).all()
    )
    # day_of_week -> список окон расписания.
    by_weekday: dict[int, list[WorkSchedule]] = {}
    for sched in schedules:
        by_weekday.setdefault(sched.day_of_week, []).append(sched)

    # Уже существующие слоты владельца (по start_time), чтобы не дублировать.
    # SQLite отдаёт naive datetime, поэтому нормализуем ключ к naive-UTC.
    existing_starts = {
        _naive_utc(stored)
        for stored in db.scalars(
            select(AvailabilitySlot.start_time).where(
                AvailabilitySlot.owner_id == owner_id,
            )
        ).all()
    }

    created = 0
    day = today
    while day <= last_day:
        status_override = _slot_status_for_day(db, owner_id, day)
        if status_override is AvailabilityStatus.off:
            # Нерабочий день: один слот на весь день.
            start_dt = datetime.combine(day, time(0, 0), tzinfo=timezone.utc)
            end_dt = datetime.combine(day, time(23, 59), tzinfo=timezone.utc)
            start_key = _naive_utc(start_dt)
            if start_key not in existing_starts:
                db.add(
                    AvailabilitySlot(
                        owner_id=owner_id,
                        start_time=start_dt,
                        end_time=end_dt,
                        status=AvailabilityStatus.off,
                    )
                )
                existing_starts.add(start_key)
                created += 1
        else:
            for sched in by_weekday.get(day.weekday(), []):
                hour = sched.start_hour
                while hour < sched.end_hour:
                    start_dt = datetime.combine(day, time(hour, 0), tzinfo=timezone.utc)
                    end_dt = datetime.combine(day, time(hour + 1, 0), tzinfo=timezone.utc)
                    start_key = _naive_utc(start_dt)
                    if start_key not in existing_starts:
                        db.add(
                            AvailabilitySlot(
                                owner_id=owner_id,
                                start_time=start_dt,
                                end_time=end_dt,
                                status=AvailabilityStatus.free,
                            )
                        )
                        existing_starts.add(start_key)
                        created += 1
                    hour += 1
        day += timedelta(days=1)
    return created


# Служебный роутер БЕЗ авторизации (dev-удобство: прогреть слоты всех владельцев).
service_router = APIRouter(prefix="/availability", tags=["availability-dev"])


@service_router.post("/slots/generate", status_code=status.HTTP_200_OK)
def generate_slots(db: Session = Depends(get_db)) -> dict:
    """СЛУЖЕБНЫЙ (dev, без авторизации): генерирует слоты для всех venue/specialist.

    Проходит по всем пользователям ролей venue/specialist и создаёт их часовые
    слоты на 30 дней вперёд по их WorkSchedule/ScheduleException.
    """
    owners = db.scalars(select(User).where(User.role.in_(_CALENDAR_ROLES))).all()
    total_created = 0
    processed = 0
    for owner in owners:
        total_created += _generate_slots_for_owner(db, owner.id)
        processed += 1
    db.commit()
    return {"owners": processed, "created": total_created}


@router.get("/slots/me", response_model=list[SlotOut])
def list_my_slots(
    from_date: date | None = Query(
        default=None, description="Начало диапазона (YYYY-MM-DD); по умолчанию — сегодня"
    ),
    to_date: date | None = Query(
        default=None, description="Конец диапазона (YYYY-MM-DD); по умолчанию — +30 дней"
    ),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[AvailabilitySlot]:
    """Список собственных слотов владельца на диапазон дат (из БД).

    Диапазон опционален: без параметров — от сегодня на 30 дней вперёд.
    Валидация (from <= to, не больше 90 дней) — через _validate_range.
    """
    _require_calendar_owner(current_user)

    today = datetime.now(timezone.utc).date()
    range_ = _validate_range(
        from_date or today,
        to_date or (today + timedelta(days=_GENERATE_DAYS)),
    )

    horizon_start = datetime.combine(range_.from_date, time(0, 0), tzinfo=timezone.utc)
    horizon_end = datetime.combine(
        range_.to_date + timedelta(days=1), time(0, 0), tzinfo=timezone.utc
    )

    stmt = (
        select(AvailabilitySlot)
        .where(
            AvailabilitySlot.owner_id == current_user.id,
            AvailabilitySlot.start_time >= horizon_start,
            AvailabilitySlot.start_time < horizon_end,
        )
        .order_by(AvailabilitySlot.start_time.asc())
    )
    return list(db.scalars(stmt).all())


def _close_hour(
    db: Session,
    owner: User,
    day: date,
    hour: int,
    note: str | None = None,
) -> AvailabilitySlot:
    """Закрывает один час владельца (status="off") и сохраняет note.

    Если слот на этот час уже есть — переводится в "off" и получает note;
    пустой (None) note не затирает ранее сохранённое название.
    Забронированный слот закрывать нельзя (409). Commit делает вызывающий.
    """
    start_dt = datetime.combine(day, time(hour, 0), tzinfo=timezone.utc)
    end_dt = start_dt + timedelta(hours=1)
    start_key = _naive_utc(start_dt)

    # Ищем существующий слот этого часа (по start_time).
    existing = None
    for slot in db.scalars(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == owner.id,
            AvailabilitySlot.start_time >= datetime.combine(day, time(0, 0), tzinfo=timezone.utc),
            AvailabilitySlot.start_time < end_dt,
        )
    ).all():
        if _naive_utc(slot.start_time) == start_key:
            existing = slot
            break

    if existing is None:
        slot = AvailabilitySlot(
            owner_id=owner.id,
            start_time=start_dt,
            end_time=end_dt,
            status=AvailabilityStatus.off,
            note=note,
        )
        db.add(slot)
        return slot

    # Забронированный слот закрывать нельзя.
    if existing.status == AvailabilityStatus.booked or existing.booking_id is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Слот уже забронирован и не может быть закрыт",
        )

    existing.status = AvailabilityStatus.off
    if note:
        existing.note = note
    return existing


@router.post("/slots/off", response_model=SlotOut, status_code=status.HTTP_201_CREATED)
def close_slot_for_booking(
    payload: OffSlotCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> AvailabilitySlot:
    """Закрывает конкретный час на дату для бронирования (status="off").

    Используется календарём (режим «Неделя»): клик/протяжка по часам создаёт или
    помечает слот как недоступный для заявок. Если слот на этот час уже существует,
    он переводится в статус "off" (кроме уже забронированных). note — название
    занятого часа (например, «Обед»), сохраняется в слоте. owner_id — из токена.
    """
    _require_calendar_owner(current_user)
    slot = _close_hour(db, current_user, payload.date, payload.hour, payload.note)
    db.commit()
    db.refresh(slot)
    return slot


@router.post("/slots/off/bulk", response_model=list[SlotOut], status_code=status.HTTP_201_CREATED)
def close_slots_bulk(
    payload: SlotsOffCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[AvailabilitySlot]:
    """Закрывает пачку часов одной даты (протяжка мышью по календарю).

    Все часы получают status="off" и одинаковый note. Забронированный час — 409,
    изменений в этом случае не сохраняем (commit только после успешной проверки).
    """
    _require_calendar_owner(current_user)

    slots: list[AvailabilitySlot] = []
    for hour in payload.hours:
        slots.append(_close_hour(db, current_user, payload.date, hour, payload.note))
    db.commit()
    for slot in slots:
        db.refresh(slot)
    return slots


@public_router.get("/search", response_model=list[FreeSlotOut])
def search_free_slots(
    date_: date = Query(..., alias="date", description="Дата поиска (YYYY-MM-DD)."),
    start_hour: int = Query(..., ge=0, le=23, description="Час начала (0..23)."),
    product_id: int | None = Query(
        None, gt=0, description="id услуги (Product). Необязателен, если задан duration_hours."
    ),
    duration_hours: float | None = Query(
        None, gt=0, le=24, description="Ручная длительность в часах (иначе из продукта)."
    ),
    db: Session = Depends(get_db),
) -> list[FreeSlotOut]:
    """Публичный поиск непрерывного свободного интервала.

    Два режима:
    - product_id задан: ищем среди владельцев этого продукта. Длительность —
      duration_hours (если передан) либо Product.duration_hours;
    - product_id не задан: длительность обязательна (duration_hours), ищем среди
      ВСЕХ approved пользователей с подходящей ролью (venue/specialist/photographer).

    Интервал — [start_time, end_time), где start_time = date + start_hour,
    end_time = start_time + effective_hours.

    Цель подходит, если:
    - в интервале ровно required_slots слотов (без «дыр») и все они free
      с booking_id IS NULL.
    Возвращает target_id + role + name (часть email до @).
    """
    requested_product: Product | None = None
    if product_id is not None:
        requested_product = db.get(Product, product_id)
        if requested_product is None:
            return []

    # Длительность: ручная имеет приоритет, иначе — из продукта.
    if duration_hours is not None:
        effective_hours: float = duration_hours
    elif requested_product is not None:
        effective_hours = requested_product.duration_hours
    else:
        # Без продукта и без ручной длительности искать нечего.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Укажите product_id или duration_hours",
        )

    # Число часовых слотов, которое должен покрыть непрерывный интервал.
    required_slots = max(1, math.ceil(effective_hours))

    start_time = datetime.combine(date_, time(hour=start_hour), tzinfo=timezone.utc)
    end_time = start_time + timedelta(hours=effective_hours)

    # Набор целевых владельцев: только те, у кого есть продукт (если он задан),
    # иначе — все подходящие по роли/статусу пользователи.
    if requested_product is not None:
        owner_ids = list(
            db.scalars(
                select(Product.owner_id)
                .where(Product.id == product_id)
                .distinct()
            ).all()
        )
    else:
        owner_ids = list(
            db.scalars(
                select(User.id).where(
                    User.role.in_(_CALENDAR_ROLES),
                    User.status == UserStatus.approved,
                )
            ).all()
        )

    result: list[FreeSlotOut] = []
    for owner_id in owner_ids:
        target = db.get(User, owner_id)
        if (
            target is None
            or target.role not in _CALENDAR_ROLES
            or target.status != UserStatus.approved
        ):
            continue

        free_slots = db.scalars(
            select(AvailabilitySlot).where(
                AvailabilitySlot.owner_id == owner_id,
                AvailabilitySlot.start_time >= start_time,
                AvailabilitySlot.start_time < end_time,
                AvailabilitySlot.status == AvailabilityStatus.free,
                AvailabilitySlot.booking_id.is_(None),
            )
        ).all()

        # Непрерывность: покрыто ровно требуемое число часовых слотов без пропусков.
        if len(free_slots) != required_slots:
            continue

        result.append(
            FreeSlotOut(
                target_id=target.id,
                date=date_,
                role=target.role.value,
                name=target.email.split("@", 1)[0],
            )
        )

    return result


@public_router.get("/users/{user_id}", response_model=list[SlotOut])
def list_user_slots(
    user_id: int,
    db: Session = Depends(get_db),
) -> list[AvailabilitySlot]:
    """Публичный просмотр слотов пользователя на 30 дней вперёд (для фотографов).

    Видны только venue/specialist со статусом approved; иначе 404.
    """
    target = db.get(User, user_id)
    if (
        target is None
        or target.role not in _PUBLIC_ROLES
        or target.status != UserStatus.approved
    ):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Пользователь не найден",
        )

    today = datetime.now(timezone.utc).date()
    horizon_start = datetime.combine(today, time(0, 0), tzinfo=timezone.utc)
    horizon_end = datetime.combine(
        today + timedelta(days=_GENERATE_DAYS + 1), time(0, 0), tzinfo=timezone.utc
    )

    stmt = (
        select(AvailabilitySlot)
        .where(
            AvailabilitySlot.owner_id == user_id,
            AvailabilitySlot.start_time >= horizon_start,
            AvailabilitySlot.start_time < horizon_end,
        )
        .order_by(AvailabilitySlot.start_time.asc())
    )
    return list(db.scalars(stmt).all())


