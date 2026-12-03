import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  deleteSlot,
  extractError,
  getMySlots,
  Slot,
  SlotStatus,
  upsertSlot,
} from "../lib/api";

const STATUS_LABELS: Record<SlotStatus, string> = {
  free: "Свободен",
  busy: "Занят",
};

// Горизонт по умолчанию: сегодня .. +90 дней (совпадает с лимитом бэкенда).
function defaultRange(): { from: string; to: string } {
  const today = new Date();
  const to = new Date(today);
  to.setDate(to.getDate() + 90);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { from: iso(today), to: iso(to) };
}

/** Управление календарём занятости: слоты владельца (venue/specialist). */
export default function Availability() {
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);

  const loadSlots = useCallback(() => {
    const { from, to } = defaultRange();
    setLoading(true);
    getMySlots(from, to)
      .then(setSlots)
      .catch((err) => setError(extractError(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadSlots();
  }, [loadSlots]);

  async function onSave(e: FormEvent) {
    e.preventDefault();
    if (!date) {
      setError("Выберите дату");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      // Слоты всегда создаются как свободные (status задаёт бэкенд).
      await upsertSlot({ date, note: note.trim() || null });
      setDate("");
      setNote("");
      loadSlots();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(slot: Slot) {
    if (!window.confirm(`Удалить слот на ${slot.date}?`)) return;
    setError(null);
    try {
      await deleteSlot(slot.date);
      loadSlots();
    } catch (err) {
      setError(extractError(err));
    }
  }

  return (
    <section className="rounded-xl bg-white shadow p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-4">Календарь занятости</h2>

      <form onSubmit={onSave} className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-5">
        <input
          required
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="rounded border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Заметка (необязательно)"
          className="rounded border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-blue-600 text-white py-2 font-medium hover:bg-blue-700 disabled:opacity-50"
        >
          {busy ? "…" : "Сохранить слот"}
        </button>
      </form>

      {error && (
        <div className="mb-4 rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
      )}

      {loading ? (
        <p className="text-sm text-gray-500">Загрузка…</p>
      ) : slots.length === 0 ? (
        <p className="text-sm text-gray-500">Слотов пока нет</p>
      ) : (
        <ul className="space-y-2">
          {slots.map((s) => (
            <li
              key={s.id}
              className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
            >
              <div className="min-w-0">
                <p className="font-medium text-gray-900">{s.date}</p>
                <p className="text-xs text-gray-500">
                  <span
                    className={
                      s.status === "free" ? "text-green-700" : "text-red-700"
                    }
                  >
                    {STATUS_LABELS[s.status]}
                  </span>
                  {s.note ? ` · ${s.note}` : ""}
                </p>
              </div>
              <button
                title="Удалить слот"
                onClick={() => onDelete(s)}
                className="rounded px-2 py-1 text-lg hover:bg-gray-100 shrink-0"
              >
                🗑️
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
