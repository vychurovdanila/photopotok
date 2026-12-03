"""Конфигурация приложения.

Читает переменные окружения из .env через pydantic-settings.
Секреты НЕ имеют дефолтов: приложение падает при старте, если
JWT_SECRET не задан (см. правило безопасности Makefab).
"""
from __future__ import annotations

from functools import lru_cache

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Настройки приложения, читаемые из окружения / .env."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True,
    )

    # --- База данных ---
    DATABASE_URL: str = Field(default="sqlite:///./photopotok.db")

    # --- JWT ---
    # Обязательное поле: нет дефолта -> падение при старте, если не задано.
    JWT_SECRET: str = Field(...)
    JWT_ALGORITHM: str = Field(default="HS256")
    JWT_EXPIRE_MINUTES: int = Field(default=10080)

    # --- CORS ---
    # Строка origin через запятую, например: http://localhost:5173,http://127.0.0.1:5173
    CORS_ORIGINS: str = Field(default="http://localhost:5173")

    # --- Окружение ---
    ENVIRONMENT: str = Field(default="dev")

    # --- Email (SMTP) ---
    # Если SMTP_HOST не задан — email отключены ("dev mode": логирование в консоль).
    SMTP_HOST: str | None = Field(default=None)
    SMTP_PORT: int = Field(default=587)
    SMTP_USER: str | None = Field(default=None)
    SMTP_PASSWORD: str | None = Field(default=None)
    SMTP_FROM: str = Field(default="noreply@photopotok.local")
    SMTP_TLS: bool = Field(default=True)

    # --- Admin bootstrap (используется scripts/create_admin.py) ---
    # Опциональны: в проде могут задаваться иначе (например, через CLI/секреты).
    ADMIN_EMAIL: str | None = Field(default=None)
    ADMIN_PASSWORD: str | None = Field(default=None)

    @field_validator("JWT_SECRET")
    @classmethod
    def _secret_must_be_set(cls, value: str) -> str:
        if not value or value.strip() == "" or value == "change_me":
            raise ValueError(
                "JWT_SECRET не задан или равен плейсхолдеру 'change_me'. "
                "Задайте надёжный секрет в .env."
            )
        return value

    @property
    def cors_origins_list(self) -> list[str]:
        """CORS_ORIGINS как список строк (без '*' и пробелов)."""
        return [item.strip() for item in self.CORS_ORIGINS.split(",") if item.strip()]

    @property
    def is_dev(self) -> bool:
        return self.ENVIRONMENT.lower() in {"dev", "development", "local"}

    @property
    def is_sqlite(self) -> bool:
        return self.DATABASE_URL.startswith("sqlite")


@lru_cache
def get_settings() -> Settings:
    """Кэшированный экземпляр настроек."""
    return Settings()


settings = get_settings()
