"""Идемпотентная миграция: добавляет колонку note в schedule_exceptions.

Причина: схема создаётся через Base.metadata.create_all (dev/SQLite), а
create_all НЕ добавляет колонки в уже существующие таблицы. Поэтому для
локальной БД нужен отдельный запускаемый вручную скрипт (правило Makefab:
миграции и правки схемы — вне жизненного цикла приложения).

Запуск (из каталога backend, с активированным .venv или через путь к python):

    python scripts/add_exception_note.py

Скрипт безопасен при повторном запуске: если колонка уже есть — ничего не делает.
Поддерживается SQLite (текущий dev-движок). Для PostgreSQL используйте Alembic.
"""
from __future__ import annotations

import sys
from pathlib import Path

# Позволяет запускать скрипт как `python scripts/add_exception_note.py` из backend.
BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from sqlalchemy import inspect, text  # noqa: E402

from app.config import settings  # noqa: E402
from app.db import engine  # noqa: E402

TABLE = "schedule_exceptions"
COLUMN = "note"


def _existing_columns() -> set[str]:
    """Возвращает множество имён колонок таблицы schedule_exceptions."""
    inspector = inspect(engine)
    if TABLE not in inspector.get_table_names():
        return set()
    return {col["name"] for col in inspector.get_columns(TABLE)}


def main() -> None:
    """Добавляет колонку note (VARCHAR(500), nullable), если её ещё нет."""
    if not settings.is_sqlite:
        print(
            "[add_exception_note] Не SQLite: для прода используйте Alembic. Выход.",
            file=sys.stderr,
        )
        raise SystemExit(1)

    if TABLE not in inspect(engine).get_table_names():
        print(
            f"[add_exception_note] Таблица {TABLE} ещё не создана "
            "(будет создана при запуске приложения). Выход."
        )
        return

    if COLUMN in _existing_columns():
        print(f"[add_exception_note] Колонка {TABLE}.{COLUMN} уже существует. Выход.")
        return

    with engine.begin() as conn:
        conn.execute(
            text(f"ALTER TABLE {TABLE} ADD COLUMN {COLUMN} VARCHAR(500)")
        )
    print(f"[add_exception_note] Колонка {TABLE}.{COLUMN} добавлена.")


if __name__ == "__main__":
    main()
