import { useEffect, useState } from "react";
import { eventOnDay } from "./calendar-layout";
import { Glyph as Icon } from "./icons";
import { type Life, areas, areaNames } from "./life-contract";
import type { State } from "./contract";
import { mskDay, dateLabel, time } from "./calendar";

const inks = ["#a6aeeb", "#d19bac", "#7fb9cc", "#d7b487", "#9bafcc", "#8ebfaf"];
export function Mast({
  title,
  state,
  today,
  rest,
  toggle,
  activity,
  onCompose,
  openCalendar,
}: {
  title: string;
  state: State;
  today: boolean;
  rest: boolean;
  toggle: () => void;
  activity: () => void;
  onCompose: () => void;
  openCalendar: (day: string) => void;
}) {
  const [now, set] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => set(new Date()), 30000);
    return () => clearInterval(t);
  }, []);
  const day = mskDay(now);
  const projects = today
    ? state.events.filter(
        (e) =>
          e.sync !== "remove" &&
          e.sync !== "gone" &&
          (e.isProject || (e.isShift && !e.projectId)) &&
          eventOnDay(e, day),
      )
    : [];
  return (
    <header
      className={"pa-hero pa-hero-small" + (today ? " pa-daily-mast" : "")}
    >
      <div className="pa-hero-copy">
        <div className="pa-hero-time">
          <span>
            {now.toLocaleDateString("ru-RU", {
              timeZone: "Europe/Moscow",
              weekday: "long",
            })}
          </span>
          <i /> {time(now.toISOString())} МСК
        </div>
        <div className="pa-day-title">
          <h1>{today ? dateLabel(day) : title}</h1>
          {projects.map((p) => (
            <button
              className="pa-project-status"
              key={p.id}
              title={"Открыть в календаре · " + p.title}
              onClick={() => openCalendar(day)}
            >
              <Icon name="CalendarDays" />
              {p.title.replace(/^проект\s*[—–:-]\s*/iu, "")}
            </button>
          ))}
        </div>
        <div className="pa-hero-actions">
          {today && (
            <button
              className={"pa-mode" + (rest ? " is-rest" : "")}
              role="switch"
              aria-checked={rest}
              onClick={toggle}
            >
              <Icon name="Moon" />
              {rest ? "День отдыха" : "Сегодня отдыхаю"}
              <span>
                <i />
              </span>
            </button>
          )}
          {(!today || state.metrics.running > 0) && (
            <button
              className="pa-run"
              onClick={activity}
              title="Показать фоновые процессы"
            >
              <i data-live={state.metrics.running > 0} />
              {state.metrics.running
                ? "В работе · " + state.metrics.running
                : state.sleep.quiet
                  ? "Тишина до " +
                    time(new Date(state.sleep.wake).toISOString())
                  : "Фон свободен"}
            </button>
          )}
          {today && (
            <button className="pa-compose-toggle" onClick={onCompose}>
              <Icon name="Sparkles" />
              Поручить
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
export function WeekPeek({
  s,
  select,
  day,
}: {
  s: State;
  select: (d: string) => void;
  day: string;
}) {
  const today = mskDay(new Date()),
    d = new Date(today + "T12:00:00Z"),
    start = d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000;
  return (
    <div className="pa-peek">
      {Array.from({ length: 7 }, (_, i) => new Date(start + i * 86400000)).map(
        (d) => {
          const k = d.toISOString().slice(0, 10),
            used =
              s.events.some((e) => eventOnDay(e, k)) ||
              s.reminders.some((r) => mskDay(new Date(r.due)) === k);
          return (
            <button
              key={k}
              onClick={() => select(k)}
              aria-label={dateLabel(k)}
              aria-pressed={k === day}
            >
              <small>
                {d.toLocaleDateString("ru-RU", {
                  weekday: "short",
                  timeZone: "UTC",
                })}
              </small>
              <b>{d.getUTCDate()}</b>
              <i data-event={used} />
            </button>
          );
        },
      )}
    </div>
  );
}
export function WeekBalance({ life }: { life: Life }) {
  const values = areas.map((a) =>
    life.plans
      .filter(
        (p) =>
          p.done && p.area === a && p.finished && p.finished >= life.weekStart,
      )
      .reduce((n, p) => n + (p.actual ?? 0), 0),
  );
  const total = values.reduce((n, v) => n + v, 0);
  let at = 0;
  const stops = values.flatMap((v, i) => {
    if (!v) return [];
    const from = at;
    at += (v / total) * 100;
    return [inks[i] + " " + from + "% " + at + "%"];
  });
  return (
    <div className="pa-time-balance">
      <div
        className="pa-wheel"
        role="img"
        aria-label={"Учтено " + total + " минут"}
        style={
          stops.length
            ? { background: "conic-gradient(" + stops.join(",") + ")" }
            : undefined
        }
      >
        <div>
          <strong>{+(total / 60).toFixed(1)}</strong>
          <small>часов</small>
        </div>
      </div>
      <div className="pa-legend">
        {areas.map((a, i) => (
          <div key={a}>
            <i style={{ background: inks[i] }} />
            <span>{areaNames[a]}</span>
            <b>{values[i]} мин</b>
          </div>
        ))}
      </div>
    </div>
  );
}
export function CashPath({ rows }: { rows: { day: string; free: number }[] }) {
  if (rows.length < 2) return null;
  const vals = rows.map((r) => r.free),
    min = Math.min(0, ...vals),
    max = Math.max(0, ...vals, 1),
    span = max - min;
  const days = rows.map((r) => Date.parse(r.day + "T12:00:00Z")),
    period = days.at(-1)! - days[0];
  const x = (i: number) =>
      4 + 292 * (period ? (days[i] - days[0]) / period : i / (rows.length - 1)),
    y = (v: number) => 67 - ((v - min) / span) * 59;
  return (
    <figure className="pa-cash-chart" aria-label="Свободный остаток по датам">
      <svg
        viewBox="0 0 300 76"
        preserveAspectRatio="none"
        role="img"
        aria-label={
          "Минимум " + Math.round(Math.min(...vals) / 100) + " рублей"
        }
      >
        <line
          x1={4}
          y1={y(0)}
          x2={296}
          y2={y(0)}
          stroke="currentColor"
          opacity=".22"
          strokeDasharray="3 3"
        />
        <polyline
          points={vals.map((v, i) => x(i) + "," + y(v)).join(" ")}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {vals.map((v, i) => (
          <circle key={i} cx={x(i)} cy={y(v)} r="2.2" fill="currentColor">
            <title>
              {dateLabel(rows[i].day)} · {Math.round(v / 100)} ₽
            </title>
          </circle>
        ))}
      </svg>
      <figcaption>
        <span>{dateLabel(rows[0].day)}</span>
        <span>{dateLabel(rows.at(-1)!.day)}</span>
      </figcaption>
    </figure>
  );
}
