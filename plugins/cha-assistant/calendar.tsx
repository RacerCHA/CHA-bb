import { TelegramText } from "./telegram-display";
import { RefreshCw } from "lucide-react";
import { useId, useMemo, useState, type MouseEvent } from "react";
import type { State } from "./contract";
import { eventsOnDay, layoutMonth, mskDay } from "./calendar-layout";
import "./calendar-layout.css";

export { mskDay };
export const dateLabel = (s: string) =>
  new Date(s.length === 10 ? s + "T12:00:00+03:00" : s).toLocaleDateString(
    "ru-RU",
    { timeZone: "Europe/Moscow", day: "numeric", month: "long" },
  );
export const time = (s: string) =>
  new Date(s).toLocaleTimeString("ru-RU", {
    timeZone: "Europe/Moscow",
    hour: "2-digit",
    minute: "2-digit",
  });
function agendaTime(e: State["events"][number], day: string) {
  if (e.allDay) return "Весь день";
  const first = mskDay(new Date(e.start));
  const last = mskDay(new Date(Date.parse(e.end) - 1));
  if (first === last) return time(e.start);
  if (day === first) return "С " + time(e.start);
  if (day === last && time(e.end) !== "00:00") return "До " + time(e.end);
  return "Весь день";
}
export function Agenda({ state, day }: { state: State; day: string }) {
  const events = eventsOnDay(state.events, day);
  const projects = events.filter((e) => e.isProject);
  const parents = new Map(
    state.events.filter((e) => e.isProject).map((e) => [e.id, e]),
  );
  const reminders = state.reminders.filter(
    (r) => !r.done && mskDay(new Date(r.due)) === day,
  );
  const items = [
    ...events
      .filter((e) => !e.isProject)
      .map((e) => ({
        id: e.id,
        title: e.title,
        when: agendaTime(e, day),
        sort: e.allDay ? "" : e.start,
        detail: [
          e.projectId && parents.get(e.projectId)?.title,
          e.place,
          e.sync === "pending" ? "Ожидает Google" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    ...reminders.map((r) => {
      const dayOnly = /^(promise|birthday|birthday-prep|bill):/.test(r.id);
      return {
        id: r.id,
        title: r.title,
        when: dayOnly ? "В течение дня" : time(r.due),
        sort: dayOnly ? "" : r.due,
        detail: "Напоминание",
      };
    }),
  ].sort(
    (a, b) =>
      a.sort.localeCompare(b.sort) || a.title.localeCompare(b.title, "ru"),
  );
  if (!projects.length && !items.length)
    return <p className="pa-empty">На этот день записей нет.</p>;
  return (
    <>
      {projects.map((e) => {
        const endDay = mskDay(
          new Date(
            e.allDay
              ? Date.parse(e.end + "T00:00:00+03:00") - 1
              : Date.parse(e.end) - 1,
          ),
        );
        return (
          <div className="pa-agenda-project" key={e.id}>
            <b>
              <TelegramText text={e.title} />
            </b>
            <span>
              {dateLabel(e.start)} — {dateLabel(endDay)}
            </span>
          </div>
        );
      })}
      {items.length > 0 && (
        <div className="pa-agenda">
          {items.map((i) => (
            <article key={i.id}>
              <time>{i.when}</time>
              <div>
                <b>
                  <TelegramText text={i.title} />
                </b>
                {i.detail && (
                  <small>
                    <TelegramText text={i.detail} />
                  </small>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
export function Month({
  s,
  initialDay,
  onRefresh,
}: {
  s: State;
  initialDay?: string;
  onRefresh?: () => Promise<void>;
}) {
  const today = mskDay(new Date());
  const focusDay =
    initialDay &&
    /^\d{4}-\d{2}-\d{2}$/.test(initialDay) &&
    Number.isFinite(Date.parse(initialDay))
      ? initialDay
      : today;
  const [selected, pick] = useState(focusDay),
    [first, set] = useState(focusDay.slice(0, 7) + "-01"),
    [refreshing, setRefreshing] = useState(false);
  const d = new Date(first + "T12:00:00Z");
  const agendaId = useId();
  const { weeks, markedDays } = useMemo(
    () => layoutMonth(first, s.events, s.reminders),
    [first, s.events, s.reminders],
  );
  const pickSegment = (
    click: MouseEvent<HTMLButtonElement>,
    days: string[],
    column: number,
    span: number,
  ) => {
    let day = column;
    const week = click.currentTarget.parentElement;
    if (click.detail > 0 && week) {
      const bounds = week.getBoundingClientRect();
      const hit = Math.floor(
        ((click.clientX - bounds.left) * 7) / bounds.width,
      );
      day = Math.max(column, Math.min(column + span - 1, hit));
    }
    pick(days[day]);
  };
  const shift = (step: number) => {
    const next = new Date(d);
    next.setUTCMonth(next.getUTCMonth() + step);
    set(next.toISOString().slice(0, 10));
    pick(next.toISOString().slice(0, 10));
  };
  return (
    <div className="pa-calendar">
      <section>
        <header className="pa-line">
          <h2>
            {d.toLocaleDateString("ru-RU", {
              month: "long",
              year: "numeric",
              timeZone: "UTC",
            })}
          </h2>
          <div className="pa-buttons">
            {onRefresh && (
              <button
                title="Обновить календарь"
                aria-label="Обновить календарь"
                disabled={refreshing}
                onClick={async () => {
                  setRefreshing(true);
                  try {
                    await onRefresh();
                  } finally {
                    setRefreshing(false);
                  }
                }}
              >
                <RefreshCw size={14} aria-hidden="true" />
              </button>
            )}
            <button aria-label="Предыдущий месяц" onClick={() => shift(-1)}>
              ‹
            </button>
            <button
              onClick={() => {
                pick(today);
                set(today.slice(0, 7) + "-01");
              }}
            >
              Сегодня
            </button>
            <button aria-label="Следующий месяц" onClick={() => shift(1)}>
              ›
            </button>
          </div>
        </header>
        <div className="pa-month">
          {["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"].map((x) => (
            <small key={x}>{x}</small>
          ))}
          {weeks.map(({ days, segments, laneCount }) => (
            <div
              className="pa-month-week"
              key={days[0]}
              role="group"
              aria-label={`Неделя с ${dateLabel(days[0])}`}
              style={{
                gridTemplateRows: laneCount
                  ? `var(--pa-day-height) repeat(${laneCount}, var(--pa-bar-height))`
                  : "var(--pa-day-height)",
              }}
            >
              {days.map((k, i) => (
                <button
                  key={k}
                  className="pa-month-day"
                  style={{ gridColumn: i + 1, gridRow: "1 / -1" }}
                  onClick={() => pick(k)}
                  aria-controls={agendaId}
                  aria-pressed={selected === k}
                  aria-current={k === today ? "date" : undefined}
                  aria-label={
                    dateLabel(k) + (markedDays.has(k) ? ", есть записи" : "")
                  }
                  data-out={k.slice(0, 7) !== first.slice(0, 7)}
                  data-today={k === today}
                >
                  <span>
                    {Number(k.slice(-2))}
                    {markedDays.has(k) && <i />}
                  </span>
                </button>
              ))}
              {segments.map(
                ({
                  event,
                  firstDay,
                  lastDay,
                  column,
                  span,
                  lane,
                  continuesBefore,
                  continuesAfter,
                }) => {
                  const label = `${event.title}, ${dateLabel(firstDay)} — ${dateLabel(lastDay)}`;
                  return (
                    <button
                      key={event.id}
                      className="pa-month-bar"
                      style={{
                        gridColumn: `${column + 1} / span ${span}`,
                        gridRow: lane + 2,
                      }}
                      data-before={continuesBefore}
                      data-after={continuesAfter}
                      title={label}
                      aria-label={label}
                      aria-controls={agendaId}
                      onClick={(click) =>
                        pickSegment(click, days, column, span)
                      }
                    >
                      {event.title}
                    </button>
                  );
                },
              )}
            </div>
          ))}
        </div>
      </section>
      <section id={agendaId}>
        <h2 aria-live="polite">{dateLabel(selected)}</h2>
        <Agenda state={s} day={selected} />
      </section>
    </div>
  );
}
