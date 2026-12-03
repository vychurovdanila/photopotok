"""Идемпотентное создание администратора из переменных окружения.

Запуск (из каталога backend, с активированным .venv или через путь к python):

    python scripts/create_admin.py

Требуемые переменные (.env или окружение):
    ADMIN_EMAIL    — email администратора
    ADMIN_PASSWORD — пароль в открытом виде (хешируется bcrypt при записи)

Скрипт НЕ содержит секретов: при отсутствии переменных завершается с ошибкой.
Повторный запуск не дублирует пользователя и не меняет существующего.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

# Позволяет запускать скрипт как `python scripts/create_admin.py` из каталога backend.
BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from sqlalchemy import select  # noqa: E402

from app.config import settings  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.models import User, UserRole, UserStatus  # noqa: E402
from app.security import hash_password  # noqa: E402

MIN_PASSWORD_LENGTH = 8


def _fail(message: str) -> None:
    """Печатает ошибку и завершает процесс с кодом 1."""
    print(f"[create_admin] ОШИБКА: {message}", file=sys.stderr)
    raise SystemExit(1)


def main() -> None:
    """Создаёт админа по ADMIN_EMAIL/ADMIN_PASSWORD, если его ещё нет."""
    # Настройки читаются лениво: импорт app.db уже требует валидный JWT_SECRET.
    email = (settings.ADMIN_EMAIL or "").strip().lower()
    password = settings.ADMIN_PASSWORD or ""

    if not email:
        _fail("не задана переменная ADMIN_EMAIL (см. .env.example)")
    if not password:
        _fail("не задана переменная ADMIN_PASSWORD (см. .env.example)")
    if len(password) < MIN_PASSWORD_LENGTH:
        _fail(f"ADMIN_PASSWORD короче {MIN_PASSWORD_LENGTH} символов")

    # Для SQLite в dev таблиц может ещё не быть — создаём их (как делает lifespan).
    Base.metadata.create_all(bind=engine)

    db = SessionLocal()
    try:
        existing = db.scalar(select(User).where(User.email == email))
        if existing is not None:
            if existing.role == UserRole.admin:
                print(f"[create_admin] Админ уже существует: {email} (id={existing.id}). Выход.")
            else:
                print(
                    f"[create_admin] Пользователь {email} (id={existing.id}) уже существует "
                    f"с ролью '{existing.role.value}'. Роль не повышается автоматически. Выход.",
                    file=sys.stderr,
                )
            return

        admin = User(
            email=email,
            password_hash=hash_password(password),
            role=UserRole.admin,
            status=UserStatus.approved,
        )
        db.add(admin)
        db.commit()
        db.refresh(admin)
        print(f"[create_admin] Админ создан: {email} (id={admin.id}).")
    finally:
        db.close()


if __name__ == "__main__":
    main()