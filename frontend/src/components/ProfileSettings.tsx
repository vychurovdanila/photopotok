import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";
import "dayjs/locale/ru";
import CalendarGrid, { type CalendarViewMode, localIso } from "./CalendarGrid";
import {
  closeSlotsBulk,
  createProduct,
  deleteSlotsBulk,
  extractError,
  getMySlots,
  getProducts,
  OwnerSlot,
  Product,
} from "../lib/api";

dayjs.locale("ru");

const inputClass =
  "rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900";

/** Все часы рабочего дня (08:00…22:00). «Занять весь день» закрывает их все. */
const ALL_HOURS = Array.from({ length: 15 }, (_, i) => 8 + i);

/** Список локальных дат YYYY-MM-DD, покрывающий выделенный диапазон дней (включительно). */
function daysInRange(start: Date, end: Date): string[] {
  const days: string[] = [];
  const lo = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const hi = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  const from = lo.getTime() <= hi.getTime() ? lo : hi;
  const to = lo.getTime() <= hi.getTime() ? hi : lo;
  // Защита от бесконечного цикла на некорректном диапазоне (не более 366 дней).
  const cursor = new Date(from);
  for (let i = 0; i < 366 && cursor.getTime() <= to.getTime(); i += 1) {
    days.push(localIso(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

/** Запрос на закрытие часов (слоты status="off"), ожидающий ввода названия. */
interface PendingHoursRequest {
  /** Дата в формате YYYY-MM-DD, к которой относятся часы. */
  date: string;
  /** Список часов (номера, например 8 для 08:00), покрывающих выделение. */
  hours: number[];
}

/** Запрос «занять весь день» (протяжка по дням в режиме «Месяц»), ожидающий
 * ввода названия. Закрываются все часы 08:00…22:00 каждого выбранного дня. */
interface PendingFullDayRequest {
  /** Упорядоченный список дат YYYY-MM-DD, покрывающих выделение. */
  days: string[];
}

interface Props {
  userId: number;
}

/**
 * Настройки специалиста/площадки/фотографа:
 * продукты (услуги) и календарь (собственный CalendarGrid).
 *
 * Режим «Месяц»: протяжка по дням закрывает все часы выбранных дней
 *   (занять весь день — слоты status="off" на 08:00…22:00).
 * Режим «День»: протяжка по часам закрывает выбранные часы (status="off").
 */
export default function ProfileSettings({ userId }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // --- Продукты -------------------------------------------------------------
  const [products, setProducts] = useState<Product[]>([]);
  const [productName, setProductName] = useState("");
  const [duration, setDuration] = useState("1");
  const [productsBusy, setProductsBusy] = useState(false);

  // --- Календарь (собственный CalendarGrid) --------------------------------
  /** Дата, вокруг которой строится текущий месяц / день. */
  const [cursorDate, setCursorDate] = useState(() => new Date());
  /** Режим отображения календаря: «Месяц» или «День». */
  const [viewMode, setViewMode] = useState<CalendarViewMode>("month");
  const [calendarBusy, setCalendarBusy] = useState(false);
  /** Запрос «занять весь день» диапазоном (модальное окно «Название»). */
  const [pendingFullDay, setPendingFullDay] = useState<PendingFullDayRequest | null>(null);
  /** Черновик названия для «занять весь день». */
  const [fullDayNote, setFullDayNote] = useState("");
  /** Запрос на закрытие часов диапазоном (модальное окно «Название»). */
  const [pendingHours, setPendingHours] = useState<PendingHoursRequest | null>(null);
  /** Черновик названия занятого времени. */
  const [hoursNote, setHoursNote] = useState("");
  /** Занятые слоты владельца (status="off"/"booked") — для занятости часов. */
  const [slots, setSlots] = useState<OwnerSlot[]>([]);

  const loadProducts = useCallback(async () => {
    try {
      const list = await getProducts(userId);
      setProducts(list);
      return list;
    } catch (err) {
      setError(extractError(err));
      return [];
    }
  }, [userId]);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  /** Загружает занятые слоты для календаря.
   *
   * Запрашиваем строго текущий месяц (cursorDate), но с гарантированной
   * обрезкой диапазона до 90 дней — бэкенд отклоняет диапазоны > 90 дней.
   * Обрезка безопасна для любого месяца, включая февраль високосного года.
   * Единый источник правды — бэкенд.
   */
  const loadCalendar = useCallback(() => {
    const fromDate = dayjs(cursorDate).startOf("month");
    const toDate = dayjs(cursorDate).endOf("month");
    // Проверка: если разница > 90 дней, обрезаем toDate.
    const daysDiff = toDate.diff(fromDate, "days");
    const safeToDate = daysDiff > 90 ? fromDate.add(90, "days") : toDate;
    const fromStr = fromDate.format("YYYY-MM-DD");
    const toStr = safeToDate.format("YYYY-MM-DD");
    return getMySlots(fromStr, toStr)
      .then((slotsList) => {
        setSlots(slotsList);
      })
      .catch((err) => setError(extractError(err)));
  }, [cursorDate]);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  /** Занятые часы: дата (YYYY-MM-DD) → (час → название активности).
   * Учитываем только реальную занятость (status "off"/"booked") —
   * статус "free" занятостью не является. start_time приходит в UTC,
   * dayjs переводит его в локальную дату и час. note — название активности
   * (может быть null). Используется и в режиме «Месяц» (полоски), и в «День».
   */
  const busyHours = useMemo<Map<string, Map<number, string | null>>>(() => {
    const map = new Map<string, Map<number, string | null>>();
    for (const slot of slots) {
      if (slot.status !== "off" && slot.status !== "booked") continue;
      const start = dayjs(slot.start_time);
      if (!start.isValid()) continue;
      const date = start.format("YYYY-MM-DD");
      const hour = start.hour();
      const byHour = map.get(date) ?? new Map<number, string | null>();
      byHour.set(hour, slot.note?.trim() || null);
      map.set(date, byHour);
    }
    return map;
  }, [slots]);

  /** Протяжка по дням календаря (режим «Месяц») → «занять весь день».
   *
   * Закрываем все часы 08:00…22:00 для каждого выбранного дня через bulk-эндпоинт
   * (closeSlotsBulk) — отдельных «выходных» больше нет. Перед сохранением
   * спрашиваем название активности в модальном окне.
   */
  function onSelectRange(start: Date, end: Date) {
    resetMessages();
    const days = daysInRange(start, end);
    if (days.length === 0) return;
    // Если все выделенные дни уже заняты целиком (есть слоты на всех часах
    // 08:00…22:00) — протяжка по ним снимает занятость (удаление), без модалки.
    const allBusy = days.every((d) => (busyHours.get(d)?.size ?? 0) >= ALL_HOURS.length);
    if (allBusy) {
      void deleteFullDays(days);
      return;
    }
    setFullDayNote("");
    setPendingFullDay({ days });
  }

  /** Снимает занятость «весь день» с перечисленных дней (протяжка по занятым дням).
   *
   * Для каждого дня удаляются слоты всех часов 08:00…22:00 (delete=true).
   * Забронированные часы бэкенд не удаляет (чужая бронь неприкосновенна).
   */
  async function deleteFullDays(days: string[]) {
    setCalendarBusy(true);
    resetMessages();
    try {
      await Promise.all(days.map((d) => deleteSlotsBulk(d, ALL_HOURS)));
      // Перезагружаем календарь: единый источник правды — бэкенд.
      await loadCalendar();
      setMessage(
        days.length === 1
          ? `День ${days[0]} освобождён`
          : `Освобождено дней: ${days.length}`,
      );
    } catch (err) {
      setError(extractError(err));
    } finally {
      setCalendarBusy(false);
    }
  }

  /** Сохраняет «занят весь день» из модального окна (диапазон дней + название).
   *
   * Для каждого дня закрываются все часы 08:00…22:00 (closeSlotsBulk, батч на
   * день). Название (note) применяется ко всем часам. Состояние обновляется из
   * ответов бэкенда (единый источник правды).
   */
  async function savePendingFullDay(e?: FormEvent) {
    e?.preventDefault();
    if (!pendingFullDay) return;
    const { days } = pendingFullDay;
    const note = fullDayNote.trim();
    setCalendarBusy(true);
    resetMessages();
    try {
      // Bulk-эндпоинт принимает все часы одной даты — закрываем дни параллельно.
      await Promise.all(
        days.map((d) => closeSlotsBulk({ date: d, hours: ALL_HOURS, note: note || undefined })),
      );
      // Перезагружаем календарь: единый источник правды — бэкенд.
      await loadCalendar();
      setPendingFullDay(null);
      setFullDayNote("");
      setMessage(
        days.length === 1
          ? `День ${days[0]} занят целиком${note ? `: ${note}` : ""}`
          : `Дней занято целиком: ${days.length}${note ? ` — ${note}` : ""}`,
      );
    } catch (err) {
      setError(extractError(err));
    } finally {
      setCalendarBusy(false);
    }
  }

  /** Переключение режима календаря.
   *
   * Режим «День»: клик по дню в месяце открывает почасовую сетку (дата
   * запоминается в cursorDate). Режим «Месяц»: клик по заголовку-дате
   * возвращает к месячной сетке.
   */
  function onViewChange(mode: CalendarViewMode, date?: Date) {
    resetMessages();
    if (mode === "day" && date) {
      setCursorDate(date);
    }
    setViewMode(mode);
  }

  /** Выделение часов в режиме «День» (протяжка) → открывает модалку «Название».
   *
   * startHour/endHour — номера часов (порядок не важен). Диапазон строится по
   * непрерывному списку часов 08:00…22:00. Сами слоты создаются при сохранении
   * (closeSlotsBulk), чтобы состояние шло из бэкенда.
   */
  function onSelectHours(startHour: number, endHour: number) {
    resetMessages();
    const lo = Math.min(startHour, endHour);
    const hi = Math.max(startHour, endHour);
    const hours: number[] = [];
    for (let h = lo; h <= hi; h += 1) hours.push(h);
    if (hours.length === 0) return;
    const date = localIso(cursorDate);
    // Если все выделенные часы уже заняты — протяжка снимает занятость (удаление).
    const dayBusy = busyHours.get(date);
    const allBusy = hours.every((h) => dayBusy?.has(h) ?? false);
    if (allBusy) {
      void deleteHours(date, hours);
      return;
    }
    setHoursNote("");
    setPendingHours({ date, hours });
  }

  /** Снимает занятость с выделенных часов (протяжка по занятым часам в режиме «День»).
   *
   * Удаляет слоты этих часов (delete=true). Забронированные часы бэкенд не трогает.
   */
  async function deleteHours(date: string, hours: number[]) {
    setCalendarBusy(true);
    resetMessages();
    try {
      await deleteSlotsBulk(date, hours);
      // Перезагружаем календарь: единый источник правды — бэкенд.
      await loadCalendar();
      const first = String(hours[0]).padStart(2, "0");
      const last = String(hours[hours.length - 1]).padStart(2, "0");
      setMessage(
        hours.length === 1
          ? `Час ${first}:00 освобождён`
          : `Часы ${first}:00–${last}:00 освобождены (${hours.length})`,
      );
    } catch (err) {
      setError(extractError(err));
    } finally {
      setCalendarBusy(false);
    }
  }

  /** Сохраняет закрытые часы из модального окна (диапазон часов + название). */
  async function savePendingHours(e?: FormEvent) {
    e?.preventDefault();
    if (!pendingHours) return;
    const { date, hours } = pendingHours;
    const note = hoursNote.trim();
    setCalendarBusy(true);
    resetMessages();
    try {
      // Bulk-эндпоинт закрывает все часы одной даты одним запросом (status="off").
      await closeSlotsBulk({ date, hours, note: note || undefined });
      // Перезагружаем календарь: единый источник правды — бэкенд.
      await loadCalendar();
      setPendingHours(null);
      setHoursNote("");
      const first = String(hours[0]).padStart(2, "0");
      const last = String(hours[hours.length - 1]).padStart(2, "0");
      setMessage(
        hours.length === 1
          ? `Час ${first}:00 закрыт${note ? `: ${note}` : ""}`
          : `Часы ${first}:00–${last}:00 закрыты (${hours.length})${note ? ` — ${note}` : ""}`,
      );
    } catch (err) {
      setError(extractError(err));
    } finally {
      setCalendarBusy(false);
    }
  }

  /** Отменяет ввод названия занятого времени. */
  function cancelPendingHours() {
    setPendingHours(null);
    setHoursNote("");
  }

  /** Отменяет ввод названия для «занять весь день». */
  function cancelPendingFullDay() {
    setPendingFullDay(null);
    setFullDayNote("");
  }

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
    // Длительность продукта — только целые часы (1, 2, 3…), дробные запрещены.
    if (!Number.isInteger(hours)) {
      setError("Длительность должна быть целым числом часов");
      return;
    }
    setProductsBusy(true);
    try {
      await createProduct({ name: productName.trim(), duration_hours: Math.round(hours) });
      setProductName("");
      setDuration("1");
      // Перезагружаем список продуктов, чтобы созданный сразу появился в UI.
      await loadProducts();
      setMessage(`Продукт «${productName.trim()}» добавлен`);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setProductsBusy(false);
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
            min={1}
            step={1}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            placeholder="Часы"
            className={inputClass}
          />
          <button
            type="submit"
            disabled={productsBusy}
            className="rounded bg-gray-900 text-white py-2 font-medium hover:bg-black disabled:opacity-50"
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

      {/* Календарь (собственный CalendarGrid): протяжка по дням/часам закрывает время */}
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm p-6">
        <p className="text-sm text-gray-500 mb-4">
          Протяните мышью по дням (или кликните) — откроется окно с названием, и выбранные дни
          станут занятыми целиком. В режиме «День» протяжка по часам закрывает отдельные часы.
        </p>

        <CalendarGrid
          value={cursorDate}
          onNavigate={setCursorDate}
          busyHours={busyHours}
          onSelectRange={onSelectRange}
          viewMode={viewMode}
          onViewChange={onViewChange}
          onSelectHours={onSelectHours}
        />

        {calendarBusy && <p className="text-xs text-gray-500 mt-2">Сохранение…</p>}

        <div className="flex flex-wrap items-center gap-4 mt-4 text-xs text-gray-600">
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded-full bg-gray-300 border border-gray-200" />
            занятый час
          </span>
          <span className="flex items-center gap-1">
            <span
              className="inline-flex h-4 w-2 flex-col justify-between"
              aria-hidden="true"
            >
              {[0, 1, 2].map((i) => (
                <span key={i} className="block h-[2px] w-full rounded-full bg-gray-300" />
              ))}
            </span>
            полоски занятости (режим «Месяц»)
          </span>
        </div>
      </section>

      {/* Модальное окно: название на весь день (протяжка по дням в режиме «Месяц») */}
      {pendingFullDay && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={savePendingFullDay}
            className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl space-y-4"
          >
            <h3 className="text-lg font-semibold text-gray-900">Название (весь день)</h3>
            <p className="text-sm text-gray-600">
              {pendingFullDay.days.length === 1
                ? `Дата: ${pendingFullDay.days[0]}`
                : `Даты (${pendingFullDay.days.length}): ${pendingFullDay.days.join(", ")}`}
            </p>
            <input
              autoFocus
              value={fullDayNote}
              onChange={(e) => setFullDayNote(e.target.value)}
              placeholder="Например, Экспедиция"
              maxLength={500}
              className={`${inputClass} w-full`}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelPendingFullDay}
                className="rounded border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={calendarBusy}
                className="rounded bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
              >
                {calendarBusy ? "Сохранение…" : "Сохранить"}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Модальное окно: название занятого времени (протяжка по часам в режиме «День») */}
      {pendingHours && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={savePendingHours}
            className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl space-y-4"
          >
            <h3 className="text-lg font-semibold text-gray-900">Название занятого времени</h3>
            <p className="text-sm text-gray-600">
              {pendingHours.hours.length === 1
                ? `Дата: ${pendingHours.date}, час ${String(pendingHours.hours[0]).padStart(2, "0")}:00`
                : `Дата: ${pendingHours.date}, часы ${String(pendingHours.hours[0]).padStart(2, "0")}:00–${String(pendingHours.hours[pendingHours.hours.length - 1]).padStart(2, "0")}:00 (${pendingHours.hours.length})`}
            </p>
            <input
              autoFocus
              value={hoursNote}
              onChange={(e) => setHoursNote(e.target.value)}
              placeholder="Например, Обед"
              maxLength={500}
              className={`${inputClass} w-full`}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelPendingHours}
                className="rounded border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={calendarBusy}
                className="rounded bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
              >
                {calendarBusy ? "Сохранение…" : "Сохранить"}
              </button>
            </div>
          </form>
        </div>
      )}


    </div>
  );
}
