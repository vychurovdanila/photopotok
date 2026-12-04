import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { Calendar, dayjsLocalizer, SlotInfo, View } from "react-big-calendar";
import dayjs from "dayjs";
import "dayjs/locale/ru";
import "react-big-calendar/lib/css/react-big-calendar.css";
import {
  closeSlotsBulk,
  createException,
  createProduct,
  extractError,
  getExceptions,
  getMySlots,
  getProducts,
  Product,
} from "../lib/api";

dayjs.locale("ru");

/** Локалайзер react-big-calendar на основе dayjs (локаль ru). */
const localizer = dayjsLocalizer(dayjs);

const inputClass =
  "rounded border border-gray-200 bg-white px-3 py-2 focus:outline-none focus:ring-1 focus:ring-gray-900 focus:border-gray-900";

/** Рабочие часы по умолчанию для сетки недели (включительно start, исключительно end). */
const WORK_START_HOUR = 9;
const WORK_END_HOUR = 18;

/** Локальная дата (без сдвига UTC) в формате YYYY-MM-DD. */
function localIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Список локальных дат YYYY-MM-DD, покрывающий выделенный диапазон дней.
 *
 * В react-big-calendar протяжка в режиме «Месяц» даёт start..end, где end —
 * эксклюзивная граница (следующие сутки). Поэтому последний день — end минус
 * одни сутки. Одиночный клик даёт start === end.
 */
function daysInRange(start: Date, end: Date): string[] {
  const days: string[] = [];
  const cursor = new Date(start);
  cursor.setHours(0, 0, 0, 0);
  // Эксклюзивная граница: если end — полночь следующего дня, последний день = end-1.
  const last = new Date(end.getTime());
  last.setHours(0, 0, 0, 0);
  if (last.getTime() > cursor.getTime()) last.setDate(last.getDate() - 1);
  // Защита от бесконечного цикла на некорректном диапазоне (не более 366 дней).
  for (let i = 0; i < 366 && cursor.getTime() <= last.getTime(); i += 1) {
    days.push(localIso(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  if (days.length === 0) days.push(localIso(start));
  return days;
}

/** Часы (0..23), которые покрывает выделенный диапазон start..end.
 *
 * Протяжка в react-big-calendar даёт интервал; час попадает в набор, если его
 * начало лежит внутри диапазона. Минимум — один час (клик без протяжки).
 */
function hoursInRange(start: Date, end: Date): number[] {
  const hours = new Set<number>();
  const cursor = new Date(start);
  cursor.setMinutes(0, 0, 0);
  const limit = end.getTime();
  // Защита от бесконечного цикла на некорректном диапазоне.
  for (let i = 0; i < 24 && cursor.getTime() < limit; i += 1) {
    hours.add(cursor.getHours());
    cursor.setHours(cursor.getHours() + 1);
  }
  if (hours.size === 0) hours.add(start.getHours());
  return [...hours].sort((a, b) => a - b);
}

/** Событие календаря react-big-calendar. */
interface CalEvent {
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  /** Тип события: выходной (весь день) или закрытый час. */
  kind: "exception" | "off";
}

/** Запрос на закрытие часов, ожидающий ввода названия в модальном окне. */
interface PendingOffRequest {
  /** Локальная дата YYYY-MM-DD. */
  date: string;
  /** Набор целых часов (0..23), которые нужно закрыть. */
  hours: number[];
}

/** Запрос на создание выходных (весь день), ожидающий ввода названия.
 *
 * Диапазон из react-big-calendar в режиме «Месяц»: протяжка по нескольким дням.
 */
interface PendingHolidayRequest {
  /** Упорядоченный список дат YYYY-MM-DD, покрывающих выделение. */
  days: string[];
}

interface Props {
  userId: number;
}

/**
 * Настройки специалиста/площадки/фотографа:
 * продукты (услуги) и календарь (react-big-calendar).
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

  // --- Календарь (react-big-calendar) --------------------------------------
  /** Текущий вид календаря: месяц или неделя. */
  const [view, setView] = useState<View>("month");
  /** Дата, вокруг которой строится текущее представление календаря. */
  const [cursorDate, setCursorDate] = useState(() => new Date());
  /** Выходные (исключения). Любой выходной = весь день. */
  const [exceptions, setExceptions] = useState<{ date: string; is_full_day: boolean }[]>([]);
  /** Закрытые часы (слоты со статусом "off"): ключ "YYYY-MM-DDTHH" -> название. */
  const [offSlots, setOffSlots] = useState<Map<string, string>>(new Map());
  const [calendarBusy, setCalendarBusy] = useState(false);
  /** Запрос на закрытие часов, ожидающий название (модальное окно). */
  const [pendingOff, setPendingOff] = useState<PendingOffRequest | null>(null);
  /** Черновик названия в модальном окне. */
  const [offNote, setOffNote] = useState("");
  /** Запрос на создание выходных диапазоном (модальное окно «Название»). */
  const [pendingHoliday, setPendingHoliday] = useState<PendingHolidayRequest | null>(null);
  /** Черновик названия выходных. */
  const [holidayNote, setHolidayNote] = useState("");
  /** Названия выходных по дате YYYY-MM-DD (для заголовка события в календаре). */
  const [holidayNotes, setHolidayNotes] = useState<Map<string, string>>(new Map());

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

  /** Загружает выходные и закрытые часы для календаря. */
  const loadCalendar = useCallback(() => {
    getExceptions()
      .then(setExceptions)
      .catch((err) => setError(extractError(err)));
    // Слоты владельца за 30 дней вперёд: из них берём только status="off".
    const from = localIso(new Date());
    const to = localIso(new Date(Date.now() + 30 * 24 * 60 * 60 * 1000));
    return getMySlots(from, to)
      .then((slots) => {
        const map = new Map<string, string>();
        for (const s of slots) {
          if (s.status !== "off") continue;
          const d = new Date(s.start_time);
          const hour = String(d.getHours()).padStart(2, "0");
          // Название часа (note) показываем вместо «Закрыто».
          map.set(`${localIso(d)}T${hour}`, (s.note ?? "").trim());
        }
        setOffSlots(map);
      })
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

  /** События для react-big-calendar: выходные (allDay) + закрытые часы. */
  const events = useMemo<CalEvent[]>(() => {
    const list: CalEvent[] = [];
    for (const ex of exceptions) {
      if (!ex.is_full_day) continue;
      const start = new Date(`${ex.date}T00:00:00`);
      const end = new Date(`${ex.date}T23:59:59`);
      const title = holidayNotes.get(ex.date)?.trim() || "Выходной";
      list.push({ title, start, end, allDay: true, kind: "exception" });
    }
    for (const [key, note] of offSlots) {
      const [date, hour] = key.split("T");
      const start = new Date(`${date}T${hour}:00:00`);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      list.push({ title: note || "Занято", start, end, allDay: false, kind: "off" });
    }
    return list;
  }, [exceptions, offSlots, holidayNotes]);

  /** Клик/протяжка по слоту календаря.
   *
   * - Month: выделенный диапазон дней становится выходными (весь день). Сначала
   *   спрашиваем название (модальное окно) — см. savePendingHoliday.
   * - Week: выделенный диапазон разбивается на часы, но сначала спрашиваем
   *   название (модальное окно) — см. savePendingOff.
   */
  async function onSelectSlot(slotInfo: SlotInfo) {
    resetMessages();
    // В режиме месяца — выходной на весь день (для каждого дня выделения).
    if (view === "month") {
      const days = daysInRange(slotInfo.start, slotInfo.end);
      if (days.length === 0) return;
      // Если все выделенные дни уже выходные — предлагаем снять их (локально).
      if (days.every((d) => busyDates.has(d))) {
        setExceptions((prev) => prev.filter((x) => !days.includes(x.date)));
        setMessage(
          days.length === 1 ? `Выходной ${days[0]} снят (локально)` : `Выходные сняты (локально)`,
        );
        return;
      }
      // Спрашиваем название перед сохранением (для одного дня и диапазона).
      setHolidayNote("");
      setPendingHoliday({ days });
      return;
    }

    // Режим недели: протяжка выделяет диапазон — закрываем все часы в нём.
    const hours = hoursInRange(slotInfo.start, slotInfo.end);
    if (hours.length === 0) return;

    const iso = localIso(slotInfo.start);
    const allOff = hours.every((h) => offSlots.has(`${iso}T${String(h).padStart(2, "0")}`));
    if (allOff) {
      setMessage(`Часы ${hours.map((h) => String(h).padStart(2, "0")).join(", ")}:00 уже заняты`);
      return;
    }

    // Спрашиваем название перед сохранением.
    setOffNote("");
    setPendingOff({ date: iso, hours });
  }

  /** Сохраняет выходные из модального окна (диапазон дней + название).
   *
   * Бэкенд не поддерживает bulk для исключений, поэтому createException
   * вызывается для каждого дня. Название хранится локально (Map) и показывается
   * как заголовок события в календаре.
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
      await Promise.all(days.map((d) => createException({ date: d, is_full_day: true })));
      setExceptions((prev) => {
        const rest = prev.filter((x) => !days.includes(x.date));
        return [...rest, ...days.map((d) => ({ date: d, is_full_day: true }))];
      });
      if (note) {
        setHolidayNotes((prev) => {
          const next = new Map(prev);
          for (const d of days) next.set(d, note);
          return next;
        });
      }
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

  /** Отменяет ввод названия выходных. */
  function cancelPendingHoliday() {
    setPendingHoliday(null);
    setHolidayNote("");
  }

  /** Сохраняет закрытие часов из модального окна (с названием).
   *
   * Часы закрываются одним bulk-запросом, после успеха слоты перезагружаются
   * с бэкенда — название (note) сразу появляется в календаре.
   */
  async function savePendingOff(e?: FormEvent) {
    e?.preventDefault();
    if (!pendingOff) return;
    const { date, hours } = pendingOff;
    const note = offNote.trim();
    setCalendarBusy(true);
    resetMessages();
    try {
      await closeSlotsBulk({ date, hours, note: note || null });
      setPendingOff(null);
      setOffNote("");
      setMessage(
        hours.length === 1
          ? `Час ${date} ${String(hours[0]).padStart(2, "0")}:00 занят${note ? `: ${note}` : ""}`
          : `Занято часов: ${hours.length} (${date})${note ? ` — ${note}` : ""}`,
      );
      // Перезагружаем слоты, чтобы состояние точно совпало с бэкендом.
      await loadCalendar();
    } catch (err) {
      setError(extractError(err));
    } finally {
      setCalendarBusy(false);
    }
  }

  /** Отменяет ввод названия (часы не закрываются). */
  function cancelPendingOff() {
    setPendingOff(null);
    setOffNote("");
  }

  /** Стиль события: монохром — выходные чуть темнее, закрытые часы светлее. */
  function eventPropGetter(event: CalEvent) {
    const isHoliday = event.kind === "exception";
    const style: React.CSSProperties = {
      backgroundColor: isHoliday ? "#e5e7eb" : "#f3f4f6",
      border: "none",
      borderLeft: `2px solid ${isHoliday ? "#111111" : "#9ca3af"}`,
      borderRadius: "0.25rem",
      color: "#111111",
      fontSize: "0.75rem",
    };
    return { style };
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
    setProductsBusy(true);
    try {
      await createProduct({ name: productName.trim(), duration_hours: hours });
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

      {/* Календарь (react-big-calendar): месяц — выходные, неделя — закрытые часы */}
      <section className="rounded-xl border border-gray-200 bg-white shadow-sm p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden">
            <button
              type="button"
              onClick={() => setView("month")}
              className={`px-4 py-1.5 text-sm ${
                view === "month"
                  ? "bg-white font-semibold text-gray-900"
                  : "bg-white font-medium text-gray-500 hover:bg-gray-50"
              }`}
            >
              Месяц
            </button>
            <button
              type="button"
              onClick={() => setView("week")}
              className={`px-4 py-1.5 text-sm border-l border-gray-200 ${
                view === "week"
                  ? "bg-white font-semibold text-gray-900"
                  : "bg-white font-medium text-gray-500 hover:bg-gray-50"
              }`}
            >
              Неделя
            </button>
          </div>
        </div>
        <p className="text-sm text-gray-500 mb-4">
          {view === "month"
            ? "Протяните мышью по дням (или кликните) — откроется окно с названием, выбранные дни станут выходными."
            : `Протяните мышью по часам (${WORK_START_HOUR}:00–${WORK_END_HOUR}:00) — откроется окно с названием, все выделенные часы станут занятыми.`}
        </p>

        <div style={{ height: 600 }}>
          <Calendar
            localizer={localizer}
            events={events}
            view={view}
            views={["month", "week"]}
            onView={(v) => setView(v)}
            date={cursorDate}
            onNavigate={(d) => setCursorDate(d)}
            selectable
            onSelectSlot={onSelectSlot}
            eventPropGetter={eventPropGetter}
            popup
            startAccessor="start"
            endAccessor="end"
            style={{ height: "100%" }}
            /* Прячем встроенный toolbar (Месяц/Неделя/День/Список) — используем свои кнопки. */
            components={{ toolbar: () => null }}
            messages={{
              today: "Сегодня",
              previous: "Назад",
              next: "Вперёд",
              month: "Месяц",
              week: "Неделя",
              day: "День",
              agenda: "Список",
              date: "Дата",
              time: "Время",
              event: "Событие",
              noEventsInRange: "Нет событий в этом диапазоне",
              showMore: (total: number) => `+${total} ещё`,
            }}
          />
        </div>

        {calendarBusy && <p className="text-xs text-gray-500 mt-2">Сохранение…</p>}

        <div className="flex flex-wrap items-center gap-4 mt-4 text-xs text-gray-600">
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded bg-gray-200 border-l-2 border-gray-900" />
            выходной (весь день)
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-3 rounded bg-gray-100 border-l-2 border-gray-400" />
            занятый час (с названием)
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

      {/* Модальное окно: название занятых часов (протяжка по календарю) */}
      {pendingOff && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
        >
          <form
            onSubmit={savePendingOff}
            className="w-full max-w-sm rounded-xl bg-white p-6 shadow-xl space-y-4"
          >
            <h3 className="text-lg font-semibold text-gray-900">Название занятых часов</h3>
            <p className="text-sm text-gray-600">
              {pendingOff.date}, часы:{" "}
              {pendingOff.hours.map((h) => String(h).padStart(2, "0")).join(", ")}
            </p>
            <input
              autoFocus
              value={offNote}
              onChange={(e) => setOffNote(e.target.value)}
              placeholder="Например, Обед"
              maxLength={500}
              className={`${inputClass} w-full`}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelPendingOff}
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
