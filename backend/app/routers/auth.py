"""Роутер аутентификации: регистрация, логин, текущий пользователь."""
from __future__ import annotations

import secrets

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
# Все роли требуют аппрува админа: сервер ставит pending при регистрации.
_ROLE_DEFAULT_STATUS: dict[UserRole, UserStatus] = {
    UserRole.photographer: UserStatus.pending,
    UserRole.specialist: UserStatus.pending,
    UserRole.venue: UserStatus.pending,
}

# Одинаковое сообщение для "нет юзера" и "неверный пароль" — не раскрываем,
# существует ли email. Эталонный bcrypt-хэш от случайной строки, вычисляется
# один раз при импорте и используется для выравнивания времени ответа
# (защита от timing-атаки: bcrypt выполняется даже когда юзер не найден).
DUMMY_HASH = hash_password(secrets.token_urlsafe(32))

# Общее 401 для неудачного логина.
_INVALID_CREDENTIALS = "Неверный email или пароль"
_UNAUTHORIZED = 401
_WWW_AUTH = {"WWW-Authenticate": "Bearer"}


def _invalid_credentials() -> HTTPException:
    """Единый ответ 401 для неуспешного логина (не раскрывает причину)."""
    return HTTPException(
        status_code=_UNAUTHORIZED,
        detail=_INVALID_CREDENTIALS,
        headers=_WWW_AUTH,
    )


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def register(payload: UserRegister, db: Session = Depends(get_db)) -> User:
    """Регистрация пользователя.

    Статус назначает СЕРВЕР по роли: все роли (photographer/specialist/venue)
    получают pending и требуют аппрува админа.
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
    """Логин по email/паролю, возвращает JWT.

    Защита от timing-атаки: если юзер не найден, всё равно выполняем bcrypt-verify
    против DUMMY_HASH, чтобы время ответа не отличалось от случая неверного пароля.
    Сообщение об ошибке одинаково для обоих случаев.
    """
    user = db.scalar(select(User).where(User.email == payload.email))
    if user is None:
        # Выравнивание времени: холостая проверка bcrypt при отсутствии юзера.
        verify_password(payload.password, DUMMY_HASH)
        raise _invalid_credentials()

    if not verify_password(payload.password, user.password_hash):
        raise _invalid_credentials()

    token = create_access_token(user)
    return TokenOut(access_token=token)


@router.get("/me", response_model=UserOut)
def me(current_user: User = Depends(get_current_user)) -> User:
    """Текущий пользователь (требует Bearer-токен)."""
    return current_user
