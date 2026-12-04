import { useCallback, useEffect, useState } from "react";
import {
  Booking,
  confirmBooking,
  extractError,
  getIncomingBookings,
  rejectBooking,
} from "../lib/api";

const STATUS_LABELS: Record<Booking["status"], string> = {
  pending: "Ожидает",
  confirmed: "Подтверждена",
  rejected: "Отклонена",
  cancelled: "Отменена",
};

/** Человекочитаемая дата/время из ISO-строки. */
function formatStartTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ru-RU");
}

/**
 * Входящие заявки к специалисту/площадке.
 * Список ожидающих заявок с возможностью подтвердить или отклонить.
 */
export default function Inbox() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(() => {
    getIncomingBookings()
      .then(setBookings)
      .catch((err) => setError(extractError(err)));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function onConfirm(id: number) {
    setError(null);
    setBusyId(id);
    try {
      await confirmBooking(id);
      load();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBusyId(null);
    }
  }

  async function onReject(id: number) {
    setError(null);
    setBusyId(id);
    try {
      await rejectBooking(id);
      load();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-xl bg-white shadow p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-4">Входящие заявки</h2>

      {error && (
        <div className="mb-4 rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
      )}

      {bookings.length === 0 ? (
        <p className="text-sm text-gray-500">Нет входящих заявок</p>
      ) : (
        <ul className="space-y-3">
          {bookings.map((b) => (
            <li
              key={b.id}
              className="flex items-start justify-between gap-3 rounded-lg bg-gray-50 border border-gray-200 p-4"
            >
              <div className="min-w-0">
                <p className="font-medium text-gray-900">
                  #{b.id} · {formatStartTime(b.start_time)} · {b.duration_hours} ч.
                </p>
                <p className="text-xs text-gray-500 mt-1">{STATUS_LABELS[b.status]}</p>
              </div>

              {b.status === "pending" && (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => onConfirm(b.id)}
                    disabled={busyId === b.id}
                    className="rounded bg-green-600 text-white px-3 py-1.5 text-sm font-medium hover:bg-green-700 disabled:opacity-50"
                  >
                    Подтвердить
                  </button>
                  <button
                    onClick={() => onReject(b.id)}
                    disabled={busyId === b.id}
                    className="rounded border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    Отклонить
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
