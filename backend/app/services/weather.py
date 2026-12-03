"""Виджет погоды для площадок (Open-Meteo, без внешних зависимостей).

MVP:
- Запрос к Open-Meteo через stdlib `urllib.request` (без httpx).
- Горизонт прогноза 10 дней: дальше возвращаем «climate» (долгосрочный недоступен).
- Ответы кэшируются в памяти на 1 час (TTL), чтобы не спамить API.
- При недоступности API — graceful fallback: источник "unavailable", ошибка логируется,
  основной флоу не падает.

ВНЕ этой задачи: фронтенд, отрисовка виджета, API-ключи (Open-Meteo их не требует).
"""
from __future__ import annotations

import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime

logger = logging.getLogger(__name__)

# Горизонт точного прогноза Open-Meteo (дней).
_FORECAST_HORIZON_DAYS = 10

# TTL кэша ответов API (секунды).
_CACHE_TTL_SECONDS = 3600

_BASE_URL = "https://api.open-meteo.com/v1/forecast"

# Простой in-memory кэш: key -> (expires_at_epoch, payload).
_cache: dict[str, tuple[float, dict]] = {}

# Расшифровка кодов погоды WMO -> короткое описание (на русском).
_WMO_CONDITIONS: dict[int, str] = {
    0: "Ясно",
    1: "Преимущественно ясно",
    2: "Переменная облачность",
    3: "Пасмурно",
    45: "Туман",
    48: "Изморозь, туман",
    51: "Морось слабая",
    53: "Морось умеренная",
    55: "Морось сильная",
    61: "Дождь слабый",
    63: "Дождь умеренный",
    65: "Дождь сильный",
    66: "Ледяной дождь слабый",
    67: "Ледяной дождь сильный",
    71: "Снег слабый",
    73: "Снег умеренный",
    75: "Снег сильный",
    77: "Снежные зёрна",
    80: "Ливень слабый",
    81: "Ливень умеренный",
    82: "Ливень сильный",
    85: "Снегопад слабый",
    86: "Снегопад сильный",
    95: "Гроза",
    96: "Гроза с градом",
    99: "Гроза с сильным градом",
}


def _cache_key(lat: float, lon: float, date_str: str) -> str:
    """Ключ кэша по координатам (округлённым) и дате."""
    return f"{round(lat, 3)}:{round(lon, 3)}:{date_str}"


def _cache_get(key: str) -> dict | None:
    """Возвращает закэшированный ответ, если он ещё не истёк."""
    entry = _cache.get(key)
    if entry is None:
        return None
    expires_at, payload = entry
    if time.time() >= expires_at:
        _cache.pop(key, None)
        return None
    return payload


def _cache_set(key: str, payload: dict) -> None:
    """Кладёт ответ в кэш на TTL."""
    _cache[key] = (time.time() + _CACHE_TTL_SECONDS, payload)


def _days_until(date_str: str) -> int | None:
    """Сколько дней от сегодня до даты (None, если дата непарсибельна)."""
    try:
        target = datetime.strptime(date_str, "%Y-%m-%d").date()
    except ValueError:
        return None
    return (target - date.today()).days


def _fetch_open_meteo(lat: float, lon: float, date_str: str) -> dict | None:
    """Один сетевой запрос к Open-Meteo. При любой ошибке — None (логируется)."""
    params = {
        "latitude": lat,
        "longitude": lon,
        "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weathercode",
        "timezone": "auto",
        "start_date": date_str,
        "end_date": date_str,
    }
    url = f"{_BASE_URL}?{urllib.parse.urlencode(params)}"
    try:
        with urllib.request.urlopen(url, timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        logger.info("[WEATHER] Open-Meteo OK lat=%s lon=%s date=%s", lat, lon, date_str)
        return {"daily": data.get("daily", {})}
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
        logger.error(
            "[WEATHER] Open-Meteo недоступен lat=%s lon=%s date=%s: %s",
            lat,
            lon,
            date_str,
            exc,
        )
        return None


def get_weather(lat: float, lon: float, date_str: str) -> dict | None:
    """Возвращает данные погоды на дату или None при недоступности API.

    Дальше 10 дней от сегодня — возвращает {"source": "climate", ...} без запроса к API.
    Кэширует успешные ответы на 1 час (TTL).
    """
    days = _days_until(date_str)
    if days is None:
        return None
    if days < 0 or days > _FORECAST_HORIZON_DAYS:
        return {"source": "climate", "message": "Долгосрочный прогноз недоступен"}

    key = _cache_key(lat, lon, date_str)
    cached = _cache_get(key)
    if cached is not None:
        logger.info("[WEATHER] cache HIT key=%s", key)
        return cached

    logger.info("[WEATHER] cache MISS key=%s -> HTTP request", key)
    payload = _fetch_open_meteo(lat, lon, date_str)
    if payload is None:
        return None
    _cache_set(key, payload)
    return payload


def _extract(payload: dict, field: str):
    """Достаёт первое значение поля из daily-блока ответа API."""
    daily = payload.get("daily") or {}
    values = daily.get(field)
    if isinstance(values, list) and values:
        return values[0]
    return None


def format_weather_for_date(lat: float | None, lon: float | None, date_str: str) -> dict:
    """Нормализует погоду на дату в структуру для виджета.

    Возвращает: {temp_max, temp_min, precipitation_prob, condition,
                 source: "forecast" | "climate" | "unavailable"}.
    """
    if lat is None or lon is None:
        return {
            "temp_max": None,
            "temp_min": None,
            "precipitation_prob": None,
            "condition": None,
            "source": "unavailable",
            "message": "Координаты не заданы",
        }

    data = get_weather(lat, lon, date_str)

    if data is None:
        return {
            "temp_max": None,
            "temp_min": None,
            "precipitation_prob": None,
            "condition": None,
            "source": "unavailable",
            "message": "Прогноз временно недоступен",
        }

    if data.get("source") == "climate":
        return {
            "temp_max": None,
            "temp_min": None,
            "precipitation_prob": None,
            "condition": None,
            "source": "climate",
            "message": data.get("message", "Долгосрочный прогноз недоступен"),
        }

    code = _extract(data, "weathercode")
    return {
        "temp_max": _extract(data, "temperature_2m_max"),
        "temp_min": _extract(data, "temperature_2m_min"),
        "precipitation_prob": _extract(data, "precipitation_probability_max"),
        "condition": _WMO_CONDITIONS.get(code) if code is not None else None,
        "source": "forecast",
    }

