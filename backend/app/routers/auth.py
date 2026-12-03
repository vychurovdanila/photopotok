"""Роутер аутентификации: регистрация, логин, текущий пользователь."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import User, UserRole, UserStatus
from app.schemas import TokenOut, UserLogin, UserOut, UserRegister
from app.security import (
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)

router = APIRouter(prefix="/auth", tags=["auth"])

# Статус, назначаемый сервером по роли. Клиент не может его задать.
_ROLE_DEFAULT_STATUS: dict[UserRole, UserStatus] = {
    UserRole.photographer: UserStatus.approved,
    UserRole.specialist: UserStatus.pending,
    UserRole.venue: UserStatus.pending,
}


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def register(payload: UserRegister, db: Session = Depends(get_db)) -> User:
    """Регистрация пользователя.

    Статус назначает СЕРВЕР по роли:
    photographer -> approved, specialist/venue -> pending.
    Роль admin через регистрацию недоступна (self-elevation запрещён).
    """
    if payload.role not in _ROLE_DEFAULT_STATUS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Регистрация с этой ролью недоступна",
        )

    existing = db.scalar(select(User).where(User.email == payload.email))
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Пользователь с таким email уже существует",
        )

    user = User(
        email=payload.email,
        password_hash=hash_password(payload.password),
        role=payload.role,
        status=_ROLE_DEFAULT_STATUS[payload.role],
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


@router.post("/login", response_model=TokenOut)
def login(payload: UserLogin, db: Session = Depends(get_db)) -> TokenOut:
    """Логин по email/паролю, возвращает JWT."""
    user = db.scalar(select(User).where(User.email == payload.email))
    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Неверный email или пароль",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = create_access_token(user)
    return TokenOut(access_token=token)


@router.get("/me", response_model=UserOut)
def me(current_user: User = Depends(get_current_user)) -> User:
    """Текущий пользователь (требует Bearer-токен)."""
    return current_user
