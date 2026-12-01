import type { State } from "./contract";

type CalendarEvent = State["events"][number];
const dayMs = 86_400_000;
const moscowDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export const mskDay = (date: Date) => moscowDate.format(date);
const dayIndex = (key: string) => Date.parse(key + "T00:00:00Z") / dayMs;
const dayKey = (index: number) =>
  new Date(index * dayMs).toISOString().slice(0, 10);

// Calendar dates use [start, end), just like the original Google event.
function eventDays(event: CalendarEvent) {
  if (event.allDay) {
    const start = dayIndex(event.start),
      end = dayIndex(event.end);
    return start < end ? { start, end } : null;
  }
  const start = Date.parse(event.start),
    end = Date.parse(event.end);
  if (!(start < end)) return null;
  return {
    start: dayIndex(mskDay(new Date(start))),
    end: dayIndex(mskDay(new Date(end - 1))) + 1,
  };
}

export function eventOnDay(event: CalendarEvent, day: string) {
  const index = dayIndex(day);
  const range = eventDays(event);
  return !!range && range.start <= index && index < range.end;
}

export function eventsOnDay(events: CalendarEvent[], day: string) {
  return events.filter((event) => eventOnDay(event, day));
}

type Segment = {
  event: CalendarEvent;
  firstDay: string;
  lastDay: string;
  column: number;
  span: number;
  lane: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
};

export function layoutMonth(
  first: string,
  events: CalendarEvent[],
  reminders: State["reminders"],
) {
  const mondayOffset = (new Date(first + "T00:00:00Z").getUTCDay() + 6) % 7;
  const gridStart = dayIndex(first) - mondayOffset;
  const gridEnd = gridStart + 42;
  const weeks = Array.from({ length: 6 }, (_, week) => ({
    days: Array.from({ length: 7 }, (_, day) =>
      dayKey(gridStart + 7 * week + day),
    ),
    segments: [] as Segment[],
    laneCount: 0,
  }));
  const markedDays = new Set(reminders.map((r) => mskDay(new Date(r.due))));
  const ranges = events.flatMap((event) => {
    const range = eventDays(event);
    if (!range || range.end <= gridStart || range.start >= gridEnd) return [];
    if (
      event.projectId ||
      (range.end === range.start + 1 && !event.isProject)
    ) {
      for (
        let i = Math.max(range.start, gridStart);
        i < Math.min(range.end, gridEnd);
        i++
      )
        markedDays.add(dayKey(i));
      return [];
    }
    return [{ event, ...range }];
  });
  ranges.sort(
    (a, b) =>
      a.start - b.start ||
      b.end - a.end ||
      a.event.id.localeCompare(b.event.id),
  );

  // Assign the lane to the entire event before cutting it at week boundaries.
  const laneEnds: number[] = [];
  for (const { event, start, end } of ranges) {
    const free = laneEnds.findIndex((occupiedUntil) => occupiedUntil <= start);
    const lane = free < 0 ? laneEnds.length : free;
    laneEnds[lane] = end;
    const visibleEnd = Math.min(end, gridEnd);
    let cursor = Math.max(start, gridStart);
    while (cursor < visibleEnd) {
      const weekNumber = Math.floor((cursor - gridStart) / 7);
      const week = weeks[weekNumber];
      const column = (cursor - gridStart) % 7;
      const next = Math.min(cursor + 7 - column, visibleEnd);
      week.segments.push({
        event,
        firstDay: dayKey(start),
        lastDay: dayKey(end - 1),
        column,
        span: next - cursor,
        lane,
        continuesBefore: cursor > start,
        continuesAfter: next < end,
      });
      week.laneCount = Math.max(week.laneCount, lane + 1);
      cursor = next;
    }
  }
  return { weeks, markedDays };
}
