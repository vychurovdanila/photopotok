# TASKS — Photopotok (Makefab)

Формат задачи: `ID` — название | владелец роли | статус | зависимости | критерии проверки.

## MVP

- **T001** — Инициализация документации | AI-партнёр | `todo` | — | 4 файла (BRIEF/STATE/AGENTS/TASKS) созданы, разделы на месте.
- **T002** — Утверждение BRIEF | Данила (CEO) | `todo` | T001 | BRIEF утверждён, замечания учтены.
- **T003** — ТЗ auth (три роли) | AI-партнёр | `todo` | T002 | Описаны роли (фотограф/специалист/площадка+админ), потоки входа, аппрув, проверка прав.
- **T004** — Auth + приватные контакты | Cline | `done` | T003 | Вход по трём ролям, приватные контакты фотографа видны только владельцу, секреты в `.env`.
- **T004a** — Rate limiting для `/auth/login` и `/auth/register` | Cline | `todo` | T004 | Техдолг: ограничение частоты попыток входа/регистрации для защиты от брутфорса и спама.
- **T004b** — JWT `iat` / revocation для logout и принудительного отзыва | Cline | `todo` | T004 | Техдолг: отзыв токенов, blacklist/versioning, logout.
- **T005a** — Модель календаря занятости + CRUD слотов | Cline | `done` | T002 | Модель `AvailabilitySlot` (date, status free/busy, note), CRUD `/availability` (upsert/me/delete) для venue/specialist, публичный вид занятости date+status для фотографа; note только владельцу, pending/rejected скрыты.
- **T005b** — Календарь площадки (веб) | Cline | `todo` | T005a | Площадка ведёт календарь занятости сама, изменения сохраняются.
- **T005c** — Календарь специалиста (свободен/занят) | Cline | `todo` | T005a | Для фотографа виден только статус «свободен/занят» без деталей.
- **T005d** — Поиск свободных окон | Cline | `done` | T005a | `GET /availability/search?date=` — свободны approved venue/specialist без слота или со слотом free без брони; busy/зарезервированные исключены; ответ только `target_id` + `date`.
- **T005e** — Заявка на дату с резервированием | Cline | `done` | T005d | Заявка `POST /bookings` (только фотограф), слот резервируется (`booking_id`), confirm/reject/cancel с освобождением слота, дубли и занятость -> 409, `my`/`incoming`.
- **T005f** — Виджет погоды (10 дней, кэш) | Cline | `done` | T005b | `GET /availability/weather?target_id&date`: Open-Meteo (stdlib `urllib`, без новых зависимостей), кэш 1 час, горизонт 10 дней («climate»), graceful fallback «unavailable»; координаты venue (`latitude`/`longitude`/`city`).
- **T005g** — Email-уведомления | Cline | `done` | T005e | SMTP-сервис (`app/services/email.py`) + `BackgroundTasks`: письма на создание/подтверждение/отклонение/отмену заявки. Без SMTP_HOST — dev-режим (лог в консоль), ошибка отправки не ломает флоу.
- **T006e** — Self-registration площадки | Cline | `todo` | T003 | Площадка регистрируется сама, попадает в очередь на аппрув.
- **T006f** — Админ добавляет площадку + запрос хозяину | Cline | `todo` | T003 | Админ создаёт площадку, хозяин подтверждает владение.
- **T006g** — Модерация фото/профилей | Cline | `todo` | T006e | Модерация по чеклисту; актуальный календарь обязателен для `approved`.
- **T006i** — Портфолио фотографа | Cline | `todo` | T003 | 3–5 работ, обязательные поля/фото, приватность соблюдена.

- **T007** — Фронтенд-каркас + auth UI (login/register/dashboard) | Cline | `done` | T005a | Vite + React 18 + TS + Tailwind + React Router + axios; `src/lib/api.ts` (Bearer из localStorage `photopotok_token`, interceptor), `/login`, `/register` (роли, модерация), `/dashboard` (защищённый). Backend не тронут.

## Phase 2 (backlog)

- **T009a** — TG-бот (привязка + уведомления + кнопки) | Cline | `backlog` | MVP email-уведомления | Привязка аккаунта, уведомления, кнопки «подтвердить/отклонить»; логика ядра не дублируется.
- **T009b** — Напоминания | Cline | `backlog` | T009a | Напоминания о заявках/бронях в заданные сроки.

## Phase 3 (backlog)

- **T010a** — iCal read-only | Cline | `backlog` | T005a | Экспорт/чтение iCal без записи в ядро.
- **T010b** — Google Calendar | Cline | `backlog` | T010a | Синхронизация через адаптер, без дублирования логики ядра.
- **T010c** — Точечные CRM | Cline | `backlog` | T010b | Интеграции через адаптеры, секреты только в `.env`.
