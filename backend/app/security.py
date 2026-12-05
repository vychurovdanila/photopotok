"""Безопасность: хэширование паролей (bcrypt) и JWT (python-jose)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import User, UserRole

_pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

# auto_error=False -> сами формируем 401 с корректным заголовком WWW-Authenticate.
_bearer_scheme = HTTPBearer(auto_error=False)


def hash_password(password: str) -> str:
    """Хэширует пароль алгоритмом bcrypt."""
    return _pwd_context.hash(password)


def verify_password(plain_password: str, password_hash: str) -> bool:
    """Проверяет пароль против хэша."""
    return _pwd_context.verify(plain_password, password_hash)


def create_access_token(user: User) -> str:
    """Создаёт JWT с sub=user_id и role."""
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
    payload = {
        "sub": str(user.id),
        "role": user.role.value,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
    }
    return jwt.encode(payload, settings.JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def decode_access_token(token: str) -> dict:
    """Декодирует и валидирует JWT. Бросает JWTError при ошибке."""
    return jwt.decode(token, settings.JWT_SECRET, algorithms=[settings.JWT_ALGORITHM])


def _credentials_exception() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Недействительные или отсутствующие учётные данные",
        headers={"WWW-Authenticate": "Bearer"},
    )


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Зависимость: возвращает текущего пользователя по Bearer-токену."""
    if credentials is None or not credentials.credentials:
        raise _credentials_exception()

    try:
        payload = decode_access_token(credentials.credentials)
        subject = payload.get("sub")
        if subject is None:
            raise _credentials_exception()
        user_id = int(subject)
    except (JWTError, ValueError, TypeError):
        raise _credentials_exception()

    user = db.get(User, user_id)
    if user is None:
        raise _credentials_exception()
    return user


def get_current_user_optional(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer_scheme),
    db: Session = Depends(get_db),
) -> User | None:
    """Опциональная аутентификация: возвращает пользователя или None.

    Используется в публичных эндпоинтах, которые должны менять поведение при
    наличии токена (например, исключать самого пользователя из результатов
    поиска), но оставаться доступными и без авторизации. Некорректный или
    отсутствующий токен не приводит к 401 — просто возвращается None.
    """
    if credentials is None or not credentials.credentials:
        return None

    try:
        payload = decode_access_token(credentials.credentials)
        subject = payload.get("sub")
        if subject is None:
            return None
        user_id = int(subject)
    except (JWTError, ValueError, TypeError):
        return None

    return db.get(User, user_id)


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    """Зависимость: пропускает только пользователей с ролью admin, иначе 403."""
    if current_user.role != UserRole.admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Недостаточно прав: требуется роль admin",
        )
    return current_user
