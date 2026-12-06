import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { formatCompactNumber, PlatformLogo } from '../sketchbook';
import { addDaysToCivilDay } from '../../domain/followerTrends';
import {
  stripRedundantPlatformPrefix,
  type CalendarDayEntry,
  type CalendarPageData,
  type MonthGridCell,
} from '../../domain/publishCalendar';

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const;
const GRID_GAP_PX = 5;
const CELL_HEADER_OVERHEAD_PX = 31;
const CHIP_ROW_STEP_PX = 22;

interface MasterTopicChip {
  key: string;
  kind: 'published' | 'scheduled';
  title: string;
  platforms: string[];
  primaryEntry: CalendarDayEntry;
  entries: CalendarDayEntry[];
  totalViews: number | null;
}

function groupDayMasterTopics(entries: CalendarDayEntry[]): MasterTopicChip[] {
  const groups: MasterTopicChip[] = [];
  const indexByKey = new Map<string, number>();

  for (const entry of entries) {
    const displayTitle = stripRedundantPlatformPrefix(entry.title);
    const normTitle = displayTitle.trim().toLowerCase();
    const key =
      entry.kind === 'scheduled'
        ? `sched::${entry.scheduleId}`
        : entry.reconciledScheduleId
          ? `pub-sched::${entry.reconciledScheduleId}`
          : `${entry.kind}::${normTitle}`;
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, groups.length);
      groups.push({
        key: entry.id,
        kind: entry.kind,
        title:
          entry.kind === 'scheduled'
            ? stripRedundantPlatformPrefix(entry.schedule.title)
            : displayTitle,
        platforms: [entry.platform],
        primaryEntry: entry,
        entries: [entry],
        totalViews: entry.kind === 'published' ? entry.views : null,
      });
    } else {
      const grp = groups[existingIdx];
      grp.entries.push(entry);
      if (!grp.platforms.includes(entry.platform)) {
        grp.platforms.push(entry.platform);
      }
      if (entry.kind === 'published' && entry.views !== null) {
        grp.totalViews = (grp.totalViews ?? 0) + entry.views;
      }
    }
  }
  return groups;
}

export interface ScheduleCalendarGridProps {
  calendarData: CalendarPageData;
  selectedDay: string;
  onSelectDay: (day: string) => void;
  onQuickAddDay: (day: string) => void;
  onActivateEntry: (entry: CalendarDayEntry) => void;
  onMoveScheduleDay?: (scheduleId: string, targetDay: string) => void | Promise<void>;
  onDropBenchmarkIdea?: (
    videoId: string,
    targetDay: string,
    silentCreate: boolean,
  ) => void | Promise<void>;
}

export function ScheduleCalendarGrid({
  calendarData,
  selectedDay,
  onSelectDay,
  onQuickAddDay,
  onActivateEntry,
  onMoveScheduleDay,
  onDropBenchmarkIdea,
}: ScheduleCalendarGridProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const weekRows = Math.max(4, Math.ceil(calendarData.cells.length / 7));
  const [fitRows, setFitRows] = useState<number>(() => (weekRows >= 6 ? 3 : 4));
  const [draggingScheduleId, setDraggingScheduleId] = useState<string | null>(null);
  const [dropTargetDay, setDropTargetDay] = useState<string | null>(null);

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;

    const recompute = () => {
      const h = el.getBoundingClientRect().height;
      if (h <= 0) return;
      const cellH = (h - GRID_GAP_PX * Math.max(0, weekRows - 1)) / weekRows;
      const available = cellH - CELL_HEADER_OVERHEAD_PX;
      const computed = Math.max(
        1,
        Math.min(6, Math.floor((available + 3) / CHIP_ROW_STEP_PX)),
      );
      setFitRows((prev) => (prev === computed ? prev : computed));
    };

    recompute();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [weekRows]);

  const handleGridKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    let offset = 0;
    if (e.key === 'ArrowLeft') offset = -1;
    else if (e.key === 'ArrowRight') offset = 1;
    else if (e.key === 'ArrowUp') offset = -7;
    else if (e.key === 'ArrowDown') offset = 7;
    else if (e.key === 'Enter') {
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('button, a, input, select, textarea')
      ) {
        return;
      }
      const entries = calendarData.dayMap.get(selectedDay) ?? [];
      if (entries.length > 0) {
        e.preventDefault();
        const firstPublished = entries.find((item) => item.kind === 'published');
        onActivateEntry(firstPublished ?? entries[0]);
      }
      return;
    } else {
      return;
    }

    e.preventDefault();
    onSelectDay(addDaysToCivilDay(selectedDay, offset));
  };

  const renderCell = (cell: MonthGridCell) => {
    const isSelected = cell.day === selectedDay;
    const isDropTarget = dropTargetDay === cell.day;
    const topicChips = groupDayMasterTopics(cell.entries);
    const hasOverflow = topicChips.length > fitRows;
    const visibleChipCount = hasOverflow ? Math.max(0, fitRows - 1) : topicChips.length;
    const shown = topicChips.slice(0, visibleChipCount);
    const hidden = topicChips.slice(visibleChipCount);
    const overflow = hidden.reduce((sum, g) => sum + g.entries.length, 0);

    let overflowPlatforms: string[] = [];
    if (overflow > 0) {
      const shownSet = new Set(shown.flatMap((g) => g.platforms));
      const unseen: string[] = [];
      const seenAlready: string[] = [];
      const dedupe = new Set<string>();
      for (const grp of hidden) {
        for (const plat of grp.platforms) {
          if (dedupe.has(plat)) continue;
          dedupe.add(plat);
          if (!shownSet.has(plat)) {
            unseen.push(plat);
          } else {
            seenAlready.push(plat);
          }
        }
      }
      overflowPlatforms = [...unseen, ...seenAlready].slice(0, 6);
    }

    return (
      <div
        key={cell.day}
        role="gridcell"
        aria-selected={isSelected}
        className="wb-calendar-cell"
        data-in-month={cell.inCurrentMonth ? 'true' : 'false'}
        data-future={cell.isFuture ? 'true' : 'false'}
        data-selected={isSelected ? 'true' : 'false'}
        data-drop-target={isDropTarget ? 'true' : 'false'}
        data-testid={`calendar-cell-${cell.day}`}
        onClick={() => onSelectDay(cell.day)}
        onDragOver={(e) => {
          if (!onMoveScheduleDay && !onDropBenchmarkIdea) return;
          e.preventDefault();
          if (dropTargetDay !== cell.day) {
            setDropTargetDay(cell.day);
          }
        }}
        onDragLeave={() => {
          if (dropTargetDay === cell.day) {
            setDropTargetDay(null);
          }
        }}
        onDrop={(e) => {
          if (!onMoveScheduleDay && !onDropBenchmarkIdea) return;
          e.preventDefault();
          setDropTargetDay(null);
          const transferred = e.dataTransfer?.getData('text/plain') || draggingScheduleId;
          setDraggingScheduleId(null);
          if (!transferred) return;
          if (transferred.startsWith('bench:')) {
            const videoId = transferred.slice('bench:'.length).trim();
            if (videoId) {
              void onDropBenchmarkIdea?.(videoId, cell.day, Boolean(e.altKey));
            }
          } else {
            void onMoveScheduleDay?.(transferred, cell.day);
          }
        }}
      >
        <div className="wb-cell-head">
          <span
            className="wb-cell-day-num tabular-nums"
            data-today={cell.isToday ? 'true' : 'false'}
          >
            {cell.dayNumber}
          </span>
          {cell.totalPlays > 0 ? (
            <span className="wb-cell-plays tabular-nums">
              ▶ {formatCompactNumber(cell.totalPlays)}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className="wb-cell-quick-add"
          aria-label={`在 ${cell.day} 新建排期`}
          data-testid={`calendar-quick-add-${cell.day}`}
          onClick={(e) => {
            e.stopPropagation();
            onSelectDay(cell.day);
            onQuickAddDay(cell.day);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.stopPropagation();
            }
          }}
        >
          +
        </button>

        <div
          className="wb-cell-entries"
          data-single={topicChips.length === 1 ? 'true' : 'false'}
        >
          {shown.map((chip) => {
            const entry = chip.primaryEntry;
            const isScheduled = entry.kind === 'scheduled';
            const isMasterTopic = chip.entries.length >= 2;
            const platListLabel = chip.platforms.join(' / ');
            return (
              <div
                key={chip.key}
                className="wb-cell-chip"
                data-kind={chip.kind}
                data-master-topic={isMasterTopic ? 'true' : 'false'}
                draggable={isScheduled && Boolean(onMoveScheduleDay)}
                title={
                  chip.kind === 'published' && chip.totalViews !== null
                    ? `${platListLabel} · ${chip.title} (${formatCompactNumber(chip.totalViews)} 播放)`
                    : isScheduled
                      ? `${platListLabel} · ${chip.title}（可拖拽改期，双击编辑）`
                      : `${platListLabel} · ${chip.title}`
                }
                onDragStart={(e) => {
                  if (!isScheduled) return;
                  setDraggingScheduleId(entry.scheduleId);
                  try {
                    e.dataTransfer.setData('text/plain', entry.scheduleId);
                    e.dataTransfer.effectAllowed = 'move';
                  } catch {
                    // ignore in jsdom
                  }
                }}
                onDragEnd={() => {
                  setDraggingScheduleId(null);
                  setDropTargetDay(null);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  onActivateEntry(entry);
                }}
              >
                <span className="wb-cell-chip-logos">
                  {chip.platforms.slice(0, 4).map((plat) => (
                    <PlatformLogo key={plat} platform={plat} size={11} />
                  ))}
                </span>
                <span className="wb-cell-chip-title">{chip.title}</span>
              </div>
            );
          })}

          {overflow > 0 ? (
            <div
              className="wb-cell-overflow-row tabular-nums"
              data-testid={`calendar-overflow-${cell.day}`}
              title={`其余 ${overflow} 条：${overflowPlatforms.join('、')}`}
            >
              <span className="wb-cell-overflow-logos">
                {overflowPlatforms.map((plat) => (
                  <PlatformLogo key={plat} platform={plat} size={11} />
                ))}
              </span>
              <span className="wb-cell-overflow-count">
                {shown.length === 0 ? `共 ${overflow} 条` : `+${overflow} 条`}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    );
  };

  const dynamicRowTemplate = (() => {
    const rows: string[] = [];
    for (let w = 0; w < weekRows; w++) {
      const slice = calendarData.cells.slice(w * 7, w * 7 + 7);
      const hasActivity = slice.some((c) => c.entries.length > 0 || c.isToday);
      const allFutureEmpty = slice.length > 0 && slice.every((c) => c.isFuture && c.entries.length === 0);
      if (hasActivity) {
        rows.push('minmax(96px, 1.35fr)');
      } else if (allFutureEmpty) {
        rows.push('minmax(66px, 0.85fr)');
      } else {
        rows.push('minmax(76px, 1fr)');
      }
    }
    return rows.join(' ');
  })();

  return (
    <div className="wb-calendar-shell">
      <div className="wb-calendar-weekdays" aria-hidden="true">
        {WEEKDAYS.map((wd) => (
          <div key={wd} className="wb-calendar-weekday">
            {wd}
          </div>
        ))}
      </div>
      <div
        ref={gridRef}
        role="grid"
        tabIndex={0}
        aria-label="发布排期月历"
        className="wb-calendar-grid"
        style={
          {
            '--cal-weeks': weekRows,
            gridTemplateRows: dynamicRowTemplate,
          } as CSSProperties
        }
        onKeyDown={handleGridKeyDown}
        data-testid="schedule-calendar-grid"
      >
        {calendarData.cells.map(renderCell)}
      </div>
    </div>
  );
}
