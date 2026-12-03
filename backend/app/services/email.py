"""Сервис отправки email-уведомлений по жизненному циклу заявки.

MVP: стандартный smtplib + fastapi.BackgroundTasks (без новых зависимостей).
Если SMTP_HOST не задан — работаем в "dev mode": письмо логируется в консоль,
функция возвращает True и НЕ ломает основной флоу.

Ошибки отправки логируются и не пробрасываются: сбой email не должен
откатывать уже созданную/изменённую заявку.
"""
from __future__ import annotations

import logging
import smtplib
from email.message import EmailMessage

from app.config import settings

logger = logging.getLogger(__name__)


def send_email(to: str, subject: str, body: str) -> bool:
    """Отправляет письмо через SMTP или логирует его в dev-режиме.

    Возвращает True при успехе (включая dev-режим) и False при ошибке.
    Исключения наружу НЕ пробрасываются.
    """
    if not to:
        logger.warning("[EMAIL] Не указан получатель, письмо пропущено: subject=%s", subject)
        return False

    # Dev mode: SMTP не настроен — просто логируем.
    if not settings.SMTP_HOST:
        logger.info("[DEV EMAIL] to=%s subject=%s", to, subject)
        return True

    message = EmailMessage()
    message["From"] = settings.SMTP_FROM
    message["To"] = to
    message["Subject"] = subject
    message.set_content(body)

    try:
        with smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT, timeout=10) as smtp:
            if settings.SMTP_TLS:
                smtp.starttls()
            if settings.SMTP_USER:
                smtp.login(settings.SMTP_USER, settings.SMTP_PASSWORD or "")
            smtp.send_message(message)
        logger.info("[EMAIL] Отправлено: to=%s subject=%s", to, subject)
        return True
    except Exception as exc:  # noqa: BLE001 — email не должен ломать основной флоу.
        logger.error("[EMAIL] Ошибка отправки to=%s subject=%s: %s", to, subject, exc)
        return False


def booking_created(target_email: str, photographer_email: str, date) -> None:
    """Уведомление target'у о новой заявке."""
    send_email(
        to=target_email,
        subject="Новая заявка на дату",
        body=(
            f"Здравствуйте!\n\n"
            f"Новая заявка от {photographer_email} на {date}.\n"
            f"Проверьте входящие заявки в личном кабинете.\n"
        ),
    )


def booking_confirmed(photographer_email: str, target_email: str, date) -> None:
    """Уведомление фотографу о подтверждении заявки."""
    send_email(
        to=photographer_email,
        subject="Заявка подтверждена",
        body=(
            f"Здравствуйте!\n\n"
            f"Ваша заявка на {date} подтверждена ({target_email}).\n"
        ),
    )


def booking_rejected(photographer_email: str, target_email: str, date) -> None:
    """Уведомление фотографу об отклонении заявки."""
    send_email(
        to=photographer_email,
        subject="Заявка отклонена",
        body=(
            f"Здравствуйте!\n\n"
            f"Ваша заявка на {date} отклонена ({target_email}).\n"
        ),
    )


def booking_cancelled(target_email: str, photographer_email: str, date) -> None:
    """Уведомление target'у об отмене заявки фотографом."""
    send_email(
        to=target_email,
        subject="Заявка отменена",
        body=(
            f"Здравствуйте!\n\n"
            f"Заявка от {photographer_email} на {date} отменена.\n"
        ),
    )
