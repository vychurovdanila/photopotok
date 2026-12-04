"""Разовый smoke-тест новой бизнес-логики доступности (НЕ pytest).

Проверяет критерии из задачи:
1. Новый фотограф получает статус pending при регистрации.
2. Админ может аппрувить фотографа.
3. Специалист без слотов на дату появляется в поиске (свободен).
4. Можно создать продукт на 30 часов.
5. Занятость (off) исключает цель из поиска.

Запуск (из каталога backend, с активированным .venv):
    python scripts/smoke_availability.py
Использует отдельную временную SQLite-БД (не трогает photopotok.db).
"""
from __future__ import annotations

import os
import tempfile

# Изолированная БД и секрет — ДО импорта приложения.
_db_fd, _db_path = tempfile.mkstemp(suffix=".db")
os.close(_db_fd)
os.environ["DATABASE_URL"] = f"sqlite:///{_db_path}"
os.environ["JWT_SECRET"] = "smoke_test_secret_value"

from datetime import date, timedelta  # noqa: E402

from app.db import Base, SessionLocal, engine  # noqa: E402
from app.models import User, UserRole, UserStatus  # noqa: E402
from app.routers import auth, availability  # noqa: E402
from app.routers.admin import approve_user  # noqa: E402
from app.schemas import (  # noqa: E402
    OffSlotCreate,
    ProductCreate,
    UserRegister,
)
from app.security import hash_password  # noqa: E402

Base.metadata.create_all(bind=engine)


def _fail(msg: str) -> None:
    print(f"FAIL: {msg}")
    raise SystemExit(1)


def main() -> None:
    with SessionLocal() as db:
        # --- 1. Регистрация фотографа -> pending --------------------------
        payload = UserRegister(
            email="photo@example.com",
            password="secretpass123",
            role=UserRole.photographer,
        )
        photo = auth.register(payload, db=db)
        if photo.status != UserStatus.pending:
            _fail(f"фотограф должен быть pending, получено {photo.status.value}")
        print("OK 1: фотограф зарегистрирован со статусом pending")

        # --- 2. Аппрув фотографа админом ----------------------------------
        admin = User(
            email="admin@example.com",
            password_hash=hash_password("adminpass123"),
            role=UserRole.admin,
            status=UserStatus.approved,
        )
        db.add(admin)
        db.commit()
        db.refresh(admin)
        approve_user(photo.id, db=db, admin=admin)
        db.refresh(photo)
        if photo.status != UserStatus.approved:
            _fail(f"после аппрува ожидался approved, получено {photo.status.value}")
        print("OK 2: админ аппрувит фотографа")

        # --- 3. Специалист без слотов появляется в поиске -----------------
        spec = User(
            email="spec@example.com",
            password_hash=hash_password("secretpass123"),
            role=UserRole.specialist,
            status=UserStatus.approved,
        )
        db.add(spec)
        db.commit()
        db.refresh(spec)

        tomorrow = date.today() + timedelta(days=1)
        results = availability.search_free_slots(
            date_=tomorrow, start_hour=10, product_id=None, duration_hours=3.0, db=db
        )
        ids = [item.target_id for item in results]
        if spec.id not in ids:
            _fail(f"специалист без слотов {spec.id} отсутствует в поиске {ids}")
        print(f"OK 3: специалист без слотов найден как свободный (id={spec.id})")

        # --- 4. Продукт на 30 часов ---------------------------------------
        product = availability.create_product(
            ProductCreate(name="Долгая смена", duration_hours=30),
            db=db,
            current_user=photo,
        )
        if product.duration_hours != 30:
            _fail(f"ожидалась длительность 30, получено {product.duration_hours}")
        print("OK 4: продукт на 30 часов создан")

        # --- 5. Занятость (off) исключает цель из поиска ------------------
        availability.close_slot_for_booking(
            OffSlotCreate(date=tomorrow, hour=10), db=db, current_user=photo
        )
        results = availability.search_free_slots(
            date_=tomorrow, start_hour=10, product_id=None, duration_hours=1.0, db=db
        )
        photo_ids = [item.target_id for item in results]
        if photo.id in photo_ids:
            _fail("занятой (off) фотограф не должен попадать в поиск")
        print("OK 5: занятость (off) исключает цель из поиска")

    print("\nВСЕ ПРОВЕРКИ ПРОЙДЕНЫ")


if __name__ == "__main__":
    try:
        main()
    finally:
        for suffix in ("", "-journal", "-wal", "-shm"):
            try:
                os.remove(_db_path + suffix)
            except OSError:
                pass
