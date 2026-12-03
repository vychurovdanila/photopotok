"""Роутер модерации: очередь pending, аппрув и реджект специалистов/площадок.

Все эндпоинты закрыты зависимостью require_admin (403 для остальных ролей).
Повышение прав через API невозможно: отдельного эндпоинта регистрации admin нет.
"""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import User, UserStatus
from app.schemas import AdminUserOut, ModerationOut, RejectIn
from app.security import require_admin

router = APIRouter(
    prefix="/admin",
    tags=["admin"],
    dependencies=[Depends(require_admin)],
)


def _get_user_or_404(db: Session, user_id: int) -> User:
    """Возвращает пользователя по id или бросает 404."""
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Пользователь не найден",
        )
    return user


def _ensure_pending(user: User) -> None:
    """Проверяет, что заявка ещё в статусе pending, иначе 409."""
    if user.status != UserStatus.pending:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Заявка уже обработана (текущий статус: {user.status.value})",
        )


@router.get("/users", response_model=list[AdminUserOut])
def list_users(
    user_status: UserStatus = Query(
        default=UserStatus.pending,
        alias="status",
        description="Фильтр по статусу пользователя (по умолчанию pending).",
    ),
    db: Session = Depends(get_db),
) -> list[User]:
    """Список заявок на модерацию (по умолчанию — очередь pending)."""
    stmt = select(User).where(User.status == user_status).order_by(User.created_at.asc(), User.id.asc())
    return list(db.scalars(stmt).all())


@router.post("/users/{user_id}/approve", response_model=ModerationOut)
def approve_user(user_id: int, db: Session = Depends(get_db), admin: User = Depends(require_admin)) -> ModerationOut:
    """Переводит заявку pending -> approved."""
    user = _get_user_or_404(db, user_id)
    _ensure_pending(user)

    user.status = UserStatus.approved
    user.moderated_at = datetime.now(timezone.utc)
    user.moderated_by_id = admin.id
    user.rejection_reason = None

    db.commit()
    db.refresh(user)
    return ModerationOut(
        id=user.id,
        status=user.status,
        rejection_reason=user.rejection_reason,
        moderated_at=user.moderated_at,
        moderated_by_id=user.moderated_by_id,
        message="Заявка одобрена",
    )


@router.post("/users/{user_id}/reject", response_model=ModerationOut)
def reject_user(
    user_id: int,
    payload: RejectIn,
    db: Session = Depends(get_db),
    admin: User = Depends(require_admin),
) -> ModerationOut:
    """Переводит заявку pending -> rejected с сохранением причины.

    Без reason (или reason короче 5 символов) FastAPI вернёт 422.
    """
    user = _get_user_or_404(db, user_id)
    _ensure_pending(user)

    user.status = UserStatus.rejected
    user.rejection_reason = payload.reason
    user.moderated_at = datetime.now(timezone.utc)
    user.moderated_by_id = admin.id

    db.commit()
    db.refresh(user)
    return ModerationOut(
        id=user.id,
        status=user.status,
        rejection_reason=user.rejection_reason,
        moderated_at=user.moderated_at,
        moderated_by_id=user.moderated_by_id,
        message="Заявка отклонена",
    )