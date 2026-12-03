# STATE — Photopotok (Makefab)

Обновлено: 2026-12-03

## Фаза

**Backend MVP: auth (три роли) + admin moderation + приватные контакты фотографа + календарь занятости + поиск свободных окон и заявки с резервированием.**

## Сделано

- Создана папка проекта `D:\Makefab\projects\photopotok\`.
- Созданы 4 файла документации: `BRIEF.md`, `STATE.md`, `AGENTS.md`, `TASKS.md`.
- **Auth (3 роли)** — регистрация (photographer -> approved, specialist/venue -> pending), логин (JWT), `/auth/me`; секреты только в `.env`.
- **Admin moderation** — очередь `pending`, аппрув/реджект заявок специалистов и площадок (`routers/admin.py`, доступ только `require_admin`).
- **Приватная база контактов фотографа** — CRUD `/contacts` (модель `Contact`), видна только владельцу (`owner_id` из токена), доступ только для роли `photographer` (403 для остальных), чужой/несуществующий контакт -> 404.
- **Модель занятости + CRUD слотов (`/availability`)** — модель `AvailabilitySlot` (date, status free/busy, note, unique owner+date), upsert/me/delete для владельца (venue/specialist), публичный просмотр занятости другого (только date+status, без note), note только владельцу, pending/rejected невидимы (404).
- **Timing-атака на login закрыта** — `DUMMY_HASH` (bcrypt) выравнивает время ответа при несуществующем email; сообщение 401 одинаково для «нет юзера» и «неверный пароль».
- **Поиск свободных окон** — `GET /availability/search?date=` (`routers/availability.py`): свободны approved venue/specialist без слота на дату или со слотом `free` без брони; `busy`/зарезервированные исключены; ответ только `target_id` + `date`.
- **Заявки и резервирование (`/bookings`, `routers/bookings.py`)** — модель `Booking` (status pending/confirmed/rejected/cancelled, unique photographer+target+date); создание заявки только фотографом к approved venue/specialist, атомарно резервирует слот (`AvailabilitySlot.booking_id`); confirm/reject — только target, cancel — только фотограф; reject/cancel освобождают слот; дубли и занятость -> 409; `GET /bookings/my` и `/incoming`. Email-уведомления вне задачи (только статусы в БД).

## Блокеры

- Нет.

## Следующий шаг

1. **Виджет погоды (T005f)** — 10 дней, кэш, пометка «прогноз/климат» (владелец: Cline).
2. **Email-уведомления по заявкам (T005g)** — письма по жизненному циклу заявки (создана/подтверждена/отклонена/напоминание).
3. Техдолг: T004a (rate limiting на login/register), T004b (JWT iat/revocation); календари площадки/специалиста (T005b/T005c) — фронтенд.

## Принятые решения

- Фокус на **фотографе-одиночке** как основном пользователе.
- **Календарь — главная функция** продукта.
- Занятость специалиста для фотографа — только **свободен/занят**.
- **Площадка ведёт календарь сама**.
- **Занятость хранится по дням** (поле `date`, без времени) в MVP; один слот на пару (owner, date).
- **Фотограф видит только** `date` + `status` занятости другого пользователя (публичный вид), без `id`/`owner_id`/`updated_at`.
- **`note` — только владельцу** календаря, в публичный эндпоинт не утекает.
- **pending/rejected невидимы**: занятость пользователя, не прошедшего модерацию, недоступна (404).
- **TG-бот и CRM — Phase 2/3**, а не MVP.
- Проект переименован в **photopotok**.
- **security-review пройден**: CRITICAL — 0; 3 RISK занесены в техдолг (T004a rate limiting, T004b JWT iat/revocation, + прочее).
- **Timing-атака на `/auth/login` закрыта** dummy-hash (bcrypt выполняется и при отсутствии пользователя).
