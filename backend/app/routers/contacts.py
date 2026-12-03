"""Роутер приватной базы контактов фотографа.

Весь роутер закрыт зависимостью get_current_user. Дополнительно каждый
обработчик проверяет роль: контакты ведёт ТОЛЬКО фотограф (specialist/venue
получают 403).

Изоляция доступа: контакты фильтруются по owner_id == current_user.id.
Для чужого или несуществующего id возвращается 404 (факт существования
чужого контакта не раскрывается).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Contact, User, UserRole
from app.schemas import ContactCreate, ContactOut, ContactUpdate
from app.security import get_current_user

router = APIRouter(
    prefix="/contacts",
    tags=["contacts"],
    dependencies=[Depends(get_current_user)],
)


def _require_photographer(current_user: User) -> None:
    """Пропускает только роль photographer, иначе 403.

    Специалисты и площадки приватную базу контактов не ведут.
    """
    if current_user.role != UserRole.photographer:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Контакты доступны только фотографам",
        )


def _get_own_contact_or_404(db: Session, contact_id: int, owner_id: int) -> Contact:
    """Возвращает контакт владельца или 404.

    404 отдаётся и для несуществующего, и для чужого контакта — существование
    не раскрывается.
    """
    contact = db.scalar(
        select(Contact).where(
            Contact.id == contact_id,
            Contact.owner_id == owner_id,
        )
    )
    if contact is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Контакт не найден",
        )
    return contact


@router.post("", response_model=ContactOut, status_code=status.HTTP_201_CREATED)
def create_contact(
    payload: ContactCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Contact:
    """Создаёт контакт. owner_id берётся из токена, а не из тела запроса."""
    _require_photographer(current_user)

    contact = Contact(
        owner_id=current_user.id,
        type=payload.type,
        name=payload.name,
        role=payload.role,
        notes=payload.notes,
        rating=payload.rating,
    )
    db.add(contact)
    db.commit()
    db.refresh(contact)
    return contact


@router.get("", response_model=list[ContactOut])
def list_contacts(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> list[Contact]:
    """Только контакты текущего пользователя, новые — первыми."""
    _require_photographer(current_user)

    stmt = (
        select(Contact)
        .where(Contact.owner_id == current_user.id)
        .order_by(Contact.created_at.desc(), Contact.id.desc())
    )
    return list(db.scalars(stmt).all())


@router.get("/{contact_id}", response_model=ContactOut)
def get_contact(
    contact_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Contact:
    """Контакт владельца или 404 (чужой контакт неотличим от несуществующего)."""
    _require_photographer(current_user)
    return _get_own_contact_or_404(db, contact_id, current_user.id)


@router.patch("/{contact_id}", response_model=ContactOut)
def update_contact(
    contact_id: int,
    payload: ContactUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Contact:
    """Обновляет только notes и rating контакта владельца (иначе 404)."""
    _require_photographer(current_user)
    contact = _get_own_contact_or_404(db, contact_id, current_user.id)

    # exclude_unset: обновляем ровно переданные поля, notes можно очистить (null).
    data = payload.model_dump(exclude_unset=True)
    if "notes" in data:
        contact.notes = data["notes"]
    if "rating" in data:
        contact.rating = data["rating"]

    db.commit()
    db.refresh(contact)
    return contact


@router.delete("/{contact_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_contact(
    contact_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Response:
    """Удаляет контакт владельца (иначе 404)."""
    _require_photographer(current_user)
    contact = _get_own_contact_or_404(db, contact_id, current_user.id)

    db.delete(contact)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
