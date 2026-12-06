"""Роутер календаря занятости владельца (площадка/специалист).

Модель занятости — часовые слоты (AvailabilitySlot: start_time/end_time).

Эндпоинты:
- GET  /availability/weather                  — виджет погоды для площадки;
- POST /availability/products                 — создать услугу владельца;
- GET  /availability/products/{user_id}       — список услуг пользователя (публично);
- POST /availability/schedule                 — задать рабочее расписание (дни недели);
- POST /availability/exceptions               — задать исключение на дату;
- GET  /availability/exceptions               — список выходных (исключений) владельца;
- DELETE /availability/exceptions/{date}       — удалить выходной на дату (YYYY-MM-DD);
- GET  /availability/slots/me                 — слоты владельца на 30 дней вперёд;
- POST /availability/slots/off                — отметить час как занятый (status="off");
- GET  /availability/search                   — поиск свободных целей (слоты = занятость);
- GET  /availability/users/{user_id}          — публичный вид слотов пользователя.

Весь роутер закрыт get_current_user.
Правило «владелец календаря — только venue/specialist» проверяется на уровне эндпоинта.

Модель доступности: слоты означают ЗАНЯТОСТЬ. Если у пользователя нет слотов
на дату — он полностью свободен. Занятыми считаются слоты со статусом
booked/off; статус free занятостью не является (историческое заполнение).
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import delete, or_, select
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
from app.security import get_current_user, get_current_user_optional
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

    Слоты не генерируются: в новой модели доступности отсутствие слотов означает,
    что владелец полностью свободен. Занятость задаётся вручную.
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
    owner_id берётся из токена. Слоты НЕ генерируются: в новой модели
    доступности расписание носит информационный характер, а занятость задаётся
    вручную и отсутствие слотов означает полную свободу.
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
    return {"owner_id": current_user.id, "saved": len(payload)}


@router.post("/exceptions", status_code=status.HTTP_201_CREATED)
def create_exception(
    payload: ExceptionCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> dict:
    """Создаёт исключение в расписании владельца на дату (например, выходной).

    owner_id берётся из токена. На одну дату — одно исключение (перезапись).
    note — необязательное название выходных; пустая строка нормализуется в None,
    а при перезаписи пустой note не затирает ранее сохранённое название.
    """
    _require_calendar_owner(current_user)

    note = payload.note.strip() if payload.note else None
    note = note or None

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
                note=note,
            )
        )
    else:
        existing.is_full_day = payload.is_full_day
        if note:
            existing.note = note
    db.commit()
    return {
        "owner_id": current_user.id,
        "date": payload.date,
        "is_full_day": payload.is_full_day,
        "note": note,
    }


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


@router.delete("/exceptions/{date_}", status_code=status.HTTP_204_NO_CONTENT)
def delete_exception(
    date_: date,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Response:
    """Удаляет исключение (выходной) владельца на указанную дату.

    Дата передаётся в пути в формате YYYY-MM-DD (невалидная дата — 422).
    Удаляются все записи текущего owner_id на эту дату, поэтому повторный
    вызов идемпотентен (204 даже если записи не было).
    """
    _require_calendar_owner(current_user)

    db.execute(
        delete(ScheduleException).where(
            ScheduleException.owner_id == current_user.id,
            ScheduleException.date == date_,
        )
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Генерация и чтение часовых слотов
# ---------------------------------------------------------------------------


def _naive_utc(dt: datetime) -> datetime:
    """Приводит datetime к naive-UTC (SQLite хранит/отдаёт naive значения)."""
    if dt.tzinfo is not None:
        dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
    return dt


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


def _delete_hours(
    db: Session,
    owner: User,
    day: date,
    hours: list[int],
) -> None:
    """Удаляет занятость владельца на выделенные часы (status="off").

    Протяжка по уже занятым часам снимает занятость: слоты этих часов
    удаляются из БД. Забронированные слоты (status="booked" или booking_id
    задан) НЕ удаляются — чужая бронь неприкосновенна. Commit делает вызывающий.
    """
    targets = {
        _naive_utc(datetime.combine(day, time(hour, 0), tzinfo=timezone.utc))
        for hour in hours
    }
    for slot in db.scalars(
        select(AvailabilitySlot).where(
            AvailabilitySlot.owner_id == owner.id,
            AvailabilitySlot.start_time >= datetime.combine(
                day, time(0, 0), tzinfo=timezone.utc
            ),
            AvailabilitySlot.start_time
            < datetime.combine(day, time(0, 0), tzinfo=timezone.utc)
            + timedelta(days=1),
        )
    ).all():
        if _naive_utc(slot.start_time) not in targets:
            continue
        # Забронированный слот не удаляем (чужая бронь).
        if slot.status == AvailabilityStatus.booked or slot.booking_id is not None:
            continue
        db.delete(slot)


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
    Если payload.delete == True, часы напротив удаляются: занятость снимается
    (протяжка по уже занятым часам). Забронированные часы не удаляются.
    """
    _require_calendar_owner(current_user)

    # Режим удаления: снимаем занятость по выделенным часам.
    if payload.delete:
        _delete_hours(db, current_user, payload.date, payload.hours)
        db.commit()
        return []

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
        None, gt=0, description="Ручная длительность в часах (иначе из продукта)."
    ),
    db: Session = Depends(get_db),
    current_user: User | None = Depends(get_current_user_optional),
) -> list[FreeSlotOut]:
    """Публичный поиск свободных целей под непрерывный интервал.

    Два режима:
    - product_id задан: ищем среди владельцев этого продукта. Длительность —
      duration_hours (если передан) либо Product.duration_hours;
    - product_id не задан: длительность обязательна (duration_hours), ищем среди
      ВСЕХ approved пользователей с подходящей ролью (venue/specialist/photographer).

    Интервал — [start_time, end_time), где start_time = date + start_hour,
    end_time = start_time + effective_hours.

    Слоты означают ЗАНЯТОСТЬ. Цель подходит (свободна), если:
    - у неё НЕТ занятых слотов, пересекающих интервал. Занятым считается слот
      со статусом booked/off или с привязанной бронью (booking_id);
    - слоты со статусом free занятостью НЕ считаются.
    У цели может вовсе не быть слотов — тогда она полностью свободна.
    Возвращает target_id + role + name (часть email до @).

    Аутентификация опциональна: если запрос пришёл с валидным Bearer-токеном,
    текущий пользователь исключается из результатов (фотограф не видит себя).
    Без токена поведение прежнее — исключение не применяется.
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

    start_time = datetime.combine(date_, time(hour=start_hour), tzinfo=timezone.utc)
    end_time = start_time + timedelta(hours=effective_hours)

    # Набор целевых владельцев: только те, у кого есть продукт (если он задан),
    # иначе — все подходящие по роли/статусу пользователи.
    if requested_product is not None:
        product_owner_stmt = (
            select(Product.owner_id)
            .where(Product.id == product_id)
            .distinct()
        )
        # Фотограф не должен находить сам себя (если он авторизован).
        if current_user is not None:
            product_owner_stmt = product_owner_stmt.where(
                Product.owner_id != current_user.id
            )
        owner_ids = list(db.scalars(product_owner_stmt).all())
    else:
        users_stmt = select(User.id).where(
            User.role.in_(_CALENDAR_ROLES),
            User.status == UserStatus.approved,
        )
        # Фотограф не должен находить сам себя (если он авторизован).
        if current_user is not None:
            users_stmt = users_stmt.where(User.id != current_user.id)
        owner_ids = list(db.scalars(users_stmt).all())

    result: list[FreeSlotOut] = []
    for owner_id in owner_ids:
        # Защитный барьер: сам текущий пользователь никогда не попадает в выдачу.
        if current_user is not None and owner_id == current_user.id:
            continue

        target = db.get(User, owner_id)
        if (
            target is None
            or target.role not in _CALENDAR_ROLES
            or target.status != UserStatus.approved
        ):
            continue

        # Есть ли у цели занятость, пересекающая запрошенный интервал.
        busy_conflict = db.scalar(
            select(AvailabilitySlot.id).where(
                AvailabilitySlot.owner_id == owner_id,
                AvailabilitySlot.start_time < end_time,
                AvailabilitySlot.end_time > start_time,
                or_(
                    AvailabilitySlot.status.in_(
                        (AvailabilityStatus.booked, AvailabilityStatus.off)
                    ),
                    AvailabilitySlot.booking_id.is_not(None),
                ),
            ).limit(1)
        )
        if busy_conflict is not None:
            # Интервал пересекается с занятостью — цель недоступна.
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


