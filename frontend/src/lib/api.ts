import axios from "axios";

// Базовый URL бэкенда (настраивается через VITE_API_URL).
export const API_URL: string =
  (import.meta.env.VITE_API_URL as string | undefined) || "http://localhost:8000";

export const TOKEN_KEY = "photopotok_token";

/** Читает токен из localStorage. */
export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

/** Сохраняет токен в localStorage. */
export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

/** Удаляет токен из localStorage. */
export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export const api = axios.create({
  baseURL: API_URL,
});

// Interceptor: добавляет Authorization: Bearer <token> к каждому запросу.
api.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export interface User {
  id: number;
  email: string;
  role: "photographer" | "specialist" | "venue" | "admin";
  status: "pending" | "approved" | "rejected";
  city?: string | null;
}

export interface TokenResponse {
  access_token: string;
  token_type: string;
}

/** Логин: возвращает токен (уже сохранён в localStorage). */
export async function login(email: string, password: string): Promise<TokenResponse> {
  const { data } = await api.post<TokenResponse>("/auth/login", { email, password });
  setToken(data.access_token);
  return data;
}

/** Регистрация. Бэкенд не возвращает токен — только пользователя. */
export async function register(
  email: string,
  password: string,
  role: string,
): Promise<User> {
  const { data } = await api.post<User>("/auth/register", { email, password, role });
  return data;
}

/** Текущий пользователь по токену. */
export async function getMe(): Promise<User> {
  const { data } = await api.get<User>("/auth/me");
  return data;
}

// ---------------------------------------------------------------------------
// Контакты фотографа (приватная база)
// ---------------------------------------------------------------------------

export type ContactType = "specialist" | "venue";

export interface Contact {
  id: number;
  owner_id: number;
  type: ContactType;
  name: string;
  role?: string | null;
  notes?: string | null;
  rating: number;
  created_at: string;
}

export interface ContactCreate {
  type: ContactType;
  name: string;
  role?: string | null;
  notes?: string | null;
  rating?: number;
}

export interface ContactUpdate {
  notes?: string | null;
  rating?: number | null;
}

/** Список контактов текущего фотографа. */
export async function getContacts(): Promise<Contact[]> {
  const { data } = await api.get<Contact[]>("/contacts");
  return data;
}

/** Создаёт контакт. */
export async function createContact(data: ContactCreate): Promise<Contact> {
  const { data: created } = await api.post<Contact>("/contacts", data);
  return created;
}

/** Обновляет notes/rating контакта. */
export async function updateContact(id: number, data: ContactUpdate): Promise<Contact> {
  const { data: updated } = await api.patch<Contact>(`/contacts/${id}`, data);
  return updated;
}

/** Удаляет контакт. */
export async function deleteContact(id: number): Promise<void> {
  await api.delete(`/contacts/${id}`);
}

// ---------------------------------------------------------------------------
// Поиск свободных окон и заявки
// ---------------------------------------------------------------------------

export interface FreeSlot {
  target_id: number;
  date: string;
  role: "venue" | "specialist" | "photographer";
  name: string;
}

export interface Booking {
  id: number;
  photographer_id: number;
  target_id: number;
  product_id: number;
  start_time: string;
  duration_hours: number;
  status: "pending" | "confirmed" | "rejected" | "cancelled";
  created_at: string;
}

/** Тело POST /bookings — заявка фотографа на интервал к площадке/специалисту. */
export interface BookingCreate {
  target_id: number;
  product_id: number;
  start_time: string;
  duration_hours: number;
}

/**
 * Ищет свободную цель (площадку/специалиста/фотографа) на дату и час начала.
 * productId необязателен: если он не задан, бэкенд ищет по ручной длительности
 * (durationHours) среди всех approved пользователей.
 * GET /availability/search?[product_id]&date&start_hour[&duration_hours]
 */
export async function searchFree(
  date: string,
  startHour: number,
  productId?: number,
  durationHours?: number,
): Promise<FreeSlot[]> {
  const { data } = await api.get<FreeSlot[]>("/availability/search", {
    params: {
      date,
      start_hour: startHour,
      ...(productId != null ? { product_id: productId } : {}),
      ...(durationHours != null ? { duration_hours: durationHours } : {}),
    },
  });
  return data;
}

/** Создаёт заявку (резервирует непрерывный интервал слотов): POST /bookings. */
export async function createBooking(payload: BookingCreate): Promise<Booking> {
  const { data } = await api.post<Booking>("/bookings", payload);
  return data;
}

/** Заявки текущего фотографа (все): GET /bookings/my. */
export async function getMyBookings(): Promise<Booking[]> {
  const { data } = await api.get<Booking[]>("/bookings/my");
  return data;
}

/** Отменяет заявку фотографа: PATCH /bookings/{id}/cancel. */
export async function cancelBooking(id: number): Promise<Booking> {
  const { data } = await api.patch<Booking>(`/bookings/${id}/cancel`);
  return data;
}

/** Входящие заявки к специалисту/площадке (владельца из токена): GET /bookings/incoming. */
export async function getIncomingBookings(): Promise<Booking[]> {
  const { data } = await api.get<Booking[]>("/bookings/incoming");
  return data;
}

/** Подтверждает входящую заявку: PATCH /bookings/{id}/confirm. */
export async function confirmBooking(id: number): Promise<Booking> {
  const { data } = await api.patch<Booking>(`/bookings/${id}/confirm`);
  return data;
}

/** Отклоняет входящую заявку (слоты освобождаются): PATCH /bookings/{id}/reject. */
export async function rejectBooking(id: number): Promise<Booking> {
  const { data } = await api.patch<Booking>(`/bookings/${id}/reject`);
  return data;
}

// ---------------------------------------------------------------------------
// Календарь занятости (слоты) владельца: venue / specialist
// ---------------------------------------------------------------------------

export type SlotStatus = "free" | "busy";

export interface Slot {
  id: number;
  date: string;
  status: SlotStatus;
  note?: string | null;
  updated_at: string;
}

export interface SlotUpsert {
  date: string;
  note?: string | null;
}

/** Слот владельца из GET /availability/slots/me (реальный контракт бэкенда SlotOut). */
export interface OwnerSlot {
  id: number;
  start_time: string;
  end_time: string;
  status: "free" | "booked" | "off";
  /** Название занятого часа (видно только владельцу). */
  note?: string | null;
}

/** Свои слоты за период (владельца из токена): GET /availability/slots/me. */
export async function getMySlots(from_date: string, to_date: string): Promise<OwnerSlot[]> {
  const { data } = await api.get<OwnerSlot[]>("/availability/slots/me", {
    params: { from_date, to_date },
  });
  return data;
}

/** Создаёт или обновляет слот на дату (upsert): POST /availability/slots. */
export async function upsertSlot(payload: SlotUpsert): Promise<Slot> {
  const { data } = await api.post<Slot>("/availability/slots", payload);
  return data;
}

/** Удаляет слот на дату: DELETE /availability/slots/{date}. */
export async function deleteSlot(date: string): Promise<void> {
  await api.delete(`/availability/slots/${date}`);
}

// ---------------------------------------------------------------------------
// Продукты, график работы и исключения (специалист / площадка / фотограф)
// ---------------------------------------------------------------------------

export interface Product {
  id: number;
  name: string;
  duration_hours: number;
}

export interface ProductCreate {
  name: string;
  duration_hours: number;
}

/** Правило графика: день недели (0 = понедельник) и рабочие часы. */
export interface Schedule {
  day_of_week: number;
  start_hour: number;
  end_hour: number;
}

export interface ScheduleCreate {
  day_of_week: number;
  start_hour: number;
  end_hour: number;
}

/** Исключение в графике: конкретная дата (весь день или частично выходной). */
export interface Exception {
  date: string;
  is_full_day: boolean;
  /** Название выходных (например, «Экспедиция»). Может быть пустым. */
  note?: string | null;
}

export interface ExceptionCreate {
  date: string;
  is_full_day: boolean;
  /** Название выходных; сохраняется в БД бэкендом. */
  note?: string | null;
}

/** Продукты (услуги) пользователя: GET /availability/products/{user_id} (публично). */
export async function getProducts(userId: number): Promise<Product[]> {
  const { data } = await api.get<Product[]>(`/availability/products/${userId}`);
  return data;
}

/** Продукты (услуги) текущего пользователя: берём userId из токена. */
export async function getMyProducts(): Promise<Product[]> {
  const me = await getMe();
  return getProducts(me.id);
}

/** Создаёт продукт: POST /availability/products. */
export async function createProduct(payload: ProductCreate): Promise<Product> {
  const { data } = await api.post<Product>("/availability/products", payload);
  return data;
}

/** Результат сохранения графика: POST /availability/schedule. */
export interface ScheduleSaveResult {
  owner_id: number;
  saved: number;
  slots_created: number;
}

/** Перезаписывает график работы целиком: POST /availability/schedule. */
export async function setSchedule(payload: ScheduleCreate[]): Promise<ScheduleSaveResult> {
  const { data } = await api.post<ScheduleSaveResult>("/availability/schedule", payload);
  return data;
}

/** Приводит дату (Date | "YYYY-MM-DD" | ISO-строка) к виду "YYYY-MM-DD". */
export function toDateString(value: string | Date): string {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  return new Date(value).toISOString().split("T")[0];
}

/** Добавляет исключение (выходной): POST /availability/exceptions.
 *
 * Дата всегда отправляется как "YYYY-MM-DD" (требование бэкенда).
 */
export async function createException(payload: ExceptionCreate): Promise<Exception> {
  const body: ExceptionCreate = {
    date: toDateString(payload.date),
    is_full_day: payload.is_full_day,
    note: payload.note?.trim() || null,
  };
  const { data } = await api.post<Exception>("/availability/exceptions", body);
  return data;
}

/** Список выходных (исключений) текущего владельца: GET /availability/exceptions.
 *
 * Бэкенд отдаёт исключения от сегодняшней даты и позже (по возрастанию даты).
 * Каждое исключение содержит note — название выходных из БД.
 */
export async function getExceptions(): Promise<Exception[]> {
  const { data } = await api.get<Exception[]>("/availability/exceptions");
  return data;
}

/** Удаляет выходной (исключение) на дату: DELETE /availability/exceptions/{date}.
 *
 * Дата нормализуется к "YYYY-MM-DD" (требование бэкенда, ответ 204 No Content).
 */
export async function deleteException(date: string): Promise<void> {
  await api.delete(`/availability/exceptions/${toDateString(date)}`);
}

/** Тело POST /availability/slots/off — закрыть конкретный час для брони. */
export interface OffSlotCreate {
  date: string;
  hour: number;
  /** Название занятого часа (например, «Обед»). */
  note?: string | null;
}

/** Тело POST /availability/slots/off/bulk — закрыть пачку часов одной даты. */
export interface SlotsOffBulkCreate {
  date: string;
  hours: number[];
  /** Название применяется ко всем часам пачки. */
  note?: string | null;
  /** Если True — часы не закрываются, а удаляются (снять занятость). */
  delete?: boolean;
}

/** Слот календаря владельца (ответ POST /availability/slots/off). */
export interface OffSlotResult {
  id: number;
  start_time: string;
  end_time: string;
  status: "free" | "booked" | "off";
  note?: string | null;
}

/** Закрывает конкретный час для бронирования (status="off").
 *
 * Используется календарём (режим «Неделя»). Дата нормализуется к "YYYY-MM-DD",
 * note — название занятого часа (сохраняется на бэкенде).
 */
export async function closeSlot(payload: OffSlotCreate): Promise<OffSlotResult> {
  const body: OffSlotCreate = {
    date: toDateString(payload.date),
    hour: payload.hour,
    note: payload.note ?? null,
  };
  const { data } = await api.post<OffSlotResult>("/availability/slots/off", body);
  return data;
}

/** Закрывает несколько часов одной даты одним запросом: POST /availability/slots/off/bulk.
 *
 * Используется протяжкой (drag-and-drop) по сетке недели в календаре.
 */
export async function closeSlotsBulk(payload: SlotsOffBulkCreate): Promise<OffSlotResult[]> {
  const body: SlotsOffBulkCreate = {
    date: toDateString(payload.date),
    hours: payload.hours,
    note: payload.note ?? null,
    ...(payload.delete ? { delete: true } : {}),
  };
  const { data } = await api.post<OffSlotResult[]>("/availability/slots/off/bulk", body);
  return data;
}

/** Удаляет занятость (слоты) на пачку часов одной даты: POST /availability/slots/off/bulk.
 *
 * Протяжка по уже занятым часам в режиме «День» снимает занятость (delete=true).
 */
export async function deleteSlotsBulk(date: string, hours: number[]): Promise<void> {
  await closeSlotsBulk({ date, hours, delete: true });
}

/** Человекочитаемое сообщение об ошибке из ответа axios. */
export function extractError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const detail = err.response?.data?.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail[0]?.msg) return detail[0].msg as string;
    if (err.message) return err.message;
  }
  return "Не удалось выполнить запрос";
}
