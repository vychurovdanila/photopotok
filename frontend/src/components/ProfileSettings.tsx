import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";
import "dayjs/locale/ru";
import CalendarGrid, { type CalendarViewMode, BusyDay, localIso } from "./CalendarGrid";
import {
  closeSlot,
  createException,
  createProduct,
  deleteException,
  Exception,
  extractError,
  getExceptions,
  getProducts,
  Product,
} from "../lib/api";

dayjs.locale("ru");

const inputClass =
  "rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900";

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

/** Запрос на создание выходных (весь день), ожидающий ввода названия. */
interface PendingHolidayRequest {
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
 * Режим «Месяц»: клик по дню создаёт выходной на весь день (исключение).
 * Режим «Неделя»: клик по часу закрывает его для бронирования (слот status="off").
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
  /** Выходные (исключения). Любой выходной = весь день. note хранится в БД. */
  const [exceptions, setExceptions] = useState<Exception[]>([]);
  const [calendarBusy, setCalendarBusy] = useState(false);
  /** Запрос на создание выходных диапазоном (модальное окно «Название»). */
  const [pendingHoliday, setPendingHoliday] = useState<PendingHolidayRequest | null>(null);
  /** Черновик названия выходных. */
  const [holidayNote, setHolidayNote] = useState("");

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

  /** Загружает выходные для календаря. */
  const loadCalendar = useCallback(() => {
    return getExceptions()
      .then(setExceptions)
      .catch((err) => setError(extractError(err)));
  }, []);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar]);

  /** Множество дат, помеченных как «выходной» (весь день). */
  const busyDates = useMemo(
    () => new Set(exceptions.filter((x) => x.is_full_day).map((x) => x.date)),
    [exceptions],
  );

  /** Занятые дни для CalendarGrid: дата + метка (название выходных из БД). */
  const busyDays = useMemo<BusyDay[]>(
    () =>
      exceptions
        .filter((x) => x.is_full_day)
        .map((x) => ({ date: x.date, label: x.note?.trim() || "" })),
    [exceptions],
  );

  /** Клик/протяжка по дням календаря.
   *
   * Если все выделенные дни уже выходные — удаляем их на бэкенде
   * (DELETE /availability/exceptions/{date}) и перезагружаем список.
   * Если часть дней занята — удаляем занятые и переносим остальные в модалку
   * «Название». Иначе выделение целиком становится выходными.
   */
  async function onSelectRange(start: Date, end: Date) {
    resetMessages();
    const days = daysInRange(start, end);
    if (days.length === 0) return;
    const busyInSelection = days.filter((d) => busyDates.has(d));
    const freeDays = days.filter((d) => !busyDates.has(d));
    // Если все выделенные дни уже выходные — снимаем их на бэкенде.
    if (freeDays.length === 0) {
      setCalendarBusy(true);
      try {
        await Promise.all(busyInSelection.map((d) => deleteException(d)));
        // Перезагружаем список исключений: единый источник правды — бэкенд.
        await loadCalendar();
        setMessage(
          days.length === 1
            ? `Выходной ${days[0]} удалён`
            : `Выходных удалено: ${days.length}`,
        );
      } catch (err) {
        setError(extractError(err));
      } finally {
        setCalendarBusy(false);
      }
      return;
    }
    // Часть дней уже занята — сначала снимаем их, чтобы выделение было однородным.
    if (busyInSelection.length > 0) {
      setCalendarBusy(true);
      try {
        await Promise.all(busyInSelection.map((d) => deleteException(d)));
        await loadCalendar();
      } catch (err) {
        setError(extractError(err));
        setCalendarBusy(false);
        return;
      } finally {
        setCalendarBusy(false);
      }
    }
    // Спрашиваем название перед сохранением (для одного дня и диапазона).
    setHolidayNote("");
    setPendingHoliday({ days: freeDays });
  }

  /** Сохраняет выходные из модального окна (диапазон дней + название).
   *
   * Бэкенд не поддерживает bulk для исключений, поэтому createException
   * вызывается для каждого дня. Название (note) сохраняется в БД и по нему
   * строится метка дня — состояние обновляется из ответов бэкенда.
   */
  async function savePendingHoliday(e?: FormEvent) {
    e?.preventDefault();
    if (!pendingHoliday) return;
    const { days } = pendingHoliday;
    const note = holidayNote.trim();
    setCalendarBusy(true);
    resetMessages();
    try {
      // Бэкенд принимает по одному исключению на дату — создаём в цикле.
      await Promise.all(
        days.map((d) => createException({ date: d, is_full_day: true, note: note || undefined })),
      );
      // Перезагружаем список исключений: единый источник правды — бэкенд
      // (название/note сохраняется и переживает перезагрузку страницы).
      await loadCalendar();
      setPendingHoliday(null);
      setHolidayNote("");
      setMessage(
        days.length === 1
          ? `Выходной ${days[0]} добавлен${note ? `: ${note}` : ""}`
          : `Выходных добавлено: ${days.length}${note ? ` — ${note}` : ""}`,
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

  /** Long press на часе в режиме «День» → закрывает час (слот status="off").
   *
   * Дата берётся из cursorDate (текущий открытый день), час — из ячейки.
   * После успеха перезагружаем календарь, чтобы состояние шло из бэкенда.
   */
  async function onCloseHour(hour: number) {
    resetMessages();
    setCalendarBusy(true);
    try {
      await closeSlot({ date: localIso(cursorDate), hour });
      await loadCalendar();
      setMessage(`Час ${String(hour).padStart(2, "0")}:00 закрыт`);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setCalendarBusy(false);
    }
  }

  /** Отменяет ввод названия выходных. */
  function cancelPendingHoliday() {
    setPendingHoliday(null);
    setHolidayNote("");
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

      {/* Календарь (собственный CalendarGrid): протяжка по дням создаёт выходные */}
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm p-6">
        <p className="text-sm text-gray-500 mb-4">
          Протяните мышью по дням (или кликните) — откроется окно с названием, выбранные дни
          станут выходными.
        </p>

        <CalendarGrid
          value={cursorDate}
          onNavigate={setCursorDate}
          busyDays={busyDays}
          onSelectRange={onSelectRange}
          viewMode={viewMode}
          onViewChange={onViewChange}
          onCloseHour={onCloseHour}
        />

        {calendarBusy && <p className="text-xs text-gray-500 mt-2">Сохранение…</p>}

        <div className="flex flex-wrap items-center gap-4 mt-4 text-xs text-gray-600">
          <span className="flex items-center gap-1">
            <span
              className="inline-block h-3 w-3 border border-gray-200"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(45deg, #f3f4f6, #f3f4f6 2px, #ffffff 2px, #ffffff 4px)",
              }}
            />
            выходной (весь день)
          </span>
        </div>
      </section>

      {/* Модальное окно: название выходных (протяжка по дням в режиме «Месяц») */}
      {pendingHoliday && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={savePendingHoliday}
            className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl space-y-4"
          >
            <h3 className="text-lg font-semibold text-gray-900">Название выходных</h3>
            <p className="text-sm text-gray-600">
              {pendingHoliday.days.length === 1
                ? `Дата: ${pendingHoliday.days[0]}`
                : `Даты (${pendingHoliday.days.length}): ${pendingHoliday.days.join(", ")}`}
            </p>
            <input
              autoFocus
              value={holidayNote}
              onChange={(e) => setHolidayNote(e.target.value)}
              placeholder="Например, Экспедиция"
              maxLength={500}
              className={`${inputClass} w-full`}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelPendingHoliday}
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
