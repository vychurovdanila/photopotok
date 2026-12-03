"""Роутер заявок (bookings) — ЗАГЛУШКА после рефакторинга моделей.

Модель Booking переведена на часовые слоты (product_id, start_time,
duration_hours). Полная логика заявок будет реализована в следующем шаге.

Сейчас здесь только заглушки, чтобы модуль импортировался и приложение
запускалось без ошибок:
- POST /bookings            -> 501 Not Implemented;
- GET  /bookings/my         -> пустой список;
- GET  /bookings/incoming   -> пустой список.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status

from app.models import User
from app.schemas import BookingCreate, BookingOut
from app.security import get_current_user

router = APIRouter(prefix="/bookings", tags=["bookings"])


@router.post("", response_model=BookingOut, status_code=status.HTTP_501_NOT_IMPLEMENTED)
def create_booking(
    payload: BookingCreate,
    current_user: User = Depends(get_current_user),
) -> None:
    """ЗАГЛУШКА: создание заявки пока не реализовано (501)."""
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Создание заявок пока не реализовано",
    )


@router.get("/my", response_model=list[BookingOut])
def list_my_bookings(
    current_user: User = Depends(get_current_user),
) -> list[BookingOut]:
    """ЗАГЛУШКА: исходящие заявки фотографа (пока пусто)."""
    return []


@router.get("/incoming", response_model=list[BookingOut])
def list_incoming_bookings(
    current_user: User = Depends(get_current_user),
) -> list[BookingOut]:
    """ЗАГЛУШКА: входящие заявки к владельцу слота (пока пусто)."""
    return []
