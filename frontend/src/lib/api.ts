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
  role: "venue" | "specialist";
  name: string;
}

export interface Booking {
  id: number;
  photographer_id: number;
  target_id: number;
  date: string;
  status: "pending" | "confirmed" | "rejected" | "cancelled";
  created_at: string;
}

/** Ищет свободные цели (площадки/специалисты) на дату. */
export async function searchAvailability(date: string): Promise<FreeSlot[]> {
  const { data } = await api.get<FreeSlot[]>("/availability/search", { params: { date } });
  return data;
}

/** Создаёт заявку (резервирует слот) на дату к target. */
export async function createBooking(target_id: number, date: string): Promise<Booking> {
  const { data } = await api.post<Booking>("/bookings", { target_id, date });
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

/** Свои слоты за период (владельца из токена): GET /availability/slots/me. */
export async function getMySlots(from_date: string, to_date: string): Promise<Slot[]> {
  const { data } = await api.get<Slot[]>("/availability/slots/me", {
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
