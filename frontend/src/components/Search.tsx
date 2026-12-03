import { useState } from "react";
import { createBooking, extractError, FreeSlot, searchAvailability } from "../lib/api";

/** Поиск свободных площадок/специалистов на дату + подача заявки. */
export default function Search() {
  const [date, setDate] = useState("");
  const [results, setResults] = useState<FreeSlot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [bookingId, setBookingId] = useState<number | null>(null);

  async function onSearch() {
    if (!date) {
      setError("Выберите дату");
      return;
    }
    setError(null);
    setMessage(null);
    setResults(null);
    setLoading(true);
    try {
      const data = await searchAvailability(date);
      setResults(data);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setLoading(false);
    }
  }

  async function onBook(targetId: number) {
    setError(null);
    setMessage(null);
    setBookingId(targetId);
    try {
      await createBooking(targetId, date);
      setMessage(`Заявка к #${targetId} на ${date} отправлена`);
      // Слот зарезервирован — обновляем список.
      const data = await searchAvailability(date);
      setResults(data);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBookingId(null);
    }
  }

  return (
    <section className="rounded-xl bg-white shadow p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-4">Поиск свободных</h2>

      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="rounded border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          onClick={onSearch}
          disabled={!date || loading}
          className="rounded bg-blue-600 text-white px-4 py-2 font-medium hover:bg-blue-700 disabled:opacity-50"
        >
          {loading ? "Поиск…" : "Найти свободных"}
        </button>
      </div>

      {error && (
        <div className="mb-4 rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
      )}
      {message && (
        <div className="mb-4 rounded bg-green-50 text-green-800 text-sm px-3 py-2">
          {message}
        </div>
      )}

      {results !== null &&
        (results.length === 0 ? (
          <p className="text-sm text-gray-500">На эту дату свободных нет</p>
        ) : (
          <ul className="space-y-2">
            {results.map((r) => (
              <li
                key={r.target_id}
                className="flex items-center justify-between rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
              >
                <span className="text-gray-800">
                  {r.role === "venue" ? "Площадка" : "Специалист"} {r.name} #{r.target_id}
                </span>
                <button
                  onClick={() => onBook(r.target_id)}
                  disabled={bookingId === r.target_id}
                  className="rounded border border-blue-600 text-blue-600 px-3 py-1 text-sm hover:bg-blue-50 disabled:opacity-50"
                >
                  {bookingId === r.target_id ? "…" : "Забронировать"}
                </button>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
