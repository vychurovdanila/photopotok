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

/** Режим отображения календаря: «Месяц» (сетка 7×6) или «День» (почасовой). */
export type CalendarViewMode = "month" | "day";

interface Props {
  /** Дата, вокруг которой строится месяц (любой день месяца). */
  value: Date;
  /** Колбэк смены месяца при навигации. */
  onNavigate: (date: Date) => void;
  /**
   * Колбэк выделения диапазона дней (режим «Месяц»). start/end — локальные
   * даты (включительно). При одиночном клике start === end. Используется как
   * «занять весь день»: все часы закрываются (см. ProfileSettings).
   */
  onSelectRange: (start: Date, end: Date) => void;
  /**
   * Текущий режим отображения. По умолчанию «Месяц».
   * Без свайпов и pinch — только базовое переключение через клики.
   */
  viewMode?: CalendarViewMode;
  /**
   * Колбэк смены режима. Для режима «День» передаётся выбранная дата.
   * Клик по дню в режиме «Месяц» → onViewChange('day', date);
   * клик по заголовку в режиме «День» → onViewChange('month').
   */
  onViewChange?: (mode: CalendarViewMode, date?: Date) => void;
  /**
   * Выделение часов в режиме «День» (протяжка мышью/пальцем) завершено.
   * startHour/endHour — номера часов (например, 8 и 10 для 08:00–10:00),
   * порядок не важен. Одиночный час → startHour === endHour.
   */
  onSelectHours?: (startHour: number, endHour: number) => void;
  /**
   * Занятые часы: дата (YYYY-MM-DD) → (номер часа → название активности).
   * Номер часа — как в HOURS (8 для 08:00 и т.д.), название может быть null.
   * В режиме «Месяц» по этим данным рисуются 14 серых полосок внутри дня,
   * в режиме «День» — подсвечиваются занятые часы с названием/меткой «Занято».
   * «Занят весь день» = все часы 08:00…22:00 присутствуют в наборе.
   */
  busyHours?: Map<string, Map<number, string | null>>;
}

/** Часовые шаги почасовой сетки в режиме «День». */
const HOURS = Array.from({ length: 15 }, (_, i) => 8 + i); // 08:00 … 22:00

/** Число полосок занятости в ячейке дня (режим «Месяц»): одна полоска на час. */
const MONTH_BARS = HOURS.length;

/** Названия дней недели (понедельник — первый). */
const WEEKDAYS = ["ПН", "ВТ", "СР", "ЧТ", "ПТ", "СБ", "ВС"];

/** Задержка long press на мобильных (мс): после неё включается выделение пальцем. */
const LONG_PRESS_DELAY_MS = 300;

/** Порог свайпа по X (px): дальше — переключение месяца/дня. */
const SWIPE_THRESHOLD_PX = 50;

/** Максимальный вертикальный сдвиг свайпа (px): защита от случайных жестов скролла. */
const SWIPE_MAX_OFF_AXIS_PX = 40;

/** Порог pinch (px, два пальца): изменение расстояния, при котором выходим в «Месяц». */
const PINCH_THRESHOLD_PX = 40;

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
 * - протяжка мышью выделяет диапазон дней, на мобильных — удержание (long press)
 *   плюс свайп пальцем; подсветка bg-blue-100 + ring, при выделении уже занятых
 *   дней — бледно-красная bg-red-100 + ring-red-300;
 * - занятость дня показана 14 серыми полосками (по одной на час 08:00…22:00);
 *   день занят целиком — все полоски серые.
 */
export default function CalendarGrid({
  value,
  onNavigate,
  onSelectRange,
  viewMode = "month",
  onViewChange,
  onSelectHours,
  busyHours,
}: Props) {
  /** Индекс ячейки, на которой началась протяжка. */
  const [dragStartIdx, setDragStartIdx] = useState<number | null>(null);
  /** Индекс ячейки под курсором во время протяжки. */
  const [dragEndIdx, setDragEndIdx] = useState<number | null>(null);
  /** Индекс ячейки под курсором (для hover-подсветки). */
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  /** Флаг «идёт протяжка мышью» — чтобы отличить клик от перетаскивания. */
  const draggingRef = useRef(false);
  /** Таймер long press (мобильные): до его срабатывания выделение не начинается. */
  const longPressTimerRef = useRef<number | null>(null);
  /** Индекс ячейки, на которой палец нажат (ожидание long press). */
  const touchStartIdxRef = useRef<number | null>(null);
  /** Флаг «long press сработал — идёт выделение пальцем». */
  const touchSelectingRef = useRef(false);
  /** Сетка дней — для обрезки выделения по её границам. */
  const gridRef = useRef<HTMLDivElement | null>(null);
  /** Координаты начала свайпа (touchstart) — для навигации по месяцам/дням. */
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  /** Координаты конца свайпа (touchmove/touchend) — для навигации по месяцам/дням. */
  const swipeLastRef = useRef<{ x: number; y: number } | null>(null);
  /** Свайп уже обработан — не листаем повторно при touchend. */
  const swipeHandledRef = useRef(false);
  /** Начальное расстояние между двумя пальцами (pinch) — выход в «Месяц». */
  const pinchStartDistRef = useRef<number | null>(null);
  /** Pinch уже обработан — выходим в «Месяц» один раз за жест. */
  const pinchHandledRef = useRef(false);
  /** Индекс часа, на котором началось выделение в режиме «День» (0..HOURS.length-1). */
  const [dayHourStartIndex, setDayHourStartIndex] = useState<number | null>(null);
  /** Индекс часа под курсором/пальцем во время выделения в режиме «День». */
  const [dayHourEndIndex, setDayHourEndIndex] = useState<number | null>(null);
  /** Контейнер часовых слотов — для обрезки выделения по его границам. */
  const hourGridRef = useRef<HTMLDivElement | null>(null);
  /** Флаг «идёт протяжка мышью по часам» (режим «День»). */
  const hourDraggingRef = useRef(false);
  /** Таймер long press на часах (мобильные): после него включается выделение пальцем. */
  const hourLongPressTimerRef = useRef<number | null>(null);
  /** Индекс часа, на котором палец нажат (ожидание long press) в режиме «День». */
  const hourTouchStartRef = useRef<number | null>(null);
  /** Флаг «long press сработал — идёт выделение часов пальцем». */
  const hourSelectingRef = useRef(false);
  /** touch-action контейнера часов: "none" во время выделения (блокирует скролл). */
  const [hourTouchAction, setHourTouchAction] = useState<"pan-y" | "none">("pan-y");
  /** touch-action сетки дней: "none" во время выделения (блокирует скролл). */
  const [dayTouchAction, setDayTouchAction] = useState<"pan-y" | "none">("pan-y");

  const cells = useMemo(() => buildGrid(value), [value]);
  const todayIso = localIso(new Date());
  const month = dayjs(value).month();

  /** Сбрасывает таймер long press. */
  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  /** Сбрасывает таймер long press на ячейке часа (режим «День»). */
  const clearHourLongPressTimer = useCallback(() => {
    if (hourLongPressTimerRef.current !== null) {
      window.clearTimeout(hourLongPressTimerRef.current);
      hourLongPressTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      clearHourLongPressTimer();
    };
  }, [clearLongPressTimer, clearHourLongPressTimer]);

  // Нативный non-passive touchmove: React вешает touchmove как passive, из-за чего
  // e.preventDefault() в onTouchMove не работает и страница скроллится во время
  // выделения. Свой слушатель с { passive: false } реально блокирует скролл, пока
  // идёт выделение часов (или дней). После жеста touch-action возвращается в pan-y.
  useEffect(() => {
    const hourEl = hourGridRef.current;
    const gridEl = gridRef.current;
    const blockHourScroll = (ev: TouchEvent) => {
      if (hourSelectingRef.current) ev.preventDefault();
    };
    const blockDayScroll = (ev: TouchEvent) => {
      if (touchSelectingRef.current) ev.preventDefault();
    };
    hourEl?.addEventListener("touchmove", blockHourScroll, { passive: false });
    gridEl?.addEventListener("touchmove", blockDayScroll, { passive: false });
    return () => {
      hourEl?.removeEventListener("touchmove", blockHourScroll);
      gridEl?.removeEventListener("touchmove", blockDayScroll);
    };
  }, [viewMode]);

  /** Множество дат (YYYY-MM-DD), где есть хотя бы один занятый час.
   * Используется для подсветки «удаления» при выделении уже занятых дней.
   */
  const busyMap = useMemo(() => {
    const map = new Map<string, boolean>();
    if (busyHours) {
      for (const [date, byHour] of busyHours) {
        if (byHour.size > 0) map.set(date, true);
      }
    }
    return map;
  }, [busyHours]);

  /** Завершает выделение и вызывает onSelectRange для диапазона.
   *
   * Выделение всегда идёт непрерывным диапазоном дат (по возрастанию индекса),
   * поэтому перенос на следующую строку не захватывает «хвост» предыдущей —
   * ячейки за пределами диапазона просто не входят в него.
   */
  const finishSelection = useCallback(() => {
    draggingRef.current = false;
    clearLongPressTimer();
    touchSelectingRef.current = false;
    touchStartIdxRef.current = null;
    setDragEndIdx((endIdx) => {
      setDragStartIdx((startIdx) => {
        if (startIdx !== null && endIdx !== null && cells.length > 0) {
          // Клик без протяжки (одна и та же ячейка) — открываем режим «День»
          // для выбранной даты (базовое переключение вида без свайпов).
          if (startIdx === endIdx && onViewChange) {
            const idx = Math.max(0, Math.min(cells.length - 1, startIdx));
            onViewChange("day", cells[idx]);
          } else {
            const lo = Math.max(0, Math.min(startIdx, endIdx));
            const hi = Math.min(cells.length - 1, Math.max(startIdx, endIdx));
            onSelectRange(cells[lo], cells[hi]);
          }
        }
        return null;
      });
      return null;
    });
    setHoverIdx(null);
  }, [cells, clearLongPressTimer, onSelectRange, onViewChange]);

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

  /** Обрезает координаты по границам сетки дней, чтобы выделение не «улетало».
   * Возвращает индекс ячейки, ближайшей к точке внутри сетки.
   */
  function idxFromPointClamped(x: number, y: number): number | null {
    const grid = gridRef.current;
    if (!grid) return idxFromPoint(x, y);
    const rect = grid.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return idxFromPoint(x, y);
    const cx = Math.min(Math.max(x, rect.left + 1), rect.right - 1);
    const cy = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
    return idxFromPoint(cx, cy);
  }

  /** Touch-начало: взводим таймер long press. Обычный тап/свайп — не выделение. */
  function handleTouchStart(idx: number, e: ReactTouchEvent) {
    clearLongPressTimer();
    touchStartIdxRef.current = idx;
    touchSelectingRef.current = false;
    const touch = e.touches[0];
    const startX = touch?.clientX ?? 0;
    const startY = touch?.clientY ?? 0;
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      touchSelectingRef.current = true;
      draggingRef.current = true;
      // Включаем блокировку скролла: во время выделения страница не двигается.
      setDayTouchAction("none");
      // Начинаем выделение с ячейки, на которой палец был нажат.
      const fromIdx = touchStartIdxRef.current ?? idx;
      setDragStartIdx(fromIdx);
      setDragEndIdx(fromIdx);
      // Короткая вибрация — сигнал, что режим выделения включился.
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(10);
      }
    }, LONG_PRESS_DELAY_MS);
    // Палец сдвинулся далеко до срабатывания таймера — это свайп, отменяем.
    const cancelIfMoved = (ev: TouchEvent) => {
      const t = ev.touches[0];
      if (!t) return;
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (Math.hypot(dx, dy) > 10 && !touchSelectingRef.current) {
        clearLongPressTimer();
        touchStartIdxRef.current = null;
        draggingRef.current = false;
        setDayTouchAction("pan-y");
      }
    };
    window.addEventListener("touchmove", cancelIfMoved, { passive: true, once: true });
  }

  /** Touch-движение: обновляем конец диапазона только в режиме выделения. */
  function handleTouchMove(e: ReactTouchEvent) {
    if (!touchSelectingRef.current) return;
    e.preventDefault();
    const touch = e.touches[0];
    if (!touch) return;
    const idx = idxFromPointClamped(touch.clientX, touch.clientY);
    if (idx !== null) setDragEndIdx(idx);
  }

  /** Touch-окончание: выделение завершается только после активного long press. */
  function handleTouchEnd() {
    // После жеста возвращаем обычную прокрутку сетки дней.
    setDayTouchAction("pan-y");
    clearLongPressTimer();
    if (!touchSelectingRef.current) {
      // Обычный тап/свайп — выделения не было.
      touchStartIdxRef.current = null;
      draggingRef.current = false;
      return;
    }
    finishSelection();
  }

  /** Границы выделения при активной протяжке. */
  const selection = useMemo<{ lo: number; hi: number } | null>(() => {
    if (dragStartIdx === null || dragEndIdx === null) return null;
    return { lo: Math.min(dragStartIdx, dragEndIdx), hi: Math.max(dragStartIdx, dragEndIdx) };
  }, [dragStartIdx, dragEndIdx]);

  /** Общий старт свайпа (на корневом контейнере в обоих режимах). */
  function handleSwipeStart(e: ReactTouchEvent) {
    // Два пальца — это pinch, отдельный жест (выход в «Месяц»).
    pinchStartDistRef.current = null;
    pinchHandledRef.current = false;
    if (e.touches.length >= 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      pinchStartDistRef.current = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
      swipeStartRef.current = null;
      swipeLastRef.current = null;
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    swipeStartRef.current = { x: t.clientX, y: t.clientY };
    swipeLastRef.current = { x: t.clientX, y: t.clientY };
    swipeHandledRef.current = false;
  }

  /** Обновляем конечную точку свайпа во время движения пальца.
   * Два пальца — pinch: разводим/сводим → выходим в режим «Месяц».
   */
  function handleSwipeMove(e: ReactTouchEvent) {
    if (e.touches.length >= 2) {
      const [a, b] = [e.touches[0], e.touches[1]];
      const dist = Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
      const start = pinchStartDistRef.current;
      if (!pinchHandledRef.current && start !== null && Math.abs(dist - start) > PINCH_THRESHOLD_PX) {
        pinchHandledRef.current = true;
        // Pinch — всегда выход из режима «День» в «Месяц».
        if (viewMode === "day") onViewChange?.("month");
      }
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    swipeLastRef.current = { x: t.clientX, y: t.clientY };
  }

  /** Завершение жеста: если это горизонтальный свайп (без long press) —
   * листаем месяц (в режиме «Месяц») или день (в режиме «День»).
   */
  function handleSwipeEnd() {
    pinchStartDistRef.current = null;
    pinchHandledRef.current = false;
    const start = swipeStartRef.current;
    const last = swipeLastRef.current;
    swipeStartRef.current = null;
    swipeLastRef.current = null;
    // Во время long press (выделение пальцем) жесты не листают.
    if (touchSelectingRef.current) return;
    if (!start || !last || swipeHandledRef.current) return;
    const dx = last.x - start.x;
    const dy = last.y - start.y;
    // Жест должен быть преимущественно горизонтальным и достаточной длины.
    if (Math.abs(dx) < SWIPE_THRESHOLD_PX) return;
    if (Math.abs(dy) > SWIPE_MAX_OFF_AXIS_PX) return;
    swipeHandledRef.current = true;
    // Свайп влево (dx < 0) — вперёд (следующий), вправо — назад (предыдущий).
    const step = dx < 0 ? 1 : -1;
    if (viewMode === "day") {
      onNavigate(dayjs(value).add(step, "day").toDate());
    } else {
      onNavigate(dayjs(value).add(step, "month").toDate());
    }
  }

  function handleMouseDown(idx: number) {
    draggingRef.current = true;
    setDragStartIdx(idx);
    setDragEndIdx(idx);
  }

  /** Наведение: внутри сетки обновляет конец диапазона; выход за границы — не двигает его. */
  function handleMouseMoveGrid(x: number, y: number) {
    if (!draggingRef.current) return;
    const idx = idxFromPointClamped(x, y);
    if (idx !== null) setDragEndIdx(idx);
  }

  function handleMouseEnter(idx: number) {
    setHoverIdx(idx);
    if (draggingRef.current) setDragEndIdx(idx);
  }

  /** Все ячейки выделения уже заняты — выделение означает состояние «занято». */
  const selectionIsBusyRemoval = useMemo(() => {
    if (!selection) return false;
    const lo = Math.max(0, selection.lo);
    const hi = Math.min(cells.length - 1, selection.hi);
    if (lo > hi) return false;
    for (let i = lo; i <= hi; i += 1) {
      if (!busyMap.has(localIso(cells[i]))) return false;
    }
    return true;
  }, [selection, cells, busyMap]);

  // --- Режим «День»: выделение часов протяжкой (мышь/палец) ---------------
  /** Индекс часа по координатам (внутри контейнера часов), с обрезкой по границам. */
  function hourIdxFromPoint(x: number, y: number): number | null {
    const grid = hourGridRef.current;
    if (grid) {
      const rect = grid.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const cx = Math.min(Math.max(x, rect.left + 1), rect.right - 1);
        const cy = Math.min(Math.max(y, rect.top + 1), rect.bottom - 1);
        const el = document.elementFromPoint(cx, cy) as HTMLElement | null;
        const cell = el?.closest<HTMLElement>("[data-hour-idx]");
        if (cell) {
          const raw = cell.dataset.hourIdx;
          if (raw !== undefined) return Number(raw);
        }
      }
    }
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const cell = el?.closest<HTMLElement>("[data-hour-idx]");
    if (!cell) return null;
    const raw = cell.dataset.hourIdx;
    return raw === undefined ? null : Number(raw);
  }

  /** Завершает выделение часов и вызывает onSelectHours (номера часов). */
  const finishHourSelection = useCallback(() => {
    hourDraggingRef.current = false;
    hourSelectingRef.current = false;
    hourTouchStartRef.current = null;
    // Помечаем жест как обработанный, чтобы touchend не листал день (свайп).
    swipeHandledRef.current = true;
    if (hourLongPressTimerRef.current !== null) {
      window.clearTimeout(hourLongPressTimerRef.current);
      hourLongPressTimerRef.current = null;
    }
    setDayHourEndIndex((endIdx) => {
      setDayHourStartIndex((startIdx) => {
        if (startIdx !== null && endIdx !== null && onSelectHours) {
          const lo = Math.max(0, Math.min(startIdx, endIdx));
          const hi = Math.min(HOURS.length - 1, Math.max(startIdx, endIdx));
          onSelectHours(HOURS[lo], HOURS[hi]);
        }
        return null;
      });
      return null;
    });
  }, [onSelectHours]);

  // Завершаем протяжку мышью по часам на отпускании кнопки в любом месте окна.
  useEffect(() => {
    function handleUp() {
      if (!hourDraggingRef.current) return;
      finishHourSelection();
    }
    window.addEventListener("mouseup", handleUp);
    return () => window.removeEventListener("mouseup", handleUp);
  }, [finishHourSelection]);

  /** Mousedown на часе — начало выделения (мышь). */
  function handleHourMouseDown(idx: number) {
    hourDraggingRef.current = true;
    setDayHourStartIndex(idx);
    setDayHourEndIndex(idx);
  }

  /** Mousemove внутри контейнера часов — обновляем конец выделения. */
  function handleHourMouseMoveGrid(x: number, y: number) {
    if (!hourDraggingRef.current) return;
    const idx = hourIdxFromPoint(x, y);
    if (idx !== null) setDayHourEndIndex(idx);
  }

  /** Наведение на час при активной протяжке — обновляем конец. */
  function handleHourMouseEnter(idx: number) {
    if (hourDraggingRef.current) setDayHourEndIndex(idx);
  }

  /** Touch-начало на часе: взводим long press. Обычный тап/свайп — не выделение. */
  function handleHourTouchStart(idx: number, e: ReactTouchEvent) {
    if (hourLongPressTimerRef.current !== null) {
      window.clearTimeout(hourLongPressTimerRef.current);
      hourLongPressTimerRef.current = null;
    }
    hourTouchStartRef.current = idx;
    hourSelectingRef.current = false;
    const touch = e.touches[0];
    const startX = touch?.clientX ?? 0;
    const startY = touch?.clientY ?? 0;
    hourLongPressTimerRef.current = window.setTimeout(() => {
      hourLongPressTimerRef.current = null;
      hourSelectingRef.current = true;
      hourDraggingRef.current = true;
      // Включаем блокировку скролла: во время выделения страница не двигается.
      setHourTouchAction("none");
      const fromIdx = hourTouchStartRef.current ?? idx;
      setDayHourStartIndex(fromIdx);
      setDayHourEndIndex(fromIdx);
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(10);
      }
    }, LONG_PRESS_DELAY_MS);
    // Палец сдвинулся далеко до срабатывания таймера — это свайп/скролл, отменяем.
    const cancelIfMoved = (ev: TouchEvent) => {
      const t = ev.touches[0];
      if (!t) return;
      if (Math.hypot(t.clientX - startX, t.clientY - startY) > 10 && !hourSelectingRef.current) {
        if (hourLongPressTimerRef.current !== null) {
          window.clearTimeout(hourLongPressTimerRef.current);
          hourLongPressTimerRef.current = null;
        }
        hourTouchStartRef.current = null;
        hourDraggingRef.current = false;
        setHourTouchAction("pan-y");
      }
    };
    window.addEventListener("touchmove", cancelIfMoved, { passive: true, once: true });
  }

  /** Touch-движение: обновляем конец выделения часов только в режиме выделения. */
  function handleHourTouchMove(e: ReactTouchEvent) {
    if (!hourSelectingRef.current) return;
    e.preventDefault();
    const touch = e.touches[0];
    if (!touch) return;
    const idx = hourIdxFromPoint(touch.clientX, touch.clientY);
    if (idx !== null) setDayHourEndIndex(idx);
  }

  /** Touch-окончание: выделение часов завершается только после активного long press. */
  function handleHourTouchEnd() {
    // После жеста возвращаем обычную прокрутку области часов.
    setHourTouchAction("pan-y");
    if (hourLongPressTimerRef.current !== null) {
      window.clearTimeout(hourLongPressTimerRef.current);
      hourLongPressTimerRef.current = null;
    }
    if (!hourSelectingRef.current) {
      hourTouchStartRef.current = null;
      hourDraggingRef.current = false;
      return;
    }
    finishHourSelection();
  }

  /** Границы выделения часов (lo ≤ hi). */
  const hourSelection = useMemo<{ lo: number; hi: number } | null>(() => {
    if (dayHourStartIndex === null || dayHourEndIndex === null) return null;
    return {
      lo: Math.min(dayHourStartIndex, dayHourEndIndex),
      hi: Math.max(dayHourStartIndex, dayHourEndIndex),
    };
  }, [dayHourStartIndex, dayHourEndIndex]);

  /** Занятые часы текущего дня: номер часа → название (note) либо null.
   * Служит для штриховки и метки в режиме «День» (note или «Занято»).
   */
  const todayBusyHours = useMemo<Map<number, string | null>>(
    () => busyHours?.get(localIso(value)) ?? new Map<number, string | null>(),
    [busyHours, value],
  );

  /** Все выделенные часы уже заняты — выделение означает удаление.
   * В этом случае подсветка бледно-красная (как при удалении дней в «Месяце»).
   */
  const hourSelectionIsBusyRemoval = useMemo(() => {
    if (!hourSelection) return false;
    for (let i = hourSelection.lo; i <= hourSelection.hi; i += 1) {
      if (!todayBusyHours.has(HOURS[i])) return false;
    }
    return true;
  }, [hourSelection, todayBusyHours]);

  if (viewMode === "day") {
    return (
      <div
        className="select-none"
        style={{ userSelect: "none" }}
        onTouchStart={handleSwipeStart}
        onTouchMove={handleSwipeMove}
        onTouchEnd={handleSwipeEnd}
        onTouchCancel={handleSwipeEnd}
      >
        {/* Заголовок с датой: клик возвращает в режим «Месяц». */}
        <button
          type="button"
          onClick={() => onViewChange?.("month")}
          aria-label="Вернуться к месяцу"
          className="w-full text-left text-3xl font-bold text-gray-900 capitalize mb-4 hover:text-gray-700 transition-colors"
        >
          {dayjs(value).format("D MMMM YYYY")}
        </button>

        {/* Почасовые слоты 08:00 … 22:00: время слева, поле справа.
            Протяжка мышью/пальцем выделяет диапазон часов; по отпусканию
            открывается окно с названием (создаются слоты status="off").
            На мобильных выделение включается long press (300 мс). */}
        <div
          ref={hourGridRef}
          className="rounded-lg border border-gray-200 bg-white overflow-hidden"
          style={{ touchAction: hourTouchAction }}
          onMouseMove={(e) => handleHourMouseMoveGrid(e.clientX, e.clientY)}
          onTouchMove={handleHourTouchMove}
          onTouchEnd={handleHourTouchEnd}
          onTouchCancel={handleHourTouchEnd}
        >
          {HOURS.map((hour, idx) => {
            const label = `${String(hour).padStart(2, "0")}:00`;
            const isSelected = hourSelection !== null && idx >= hourSelection.lo && idx <= hourSelection.hi;
            const isBusyHour = todayBusyHours.has(hour);
            // Название активности (note) занятого часа; при отсутствии — «Занято».
            const busyNote = todayBusyHours.get(hour) ?? null;
            return (
              <div
                key={hour}
                className="flex items-stretch border-b border-gray-200 last:border-b-0"
              >
                <div className="w-20 shrink-0 border-r border-gray-200 px-3 py-3 text-xs font-medium text-gray-500">
                  {label}
                </div>
                <div
                  role="button"
                  tabIndex={0}
                  data-hour-idx={idx}
                  aria-label={`Час ${label}${isBusyHour ? ` (занято: ${busyNote || "нет названия"})` : ""}`}
                  onMouseDown={() => handleHourMouseDown(idx)}
                  onMouseEnter={() => handleHourMouseEnter(idx)}
                  onTouchStart={(e) => handleHourTouchStart(idx, e)}
                  className={[
                    "relative flex flex-1 items-center min-h-[3rem] cursor-pointer transition-colors",
                    isSelected
                      ? hourSelectionIsBusyRemoval
                        ? "bg-red-100 ring-2 ring-inset ring-red-300"
                        : "bg-blue-100 ring-2 ring-inset ring-blue-500"
                      : "bg-white hover:bg-gray-50",
                  ].join(" ")}
                >
                  {/* Занятый час: равномерный серый фон + метка (название или
                      «Занято»). При активном выделении фон скрываем, чтобы
                      подсветка диапазона была однородной. */}
                  {isBusyHour && !isSelected && (
                    <div className="absolute inset-0 pointer-events-none bg-gray-100" />
                  )}
                  {isBusyHour && (
                    <span className="relative px-3 text-[0.6875rem] font-medium text-gray-700 truncate">
                      {busyNote || "Занято"}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      className="select-none"
      style={{ userSelect: "none" }}
      onTouchStart={handleSwipeStart}
      onTouchMove={handleSwipeMove}
      onTouchEnd={handleSwipeEnd}
      onTouchCancel={handleSwipeEnd}
    >
      {/* Заголовок: месяц + стрелки навигации. */}
      <div className="flex items-center justify-between mb-4">
        <span className="text-3xl font-bold text-gray-900 capitalize">
          {dayjs(value).format("MMM")}
        </span>
        {/* Стрелки навигации: скрыты на мобильных (< 768px), где листают свайпом. */}
        <div className="hidden md:flex items-center gap-3">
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

      {/* Сетка 7×6. touch-action: pan-y — свайп пальцем листает страницу,
          а выделение включается удержанием (long press, см. handleTouchStart).
          Во время выделения touch-action переключается на none (dayTouchAction),
          чтобы страница не скроллилась и не мешала выбору диапазона. */}
      <div
        ref={gridRef}
        className="grid grid-cols-7 border-t border-l border-gray-200"
        style={{ touchAction: dayTouchAction, userSelect: "none" }}
        onMouseMove={(e) => handleMouseMoveGrid(e.clientX, e.clientY)}
        onMouseLeave={() => setHoverIdx(null)}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        {cells.map((cell, idx) => {
          const iso = localIso(cell);
          const inMonth = dayjs(cell).month() === month;
          const isToday = iso === todayIso;
          const dayHours = busyHours?.get(iso);
          const busyCount = dayHours?.size ?? 0;
          const isFullyBusy = busyCount >= MONTH_BARS;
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
                // Подсветка равномерная: нет градиента и бледных участков.
                // Если весь диапазон — уже занятые дни, подсветка бледно-красная (удаление).
                isSelected
                  ? selectionIsBusyRemoval
                    ? "bg-red-100 ring-2 ring-inset ring-red-300"
                    : "bg-blue-100 ring-2 ring-inset ring-blue-500"
                  : isHover
                    ? "bg-gray-50"
                    : "bg-white",
              ].join(" ")}
            >
              <div className={`relative z-10 w-fit text-sm ${isToday ? "font-bold text-gray-900" : ""}`}>
                {dayjs(cell).date()}
              </div>
              {/* Полоски занятости по часам: контейнер заполняет всю ячейку дня
                  целиком (absolute inset-0 — от самого верха до низа, без отступа
                  под число). 15 полосок, каждая ровно 1/15 высоты, прижаты
                  вплотную (без gap). Занятый час — серый (#d1d5db), свободный —
                  прозрачный. Если заняты все часы — серый весь столбец (без белых
                  промежутков). Число дня рендерится поверх (relative z-10).
                  Рендерим всегда, чтобы структура дня была стабильной. */}
              <div
                className="absolute inset-0 flex flex-col pointer-events-none"
                aria-hidden={!isFullyBusy}
                title={
                  busyCount > 0
                    ? isFullyBusy
                      ? "Занят весь день"
                      : `Занято часов: ${busyCount} из ${MONTH_BARS}`
                    : undefined
                }
              >
                {HOURS.map((h) => {
                  const isBusyHour = dayHours?.has(h) ?? false;
                  return (
                    <span
                      key={h}
                      className="block w-full flex-1"
                      style={{ backgroundColor: isBusyHour ? "#d1d5db" : "transparent" }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

