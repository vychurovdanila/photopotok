import {
  type TouchEvent as ReactTouchEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import dayjs from "dayjs";
import "dayjs/locale/ru";

dayjs.locale("ru");

/** Занятый день: конкретная дата (YYYY-MM-DD) + необязательное название. */
export interface BusyDay {
  /** Дата в формате YYYY-MM-DD. */
  date: string;
  /** Метка дня (например, «Экспедиция»). Может быть пустой. */
  label?: string;
}

interface Props {
  /** Дата, вокруг которой строится месяц (любой день месяца). */
  value: Date;
  /** Колбэк смены месяца при навигации. */
  onNavigate: (date: Date) => void;
  /** Занятые (заштрихованные) дни. */
  busyDays?: BusyDay[];
  /**
   * Колбэк выделения диапазона. start/end — локальные даты (включительно).
   * При одиночном клике start === end.
   */
  onSelectRange: (start: Date, end: Date) => void;
}

/** Названия дней недели (понедельник — первый). */
const WEEKDAYS = ["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"];

/** Локальная дата (без сдвига UTC) в формате YYYY-MM-DD. */
export function localIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Строит 42 ячейки (6 недель × 7 дней) для месяца, содержащего `value`.
 * Неделя начинается с понедельника. Возвращает локальные даты.
 */
function buildGrid(value: Date): Date[] {
  const monthStart = dayjs(value).startOf("month");
  // dayjs: воскресенье = 0, понедельник = 1. Приводим к «ПН=0».
  const offset = (monthStart.day() + 6) % 7;
  const gridStart = monthStart.subtract(offset, "day");
  const cells: Date[] = [];
  for (let i = 0; i < 42; i += 1) {
    cells.push(gridStart.add(i, "day").toDate());
  }
  return cells;
}

/**
 * Минималистичный монохромный календарь (сетка 7×6), собственной реализации.
 *
 * Возможности:
 * - навигация по месяцам;
 * - наведение подсвечивает ячейку светло-серым;
 * - сегодняшний день — жирным;
 * - протяжка мышью/пальцем выделяет диапазон дней (подсветка bg-blue-100 + ring)
 *   и по отпускании вызывает onSelectRange;
 * - занятые дни заштрихованы и имеют метку (в т.ч. название из БД).
 */
export default function CalendarGrid({ value, onNavigate, busyDays = [], onSelectRange }: Props) {
  /** Индекс ячейки, на которой началась протяжка. */
  const [dragStartIdx, setDragStartIdx] = useState<number | null>(null);
  /** Индекс ячейки под курсором во время протяжки. */
  const [dragEndIdx, setDragEndIdx] = useState<number | null>(null);
  /** Индекс ячейки под курсором (для hover-подсветки). */
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  /** Флаг «идёт протяжка» — чтобы отличить клик от перетаскивания. */
  const draggingRef = useRef(false);

  const cells = useMemo(() => buildGrid(value), [value]);
  const todayIso = localIso(new Date());
  const month = dayjs(value).month();

  const busyMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of busyDays) map.set(b.date, b.label ?? "");
    return map;
  }, [busyDays]);

  /** Завершает выделение и вызывает onSelectRange для текущего диапазона. */
  const finishSelection = useCallback(() => {
    draggingRef.current = false;
    setDragEndIdx((endIdx) => {
      setDragStartIdx((startIdx) => {
        if (startIdx !== null && endIdx !== null) {
          const lo = Math.min(startIdx, endIdx);
          const hi = Math.max(startIdx, endIdx);
          onSelectRange(cells[lo], cells[hi]);
        }
        return null;
      });
      return null;
    });
  }, [cells, onSelectRange]);

  // Завершаем протяжку мышью на отпускании кнопки в любом месте окна.
  useEffect(() => {
    function handleUp() {
      if (!draggingRef.current) return;
      finishSelection();
    }
    window.addEventListener("mouseup", handleUp);
    return () => window.removeEventListener("mouseup", handleUp);
  }, [finishSelection]);

  /** Определяет индекс ячейки по координатам (для touchmove). */
  function idxFromPoint(x: number, y: number): number | null {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const cell = el?.closest<HTMLElement>("[data-cell-idx]");
    if (!cell) return null;
    const raw = cell.dataset.cellIdx;
    return raw === undefined ? null : Number(raw);
  }

  /** Touch-начало выделения на ячейке. */
  function handleTouchStart(idx: number, e: ReactTouchEvent) {
    // Не даём странице скроллиться, пока тянем выделение.
    e.preventDefault();
    draggingRef.current = true;
    setDragStartIdx(idx);
    setDragEndIdx(idx);
  }

  /** Touch-движение: обновляем конечную ячейку диапазона. */
  function handleTouchMove(e: ReactTouchEvent) {
    if (!draggingRef.current) return;
    e.preventDefault();
    const touch = e.touches[0];
    if (!touch) return;
    const idx = idxFromPoint(touch.clientX, touch.clientY);
    if (idx !== null) setDragEndIdx(idx);
  }

  /** Touch-окончание: фиксируем диапазон и открываем модалку. */
  function handleTouchEnd(e: ReactTouchEvent) {
    if (!draggingRef.current) return;
    e.preventDefault();
    finishSelection();
  }

  /** Границы выделения при активной протяжке. */
  const selection = useMemo<{ lo: number; hi: number } | null>(() => {
    if (dragStartIdx === null || dragEndIdx === null) return null;
    return { lo: Math.min(dragStartIdx, dragEndIdx), hi: Math.max(dragStartIdx, dragEndIdx) };
  }, [dragStartIdx, dragEndIdx]);

  function handleMouseDown(idx: number) {
    draggingRef.current = true;
    setDragStartIdx(idx);
    setDragEndIdx(idx);
  }

  function handleMouseEnter(idx: number) {
    setHoverIdx(idx);
    if (draggingRef.current) setDragEndIdx(idx);
  }

  return (
    <div className="select-none">
      {/* Заголовок: месяц + стрелки навигации. */}
      <div className="flex items-center justify-between mb-4">
        <span className="text-3xl font-bold text-gray-900 capitalize">
          {dayjs(value).format("MMM")}
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Предыдущий месяц"
            onClick={() => onNavigate(dayjs(value).subtract(1, "month").toDate())}
            className="h-8 w-8 rounded-full border border-gray-200 text-gray-700 hover:bg-gray-50"
          >
            ←
          </button>
          <button
            type="button"
            aria-label="Следующий месяц"
            onClick={() => onNavigate(dayjs(value).add(1, "month").toDate())}
            className="h-8 w-8 rounded-full border border-gray-200 text-gray-700 hover:bg-gray-50"
          >
            →
          </button>
        </div>
      </div>

      {/* Дни недели. */}
      <div className="grid grid-cols-7 mb-1">
        {WEEKDAYS.map((wd) => (
          <div
            key={wd}
            className="text-center text-[0.6875rem] font-medium tracking-[0.06em] text-gray-500 uppercase py-2"
          >
            {wd}
          </div>
        ))}
      </div>

      {/* Сетка 7×6. touch-action: none — чтобы протяжка пальцем не скроллила страницу. */}
      <div
        className="grid grid-cols-7 border-t border-l border-gray-200"
        style={{ touchAction: "none" }}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        {cells.map((cell, idx) => {
          const iso = localIso(cell);
          const inMonth = dayjs(cell).month() === month;
          const isToday = iso === todayIso;
          const isBusy = busyMap.has(iso);
          const busyLabel = busyMap.get(iso);
          const isHover = hoverIdx === idx;
          const isSelected = selection !== null && idx >= selection.lo && idx <= selection.hi;

          return (
            <div
              key={iso}
              role="button"
              tabIndex={0}
              aria-label={iso}
              data-cell-idx={idx}
              onMouseDown={() => handleMouseDown(idx)}
              onMouseEnter={() => handleMouseEnter(idx)}
              onMouseLeave={() => setHoverIdx((h) => (h === idx ? null : h))}
              onTouchStart={(e) => handleTouchStart(idx, e)}
              className={[
                "relative h-16 border-r border-b border-gray-200 px-1.5 py-1 text-left cursor-pointer transition-colors",
                inMonth ? "" : "text-gray-300",
                isSelected
                  ? "bg-blue-100 ring-2 ring-inset ring-blue-500"
                  : isHover
                    ? "bg-gray-50"
                    : "bg-white",
              ].join(" ")}
            >
              <div className={`text-sm ${isToday ? "font-bold text-gray-900" : ""}`}>
                {dayjs(cell).date()}
              </div>
              {isBusy && (
                <>
                  {/* Заштриховка занятого дня (монохром). */}
                  <div
                    className="absolute inset-0 pointer-events-none opacity-70"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(45deg, #f3f4f6, #f3f4f6 5px, #ffffff 5px, #ffffff 10px)",
                    }}
                  />
                  <div className="relative mt-1 truncate text-[0.625rem] text-gray-700">
                    {busyLabel || "Занято"}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

