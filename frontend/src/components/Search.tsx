import { useCallback, useEffect, useState } from "react";
import {
  Booking,
  cancelBooking,
  createBooking,
  extractError,
  FreeSlot,
  getMyBookings,
  getMyProducts,
  Product,
  searchFree,
} from "../lib/api";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** Поиск свободных площадок/специалистов под свой продукт + бронирование. */
export default function Search() {
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState<number | "">("");
  const [date, setDate] = useState("");
  const [startHour, setStartHour] = useState(0);
  const [durationMode, setDurationMode] = useState<"product" | "manual">("product");
  const [manualDuration, setManualDuration] = useState("3");
  const [results, setResults] = useState<FreeSlot[] | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [bookingId, setBookingId] = useState<number | null>(null);

  const selectedProduct = products.find((p) => p.id === productId) ?? null;

  /** Длительность для текущего режима: из продукта или введённая вручную. */
  function resolveDuration(): number | null {
    if (durationMode === "manual") {
      const value = Number(manualDuration);
      return Number.isFinite(value) && value > 0 ? value : null;
    }
    return selectedProduct ? selectedProduct.duration_hours : null;
  }

  // Кнопка «Найти» активна, если выбрана дата И (выбран продукт ИЛИ введена
  // своя длительность > 0). В режиме «Своя длительность» продукт не обязателен.
  const manualDurationValue = Number(manualDuration);
  const hasManualDuration =
    durationMode === "manual" && Number.isFinite(manualDurationValue) && manualDurationValue > 0;
  const canSearch = Boolean(date) && (durationMode === "manual" ? hasManualDuration : productId !== "");


  const loadBookings = useCallback(() => {
    getMyBookings()
      .then(setBookings)
      .catch((err) => setError(extractError(err)));
  }, []);

  /** Загружает продукты пользователя. Вызывается при монтировании и при
   * фокусе на списке — чтобы продукт, созданный в «Мои продукты» (соседняя
   * панель Dashboard), сразу появился в выпадающем списке.
   */
  const loadProducts = useCallback(() => {
    getMyProducts()
      .then((list) => {
        setProducts(list);
        // Если текущий выбор недействителен — выбираем первый продукт.
        setProductId((prev) => {
          if (prev !== "" && list.some((p) => p.id === prev)) return prev;
          return list.length > 0 ? list[0].id : "";
        });
      })
      .catch((err) => setError(extractError(err)));
  }, []);

  useEffect(() => {
    loadProducts();
    loadBookings();
  }, [loadProducts, loadBookings]);

  async function onSearch() {
    if (!date) {
      setError("Выберите дату");
      return;
    }
    const duration = resolveDuration();
    if (duration === null) {
      setError(
        durationMode === "manual"
          ? "Укажите корректную длительность (часы)"
          : "Выберите продукт",
      );
      return;
    }
    // В режиме «Своя длительность» продукт не обязателен: ищем по ручной
    // длительности среди всех свободных. В режиме «По продукту» — продукт нужен.
    if (durationMode === "product" && productId === "") {
      setError("Выберите продукт");
      return;
    }
    setError(null);
    setMessage(null);
    setResults(null);
    setLoading(true);
    try {
      const data = await searchFree(
        date,
        startHour,
        productId !== "" ? productId : undefined,
        durationMode === "manual" ? duration : undefined,
      );
      setResults(data);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setLoading(false);
    }
  }

  async function onBook(targetId: number) {
    if (productId === "" || !selectedProduct) {
      setError("Выберите продукт");
      return;
    }
    const duration = resolveDuration();
    if (duration === null) {
      setError("Укажите корректную длительность (часы)");
      return;
    }
    setError(null);
    setMessage(null);
    setBookingId(targetId);
    try {
      await createBooking({
        target_id: targetId,
        product_id: productId,
        start_time: `${date}T${String(startHour).padStart(2, "0")}:00:00`,
        duration_hours: duration,
      });
      setMessage(`Заявка к #${targetId} на ${date} ${startHour}:00 отправлена`);
      // Слот зарезервирован — обновляем список результатов и брони.
      const data = await searchFree(
        date,
        startHour,
        productId,
        durationMode === "manual" ? duration : undefined,
      );
      setResults(data);
      loadBookings();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBookingId(null);
    }
  }

  async function onCancel(id: number) {
    setError(null);
    setMessage(null);
    try {
      await cancelBooking(id);
      setMessage(`Заявка #${id} отменена`);
      loadBookings();
    } catch (err) {
      setError(extractError(err));
    }
  }

  return (
    <section className="rounded-xl border border-gray-200 bg-white shadow-sm p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-4">Поиск свободных</h2>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
        <label className="flex flex-col gap-1 text-sm text-gray-700">
          Мой продукт
          <select
            value={productId}
            onChange={(e) => setProductId(e.target.value ? Number(e.target.value) : "")}
            onFocus={loadProducts}
            className="rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900"
          >
            <option value="">— выберите —</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.duration_hours} ч)
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm text-gray-700">
          Дата
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm text-gray-700">
          Начало
          <select
            value={startHour}
            onChange={(e) => setStartHour(Number(e.target.value))}
            className="rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900"
          >
            {HOURS.map((h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4 mb-4">
        <span className="text-sm text-gray-700">Длительность:</span>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input
            type="radio"
            name="duration-mode"
            checked={durationMode === "product"}
            onChange={() => setDurationMode("product")}
          />
          По продукту
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input
            type="radio"
            name="duration-mode"
            checked={durationMode === "manual"}
            onChange={() => setDurationMode("manual")}
          />
          Своя длительность
        </label>
        {durationMode === "manual" && (
          <label className="flex items-center gap-2 text-sm text-gray-700">
            Часы
            <input
              type="number"
              min={0.5}
              step={0.5}
              value={manualDuration}
              onChange={(e) => setManualDuration(e.target.value)}
              className="w-24 rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900"
            />
          </label>
        )}
      </div>

      <button
        onClick={onSearch}
        disabled={!canSearch || loading}
        className="rounded bg-gray-900 text-white px-4 py-2 font-medium hover:bg-black disabled:opacity-50 mb-5"
      >
        {loading ? "Поиск…" : "Найти"}
      </button>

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
          <p className="text-sm text-gray-500 mb-6">На это время свободных нет</p>
        ) : (
          <ul className="space-y-2 mb-6">
            {results.map((r) => (
              <li
                key={r.target_id}
                className="flex items-center justify-between rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
              >
                <span className="text-gray-800">
                  {r.role === "venue" ? "Площадка" : r.role === "photographer" ? "Фотограф" : "Специалист"} {r.name} #{r.target_id}
                </span>
                <button
                  onClick={() => onBook(r.target_id)}
                  disabled={bookingId === r.target_id}
                  className="rounded border border-gray-900 text-gray-900 px-3 py-1 text-sm hover:bg-gray-100 disabled:opacity-50"
                >
                  {bookingId === r.target_id ? "…" : "Забронировать"}
                </button>
              </li>
            ))}
          </ul>
        ))}

      <h3 className="text-md font-semibold text-gray-900 mb-3">Мои брони</h3>
      {bookings.length === 0 ? (
        <p className="text-sm text-gray-500">Броней пока нет</p>
      ) : (
        <ul className="space-y-2">
          {bookings.map((b) => (
            <li
              key={b.id}
              className="flex items-center justify-between rounded-lg bg-gray-50 border border-gray-200 px-4 py-2"
            >
              <span className="text-gray-800 text-sm">
                #{b.id} · цель #{b.target_id} · {b.start_time} · {b.status}
              </span>
              {(b.status === "pending" || b.status === "confirmed") && (
                <button
                  onClick={() => onCancel(b.id)}
                  className="rounded border border-gray-300 text-gray-700 px-3 py-1 text-sm hover:bg-gray-100"
                >
                  Отменить
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
