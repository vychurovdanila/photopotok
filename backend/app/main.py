"""Точка входа FastAPI-приложения."""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.db import Base, engine
from app.routers import admin, auth, availability, bookings, contacts

# Импорт моделей нужен, чтобы Base знал о таблицах при create_all.
from app import models  # noqa: F401


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Создаёт таблицы только в dev/SQLite.

    ТЕХДОЛГ: при переходе на PostgreSQL заменить на Alembic-миграции.
    """
    if settings.is_dev and settings.is_sqlite:
        Base.metadata.create_all(bind=engine)
    yield


app = FastAPI(title="Photopotok API", version="0.1.0", lifespan=lifespan)

# CORS строго из настроек, без '*'.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(contacts.router)
app.include_router(availability.router)
# Публичный доступ (каталог услуг / занятость владельца) — без авторизации.
app.include_router(availability.public_router)
# Служебный роутер без авторизации (dev): POST /availability/slots/generate.
app.include_router(availability.service_router)
app.include_router(bookings.router)


@app.get("/health", tags=["system"])
def health() -> dict[str, str]:
    """Проверка живости сервиса."""
    return {"status": "ok"}
