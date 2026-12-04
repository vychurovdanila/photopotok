import { FormEvent, useCallback, useEffect, useState } from "react";
import {
  createException,
  createProduct,
  extractError,
  generateSlots,
  getProducts,
  Product,
  ScheduleCreate,
  setSchedule,
} from "../lib/api";

const DAY_LABELS = [
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
  "Воскресенье",
];

/** Часы 0..23 для селектов графика. */
const HOURS = Array.from({ length: 24 }, (_, h) => h);

const inputClass =
  "rounded border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500";

interface Props {
  userId: number;
}

/**
 * Настройки специалиста/площадки/фотографа:
 * продукты (услуги), недельный график и исключения (выходные),
 * а также генерация слотов по этим правилам.
 */
export default function ProfileSettings({ userId }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // --- Продукты -------------------------------------------------------------
  const [products, setProducts] = useState<Product[]>([]);
  const [productName, setProductName] = useState("");
  const [duration, setDuration] = useState("1");
  const [productsBusy, setProductsBusy] = useState(false);

  // --- График ---------------------------------------------------------------
  const [schedule, setScheduleRules] = useState<ScheduleCreate[]>([]);
  const [dayOfWeek, setDayOfWeek] = useState(0);
  const [startHour, setStartHour] = useState(9);
  const [endHour, setEndHour] = useState(18);
  const [scheduleBusy, setScheduleBusy] = useState(false);

  // --- Исключения -----------------------------------------------------------
  const [exceptionDate, setExceptionDate] = useState("");
  const [isFullDay, setIsFullDay] = useState(true);
  const [exceptions, setExceptions] = useState<{ date: string; is_full_day: boolean }[]>([]);
  const [exceptionsBusy, setExceptionsBusy] = useState(false);

  // --- Генерация слотов -----------------------------------------------------
  const [generateBusy, setGenerateBusy] = useState(false);

  const loadProducts = useCallback(() => {
    getProducts(userId)
      .then(setProducts)
      .catch((err) => setError(extractError(err)));
  }, [userId]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  function resetMessages() {
    setError(null);
    setMessage(null);
  }

  // Добавление продукта.
  async function onAddProduct(e: FormEvent) {
    e.preventDefault();
    resetMessages();
    const hours = Number(duration);
    if (!productName.trim()) {
      setError("Укажите название продукта");
      return;
    }
    if (!Number.isFinite(hours) || hours <= 0) {
      setError("Длительность должна быть больше 0 часов");
      return;
    }
    setProductsBusy(true);
    try {
      await createProduct({ name: productName.trim(), duration_hours: hours });
      setProductName("");
      setDuration("1");
      loadProducts();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setProductsBusy(false);
    }
  }

  // Добавление правила графика в локальный список.
  function onAddScheduleRule(e: FormEvent) {
    e.preventDefault();
    resetMessages();
    if (endHour <= startHour) {
      setError("Конец рабочего дня должен быть позже начала");
      return;
    }
    if (schedule.some((r) => r.day_of_week === dayOfWeek)) {
      setError("Для этого дня правило уже добавлено — удалите старое");
      return;
    }
    setScheduleRules((prev) =>
      [...prev, { day_of_week: dayOfWeek, start_hour: startHour, end_hour: endHour }].sort(
        (a, b) => a.day_of_week - b.day_of_week,
      ),
    );
  }

  function removeScheduleRule(day: number) {
    setScheduleRules((prev) => prev.filter((r) => r.day_of_week !== day));
  }

  // Сохранение всего графика на бэкенд.
  async function onSaveSchedule() {
    resetMessages();
    if (schedule.length === 0) {
      setError("Добавьте хотя бы один рабочий день");
      return;
    }
    setScheduleBusy(true);
    try {
      const saved = await setSchedule(schedule);
      setScheduleRules(saved.map((r) => ({
          day_of_week: r.day_of_week,
          start_hour: r.start_hour,
          end_hour: r.end_hour,
        })),
      );
      setMessage("График сохранён");
    } catch (err) {
      setError(extractError(err));
    } finally {
      setScheduleBusy(false);
    }
  }

  // Добавление выходного дня.
  async function onAddException(e: FormEvent) {
    e.preventDefault();
    resetMessages();
    if (!exceptionDate) {
      setError("Выберите дату");
      return;
    }
    setExceptionsBusy(true);
    try {
      await createException({ date: exceptionDate, is_full_day: isFullDay });
      setExceptions((prev) => [...prev, { date: exceptionDate, is_full_day: isFullDay }]);
      setExceptionDate("");
      setMessage("Выходной добавлен");
    } catch (err) {
      setError(extractError(err));
    } finally {
      setExceptionsBusy(false);
    }
  }

  // Генерация слотов по текущим правилам.
  async function onGenerate() {
    resetMessages();
    setGenerateBusy(true);
    try {
      await generateSlots();
      setMessage("Слоты сгенерированы");
    } catch (err) {
      setError(extractError(err));
    } finally {
      setGenerateBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded bg-red-50 text-red-700 text-sm px-3 py-2">{error}</div>
      )}
      {message && (
        <div className="rounded bg-green-50 text-green-700 text-sm px-3 py-2">{message}</div>
      )}

      {/* Мои продукты */}
      <section className="rounded-xl bg-white shadow p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Мои продукты</h2>

        <form onSubmit={onAddProduct} className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
          <input
            required
            value={productName}
            onChange={(e) => setProductName(e.target.value)}
            placeholder="Название (например, Фотосессия)"
            className={inputClass}
          />
          <input
            required
            type="number"
            min={0.5}
            step={0.5}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            placeholder="Часы"
            className={inputClass}
          />
          <button
            type="submit"
            disabled={productsBusy}
            className="rounded bg-blue-600 text-white py-2 font-medium hover:bg-blue-700 disabled:opacity-50"
          >
            {productsBusy ? "…" : "Добавить продукт"}
          </button>
        </form>

        {products.length === 0 ? (
          <p className="text-sm text-gray-500">Продуктов пока нет</p>
        ) : (
          <ul className="space-y-2">
            {products.map((p) => (
              <li
                key={p.id}
                className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
              >
                <span className="font-medium text-gray-900">{p.name}</span>
                <span className="text-sm text-gray-600">{p.duration_hours} ч</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* График работы */}
      <section className="rounded-xl bg-white shadow p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">График работы</h2>

        <form onSubmit={onAddScheduleRule} className="grid grid-cols-1 sm:grid-cols-4 gap-3 mb-5">
          <select
            value={dayOfWeek}
            onChange={(e) => setDayOfWeek(Number(e.target.value))}
            className={inputClass}
          >
            {DAY_LABELS.map((label, idx) => (
              <option key={idx} value={idx}>
                {label}
              </option>
            ))}
          </select>
          <select
            value={startHour}
            onChange={(e) => setStartHour(Number(e.target.value))}
            className={inputClass}
          >
            {HOURS.map((h) => (
              <option key={h} value={h}>
                с {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
          <select
            value={endHour}
            onChange={(e) => setEndHour(Number(e.target.value))}
            className={inputClass}
          >
            {HOURS.map((h) => (
              <option key={h} value={h}>
                до {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
          <button
            type="submit"
            className="rounded border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50"
          >
            Добавить день
          </button>
        </form>

        {schedule.length === 0 ? (
          <p className="text-sm text-gray-500">Правил графика нет</p>
        ) : (
          <ul className="space-y-2 mb-5">
            {schedule.map((r) => (
              <li
                key={r.day_of_week}
                className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
              >
                <span className="font-medium text-gray-900">
                  {DAY_LABELS[r.day_of_week] ?? r.day_of_week}
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-sm text-gray-600">
                    {String(r.start_hour).padStart(2, "0")}:00 —{" "}
                    {String(r.end_hour).padStart(2, "0")}:00
                  </span>
                  <button
                    title="Удалить день"
                    onClick={() => removeScheduleRule(r.day_of_week)}
                    className="rounded px-2 py-1 text-lg hover:bg-gray-100 shrink-0"
                  >
                    🗑️
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <button
          onClick={onSaveSchedule}
          disabled={scheduleBusy}
          className="rounded bg-blue-600 text-white px-4 py-2 font-medium hover:bg-blue-700 disabled:opacity-50"
        >
          {scheduleBusy ? "…" : "Сохранить график"}
        </button>
      </section>
      {/* Исключения (Выходные) */}
      <section className="rounded-xl bg-white shadow p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Исключения (Выходные)</h2>

        <form onSubmit={onAddException} className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
          <input
            required
            type="date"
            value={exceptionDate}
            onChange={(e) => setExceptionDate(e.target.value)}
            className={inputClass}
          />
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={isFullDay}
              onChange={(e) => setIsFullDay(e.target.checked)}
              className="h-4 w-4"
            />
            Весь день
          </label>
          <button
            type="submit"
            disabled={exceptionsBusy}
            className="rounded bg-blue-600 text-white py-2 font-medium hover:bg-blue-700 disabled:opacity-50"
          >
            {exceptionsBusy ? "…" : "Добавить выходной"}
          </button>
        </form>

        {exceptions.length === 0 ? (
          <p className="text-sm text-gray-500">Выходных пока нет</p>
        ) : (
          <ul className="space-y-2">
            {exceptions.map((x) => (
              <li
                key={x.date}
                className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
              >
                <span className="font-medium text-gray-900">{x.date}</span>
                <span className="text-sm text-gray-600">
                  {x.is_full_day ? "Весь день" : "Частично"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Генерация слотов */}
      <section className="rounded-xl bg-white shadow p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-2">Слоты</h2>
        <p className="text-sm text-gray-600 mb-4">
          Слоты формируются из ваших продуктов и графика с учётом выходных.
        </p>
        <button
          onClick={onGenerate}
          disabled={generateBusy}
          className="rounded bg-green-600 text-white px-4 py-2 font-medium hover:bg-green-700 disabled:opacity-50"
        >
          {generateBusy ? "…" : "Сгенерировать слоты"}
        </button>
      </section>
    </div>
  );
}
