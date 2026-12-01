import {
  TelegramChat,
  TelegramMarkdown,
  TelegramSource,
  TelegramText,
} from "./telegram-display";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Flag, GripVertical } from "lucide-react";
import {
  experimental_useRpcQuery as query,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { contract, laneNames, type State } from "./contract";
import { type Life } from "./life-contract";
import {
  dayTasks,
  lastJobResult,
  archiveTasks,
  dayOnlyReminder,
  columns,
  canMoveTask,
  type Column,
  type BoardTask,
} from "./day-tasks";
import { dateLabel, mskDay, time } from "./calendar";
import { QuickFinance } from "./life-ui";

type Act = (fn: () => Promise<unknown>, success?: string) => Promise<void>;
type Go = (
  pane: "planner" | "drafts" | "calendar" | "finance",
  selected?: string,
) => void;

function Sources({ links }: { links: { label: string; url: string }[] }) {
  return (
    <div className="pa-day-sources">
      {links
        .filter((l) => /^(?:https?|tg):\/\//i.test(l.url))
        .map((l, i) => (
          <TelegramSource key={i} url={l.url} label={l.label} />
        ))}
    </div>
  );
}

const dragType = "application/x-cha-assistant-task";
type Move = (item: BoardTask, column: Column) => void;

function touchDestination(handle: HTMLElement, x: number, y: number) {
  const lane = handle.ownerDocument
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>("[data-column]");
  if (!lane || lane.closest(".pa-board") !== handle.closest(".pa-board"))
    return;
  return columns.find((c) => c.id === lane.dataset.column)?.id;
}

function TaskCard({
  item,
  today,
  go,
  move,
  drag,
  hover,
  busy,
  act,
}: {
  item: BoardTask;
  today: string;
  go: Go;
  move: Move;
  drag: (id: string | null) => void;
  hover: (column: Column | null) => void;
  busy: boolean;
  act: Act;
}) {
  const nav = useBbNavigate(),
    rpc = useRpc<typeof contract>(),
    [open, show] = useState(false),
    [chooseColumn, choose] = useState(false),
    startedOnControl = useRef(false),
    touch = useRef<{ x: number; y: number; moving: boolean } | null>(null),
    suppressClick = useRef(false),
    details = useId();
  const destinations = columns.filter((c) => canMoveTask(item, c.id));
  const movable = destinations.length > 0 && !busy;
  return (
    <article
      className="pa-task-card"
      data-task={item.id}
      data-movable={movable}
      data-important={!!item.important}
      data-open={open}
      draggable={movable}
      onPointerDownCapture={(e) => {
        startedOnControl.current = !!(e.target as Element).closest(
          "button,select,label,a",
        );
      }}
      onDragStart={(e) => {
        if (!movable || startedOnControl.current) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(dragType, item.id);
        drag(item.id);
      }}
      onDragEnd={() => drag(null)}
    >
      <div className="pa-task-heading">
        <div className="pa-task-labels">
          <span className="pa-task-label">{item.label}</span>
          {item.important && (
            <strong className="pa-task-important">Важно</strong>
          )}
        </div>
        {(item.planKey || item.commitmentId) && (
          <button
            className="pa-priority-toggle"
            aria-label={
              (item.important ? "Снять метку важности" : "Отметить важным") +
              " · " +
              item.title
            }
            title={item.important ? "Снять метку важности" : "Отметить важным"}
            aria-pressed={!!item.important}
            disabled={busy}
            onClick={() =>
              act(
                () =>
                  rpc.call("boardPriority", {
                    entity: item.planKey ? "plan" : "commitment",
                    id: (item.planKey || item.commitmentId)!,
                    important: !item.important,
                  }),
                item.important
                  ? "Метка важности снята"
                  : "Дело отмечено важным",
              )
            }
          >
            <Flag
              size={15}
              fill={item.important ? "currentColor" : "none"}
              aria-hidden="true"
            />
          </button>
        )}
        <button
          className="pa-task-toggle"
          aria-label={
            (open ? "Свернуть" : "Раскрыть") + " детали: " + item.title
          }
          aria-expanded={open}
          aria-controls={details}
          onClick={() => show(!open)}
        >
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      </div>
      <b className="pa-task-title">
        <TelegramText text={item.title} />
      </b>
      {item.day && (
        <time
          dateTime={item.at ?? item.day}
          data-overdue={item.day < today && item.column !== "done"}
        >
          {item.day === today ? "Сегодня" : dateLabel(item.day)}
          {item.at && " · " + time(item.at)}
        </time>
      )}
      {!!destinations.length && (
        <div
          className="pa-move-control"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              choose(false);
              e.currentTarget.querySelector("button")?.focus();
            }
          }}
        >
          <button
            className="pa-move-trigger"
            aria-label={"Переместить: " + item.title}
            aria-expanded={chooseColumn}
            disabled={busy}
            onPointerDown={(e) => {
              suppressClick.current = false;
              if (e.pointerType === "mouse" || !movable) return;
              touch.current = { x: e.clientX, y: e.clientY, moving: false };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              const gesture = touch.current;
              if (!gesture) return;
              if (!gesture.moving) {
                if (
                  Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) < 8
                )
                  return;
                gesture.moving = true;
                choose(false);
                drag(item.id);
              }
              const scroller = e.currentTarget.closest<HTMLElement>(".pa");
              if (scroller) {
                const bounds = scroller.getBoundingClientRect();
                if (
                  e.clientY >
                  Math.min(bounds.bottom, window.innerHeight) - 40
                )
                  scroller.scrollBy(0, 24);
                if (e.clientY < Math.max(0, bounds.top) + 40)
                  scroller.scrollBy(0, -24);
              }
              const target = touchDestination(
                e.currentTarget,
                e.clientX,
                e.clientY,
              );
              hover(target && canMoveTask(item, target) ? target : null);
            }}
            onPointerUp={(e) => {
              if (touch.current?.moving) {
                suppressClick.current = true;
                const target = touchDestination(
                  e.currentTarget,
                  e.clientX,
                  e.clientY,
                );
                drag(null);
                if (target && canMoveTask(item, target)) move(item, target);
              }
              touch.current = null;
            }}
            onPointerCancel={() => {
              touch.current = null;
              drag(null);
            }}
            onClick={() => {
              if (!suppressClick.current) choose(!chooseColumn);
              suppressClick.current = false;
            }}
          >
            <GripVertical size={14} aria-hidden="true" /> Переместить
          </button>
          {chooseColumn && (
            <div
              className="pa-move-options"
              role="group"
              aria-label="В какую колонку"
            >
              {destinations.map((c) => (
                <button
                  key={c.id}
                  disabled={busy}
                  onClick={() => {
                    choose(false);
                    move(item, c.id);
                  }}
                >
                  {c.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div id={details} className="pa-task-detail" hidden={!open}>
        {item.detail && (
          <p>
            <TelegramText text={item.detail} />
          </p>
        )}
        {item.source &&
          item.source !== item.detail &&
          !item.links?.some((l) => l.url === item.source) &&
          (/^(?:https?|tg):\/\//i.test(item.source) ? (
            <Sources links={[{ label: "Источник", url: item.source }]} />
          ) : (
            <small>
              <TelegramText text={item.source} />
            </small>
          ))}
        {item.links && <Sources links={item.links} />}
        {item.evidence
          ?.filter((source) => !item.links?.some((l) => l.url === source))
          .map((source) => (
            <small key={source}>
              <TelegramText text={source} />
            </small>
          ))}
        {item.reminders?.map((r) => (
          <div className="pa-task-reminder" key={r.id}>
            <small>
              Напоминание · {dateLabel(r.due)}
              {!dayOnlyReminder(r.id) && " в " + time(r.due)}
            </small>
            {r.detail &&
              r.detail !== item.detail &&
              r.detail !== item.source && (
                <p>
                  <TelegramText text={r.detail} />
                </p>
              )}
          </div>
        ))}
        {item.column !== "done" && canMoveTask(item, "done") && (
          <button disabled={busy} onClick={() => move(item, "done")}>
            {item.column === "answer" ? "Решено" : "Готово"}
          </button>
        )}
        {item.commitmentId && item.column !== "done" && (
          <ReminderForm act={act} task={item} />
        )}
        {item.thread && (
          <button onClick={() => nav.toThread(item.thread!)}>
            Открыть тред ↗
          </button>
        )}
        {item.planKey && (
          <button onClick={() => go("planner")}>Личный план ↗</button>
        )}
      </div>
    </article>
  );
}

function TaskBoard({
  items,
  today,
  go,
  act,
  life,
  lifeFailed,
}: {
  items: BoardTask[];
  today: string;
  go: Go;
  act: Act;
  life?: Life;
  lifeFailed?: boolean;
}) {
  const rpc = useRpc<typeof contract>();
  const [dragged, drag] = useState<string | null>(null),
    [over, hover] = useState<Column | null>(null);
  const [busy, markBusy] = useState<string | null>(null),
    lock = useRef(false);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem("cha-assistant-board-open") !== "false";
    } catch {
      return true;
    }
  });
  const [recentMove, setRecentMove] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Partial<Record<Column, boolean>>>(
    {},
  );
  const [archiveOpen, showArchive] = useState(false),
    [archiveLimit, setArchiveLimit] = useState(10);
  const archive = query({
    contract,
    method: "boardArchive",
    input: {},
    enabled: open && archiveOpen,
  });
  const archived =
    archiveOpen && archive.data ? archiveTasks(archive.data, today) : [];
  const dragging =
    items.find((item) => item.id === dragged) ??
    archived.find((item) => item.id === dragged);
  const card = (item: BoardTask) => (
    <TaskCard
      key={item.id}
      item={item}
      today={today}
      go={go}
      move={move}
      drag={setDrag}
      hover={hover}
      busy={!!busy}
      act={act}
    />
  );
  async function move(item: BoardTask, column: Column) {
    if (lock.current || !canMoveTask(item, column)) return;
    lock.current = true;
    markBusy(item.id);
    try {
      await act(
        async () => {
          if (item.planKey)
            await rpc.call("movePlan", {
              key: item.planKey,
              column,
              day: today,
            });
          else if (item.commitmentId)
            await rpc.call("moveCommitment", { id: item.commitmentId, column });
          setRecentMove(item.id);
        },
        "Перемещено в «" + columns.find((c) => c.id === column)?.title + "»",
      );
    } finally {
      lock.current = false;
      markBusy(null);
    }
  }
  function setDrag(id: string | null) {
    drag(id);
    hover(null);
  }
  return (
    <details
      className="pa-section pa-fold pa-board"
      open={open}
      onToggle={(e) => {
        const value = e.currentTarget.open;
        setOpen(value);
        try {
          localStorage.setItem("cha-assistant-board-open", String(value));
        } catch {}
      }}
    >
      <summary>Все дела</summary>
      <div className="pa-fold-body">
        <div className="pa-board-tools">
          <button className="pa-more" onClick={() => go("planner")}>
            Личный план ↗
          </button>
          <ReminderForm act={act} />
        </div>
        {!life && (
          <p role="status">
            {lifeFailed ? "Личный план недоступен" : "Загружаю личный план…"}
          </p>
        )}
        <div className="pa-board-lanes">
          {columns.map((c) => {
            const lane = items.filter((item) => item.column === c.id);
            const preview = lane.filter(
              (item, i) => i < 2 || item.id === recentMove,
            );
            return (
              <section
                className="pa-board-lane"
                data-column={c.id}
                key={c.id}
                data-can-drop={!!dragging && canMoveTask(dragging, c.id)}
                data-over={over === c.id}
                onDragOver={(e) => {
                  if (!dragging || !canMoveTask(dragging, c.id)) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  hover(c.id);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    hover(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const id = e.dataTransfer.getData(dragType);
                  setDrag(null);
                  if (id && id === dragged && dragging)
                    void move(dragging, c.id);
                }}
              >
                <h3>
                  <i />
                  {c.title}
                  <span>{lane.length}</span>
                </h3>
                {!lane.length && <p className="pa-lane-empty">{c.empty}</p>}
                {(expanded[c.id] ? lane : preview).map(card)}
                {lane.length > preview.length && (
                  <button
                    className="pa-more"
                    aria-expanded={!!expanded[c.id]}
                    onClick={() =>
                      setExpanded((current) => ({
                        ...current,
                        [c.id]: !current[c.id],
                      }))
                    }
                  >
                    {expanded[c.id]
                      ? "Свернуть список"
                      : "Ещё " + (lane.length - preview.length)}
                  </button>
                )}
                {c.id === "done" && (
                  <div className="pa-task-archive">
                    <button
                      className="pa-more"
                      aria-expanded={archiveOpen}
                      onClick={() => {
                        showArchive(!archiveOpen);
                        setArchiveLimit(10);
                      }}
                    >
                      {archiveOpen ? "Скрыть архив" : "Архив завершённых"}
                    </button>
                    {archiveOpen && (
                      <>
                        {archive.error && (
                          <p role="status">
                            Не удалось обновить архив.{" "}
                            <button
                              className="pa-more"
                              onClick={() => void archive.refetch()}
                            >
                              Повторить
                            </button>
                          </p>
                        )}
                        {!archive.error && !archive.data && (
                          <p role="status">Загружаю архив…</p>
                        )}
                        {archive.data && !archived.length && (
                          <p className="pa-lane-empty">
                            Ранее завершённых дел нет.
                          </p>
                        )}
                        {archived.slice(0, archiveLimit).map(card)}
                        {archived.length > archiveLimit && (
                          <button
                            className="pa-more"
                            onClick={() =>
                              setArchiveLimit((limit) => limit + 10)
                            }
                          >
                            Показать ещё
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </details>
  );
}

function ReminderForm({ act, task }: { act: Act; task?: BoardTask }) {
  const rpc = useRpc<typeof contract>();
  const [open, show] = useState(false);
  return (
    <div>
      <button
        className="pa-more"
        aria-expanded={open}
        onClick={() => show(!open)}
      >
        {open ? "Скрыть форму" : "Добавить напоминание"}
      </button>
      {open && (
        <form
          className="pa-form"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void act(async () => {
              await rpc.call("remind", {
                title: task
                  ? task.title.slice(0, 300)
                  : String(data.get("title")).trim(),
                due: new Date(
                  String(data.get("due")) + ":00+03:00",
                ).toISOString(),
                important: true,
                detail: (task?.detail ?? "").slice(0, 4000),
                source: (task?.source || "владелец · рабочий стол").slice(0, 500),
                commitmentId: task?.commitmentId,
              });
              show(false);
            }, "Напоминание сохранено");
          }}
        >
          {!task && (
            <label>
              О чём напомнить
              <input required name="title" autoFocus maxLength={300} />
            </label>
          )}
          <label>
            Когда, по Москве
            <input
              type="datetime-local"
              name="due"
              required
              autoFocus={!!task}
            />
          </label>
          <button className="pa-primary">Сохранить</button>
        </form>
      )}
    </div>
  );
}

function ReportContent({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null),
    content = useRef<HTMLDivElement>(null);
  const [expanded, expand] = useState(false),
    [long, setLong] = useState(false);
  const id = useId();
  useEffect(() => {
    if (expanded || !viewport.current || !content.current) return;
    const measure = () => {
      if (viewport.current)
        setLong(
          viewport.current.scrollHeight > viewport.current.clientHeight + 2,
        );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <div className="pa-report-content">
      <div
        ref={viewport}
        id={id}
        className="pa-report-window"
        data-expanded={expanded}
        tabIndex={long && !expanded ? 0 : undefined}
        role="region"
        aria-label="Текст отчёта"
      >
        <div ref={content}>{children}</div>
      </div>
      {long && (
        <button
          className="pa-more"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          {expanded ? "Свернуть отчёт" : "Развернуть отчёт целиком"}
        </button>
      )}
    </div>
  );
}

function ReportView({
  s,
  act,
  fallback,
}: {
  s: State;
  act: Act;
  fallback?: State["jobs"][number];
}) {
  const [id, choose] = useState(""),
    nav = useBbNavigate(),
    rpc = useRpc<typeof contract>();
  const r = s.reports.find((report) => report.id === id) ?? s.reports[0];
  const body = r?.text.trim() || fallback?.result.trim();
  const thread = r?.thread ?? fallback?.thread;
  const created = r?.created ?? fallback?.finishedAt ?? fallback?.created;
  const noticeIds = new Set(r?.noticeIds);
  const unread = s.notices.filter(
    (n) =>
      !n.seen &&
      (noticeIds.has(n.id) ||
        (fallback && n.id.startsWith("job:" + fallback.id + ":done:"))),
  );
  return (
    <section className="pa-section pa-digest">
      <header className="pa-digest-head">
        <div>
          <h2>
            {r && r !== s.reports[0] ? "Отчёт из архива" : "Последний отчёт"}
          </h2>
          {created != null && (
            <small>
              <time dateTime={new Date(created).toISOString()}>
                {dateLabel(new Date(created).toISOString())} ·{" "}
                {time(new Date(created).toISOString())} МСК
              </time>
            </small>
          )}
        </div>
        {s.reports.length > 1 && (
          <select
            aria-label="Выбрать отчёт"
            value={r.id}
            onChange={(e) =>
              choose(e.target.value === s.reports[0].id ? "" : e.target.value)
            }
          >
            {s.reports.map((report) => (
              <option key={report.id} value={report.id}>
                {dateLabel(new Date(report.created).toISOString())} ·{" "}
                {report.title} · {time(new Date(report.created).toISOString())}
              </option>
            ))}
          </select>
        )}
      </header>
      {body ? (
        <ReportContent key={r?.id ?? fallback?.id}>
          <TelegramMarkdown content={body} />
        </ReportContent>
      ) : r?.sections.length ? (
        <ReportContent key={r.id}>
          {r.sections.map((section, i) => (
            <section key={i}>
              <h3>{section.title}</h3>
              {section.items.map((item, n) => (
                <div key={n}>
                  <TelegramMarkdown
                    content={
                      item.text ||
                      [item.headline, item.detail].filter(Boolean).join("\n\n")
                    }
                  />
                  <Sources links={item.links} />
                </div>
              ))}
            </section>
          ))}
        </ReportContent>
      ) : (
        <p className="pa-rem-empty">Здесь появится первый отчёт ассистента.</p>
      )}
      {(thread || unread.length > 0) && (
        <footer className="pa-report-foot">
          {thread && (
            <button onClick={() => nav.toThread(thread)}>Открыть тред ↗</button>
          )}
          {!!unread.length && (
            <button
              onClick={() =>
                act(async () => {
                  for (const n of unread) await rpc.call("read", { id: n.id });
                }, "Отчёт прочитан")
              }
            >
              Отметить прочитанным
            </button>
          )}
        </footer>
      )}
    </section>
  );
}
function Notices({ notices, act }: { notices: State["notices"]; act: Act }) {
  const rpc = useRpc<typeof contract>(),
    [all, showAll] = useState(false);
  if (!notices.length) return null;
  const unread = notices.filter((n) => !n.seen).length;
  return (
    <section className="pa-section pa-day-notices">
      <header className="pa-line">
        <h2>Уведомления</h2>
        {unread > 0 && <small>Непрочитано · {unread}</small>}
      </header>
      {(all ? notices : notices.slice(0, 2)).map((n) => (
        <details
          className="pa-item"
          key={n.id}
          onToggle={(e) => {
            if (e.currentTarget.open && !n.seen)
              void act(() => rpc.call("read", { id: n.id }));
          }}
        >
          <summary>
            <b>
              {!n.seen && <i className="pa-dot" />}
              <TelegramText text={n.title} />
            </b>
            <small>{dateLabel(new Date(n.created).toISOString())}</small>
          </summary>
          <p className="pa-pre">
            <TelegramText text={n.body} />
          </p>
        </details>
      ))}
      {notices.length > 2 && (
        <button className="pa-more" onClick={() => showAll(!all)}>
          {all ? "Свернуть" : "Все уведомления"}
        </button>
      )}
    </section>
  );
}

const jobStatus: Record<string, string> = {
  queued: "В очереди",
  starting: "Запускается",
  running: "В работе",
  done: "Готово",
  error: "Нужна проверка",
  waiting: "Ждёт ответа",
  closed: "Закрыто",
};

function ActivityFoot({ s }: { s: State }) {
  const nav = useBbNavigate(),
    c = s.workCounts,
    agents = c.subagents;
  const partial = !!(agents.pendingThreads || agents.unavailableThreads);
  return (
    <details className="pa-day-foot">
      <summary>
        <span>
          <i data-live={s.metrics.running > 0} />
          Работа ассистента
        </span>
      </summary>
      <div className="pa-foot-body">
        <small>
          Поручений выполнено · {c.completed}
          <em />
          Завершено субагентов · {partial ? "≥ " : ""}
          {agents.completed}
          {s.metrics.running > 0 && " · в работе " + s.metrics.running}
        </small>
        <div className="pa-counts">
          {Object.entries(laneNames).map(([key, label]) => (
            <span key={key}>
              {label}
              <b>{c.byLane[key as keyof typeof c.byLane]}</b>
            </span>
          ))}
        </div>
        {c.byExecutor.length > 0 && (
          <small>
            Модели при запуске ·{" "}
            {c.byExecutor.map((x) => x.name + " × " + x.count).join(" · ")}
          </small>
        )}
        {partial && (
          <small>
            Субагенты посчитаны по доступным журналам BB.
            {agents.pendingThreads > 0 && " Часть журналов ещё обрабатывается."}
          </small>
        )}
        {s.background.length > 0 && (
          <small>Сейчас в работе · {s.background.join(" · ")}</small>
        )}
        {s.lastTick > 0 && (
          <small>
            Последняя проверка · {time(new Date(s.lastTick).toISOString())} МСК
          </small>
        )}
        {s.jobs.map((j) => (
          <details key={j.id} className="pa-item">
            <summary>
              <b>
                <TelegramText text={j.title} />
              </b>
              <small>{jobStatus[j.status] || j.status}</small>
            </summary>
            <small>
              {laneNames[j.lane]} ·{" "}
              {dateLabel(new Date(j.created).toISOString())}
            </small>
            {j.result && <TelegramMarkdown content={j.result} />}
            {j.thread && (
              <button onClick={() => nav.toThread(j.thread!)}>
                Тред поручения ↗
              </button>
            )}
            {j.origin && (
              <button onClick={() => nav.toThread(j.origin!)}>
                Исходный тред ↗
              </button>
            )}
          </details>
        ))}
      </div>
    </details>
  );
}

type RenderDraft = (id: string) => ReactNode;

function Approvals({
  drafts,
  go,
  renderDraft,
}: {
  drafts: State["drafts"];
  go: Go;
  renderDraft?: RenderDraft;
}) {
  const [all, expand] = useState(false),
    [opened, select] = useState<string | null>(null);
  const prefix = useId();
  const pending = drafts.filter(
    (d) => d.status === "pending" || d.status === "unknown",
  );
  if (!pending.length) return null;
  return (
    <section className="pa-section pa-approvals">
      <h2>На согласовании</h2>
      {(all ? pending : pending.slice(0, 2)).map((d) => (
        <div className="pa-approval" key={d.id}>
          <div className="pa-approval-row">
            <div>
              <b>
                {d.channel === "telegram"
                  ? "Сообщение в Telegram"
                  : d.subject || d.label || "Черновик сообщения"}
              </b>
              {d.status === "unknown" && (
                <small>Нужно проверить доставку</small>
              )}
              <small>
                {d.channel === "gmail" ? "Gmail" : "Telegram"} · Получатель:{" "}
                {d.channel === "telegram" ? (
                  <TelegramChat id={d.recipient} name={d.label} />
                ) : (
                  d.recipient
                )}
              </small>
              {!!d.files.length && (
                <small>
                  Вложения · {d.files.map((f) => f.name).join(", ")}
                </small>
              )}
            </div>
            <button
              aria-expanded={renderDraft ? opened === d.id : undefined}
              aria-controls={renderDraft ? prefix + d.id : undefined}
              onClick={() =>
                renderDraft
                  ? select(opened === d.id ? null : d.id)
                  : go("drafts", d.id)
              }
            >
              {opened === d.id ? "Свернуть черновик" : "Проверить черновик"}
            </button>
          </div>
          {renderDraft && opened === d.id && (
            <div id={prefix + d.id} className="pa-approval-preview">
              {renderDraft(d.id)}
            </div>
          )}
        </div>
      ))}
      {pending.length > 2 && (
        <button
          className="pa-more"
          aria-expanded={all}
          onClick={() => expand(!all)}
        >
          {all ? "Свернуть" : "Ещё " + (pending.length - 2)}
        </button>
      )}
    </section>
  );
}

export function Day({
  s,
  life,
  lifeFailed,
  act,
  go,
  renderDraft,
}: {
  s: State;
  life?: Life;
  lifeFailed?: boolean;
  act: Act;
  go: Go;
  renderDraft?: RenderDraft;
}) {
  const [now, tick] = useState(() => new Date());
  useEffect(() => {
    const interval = setInterval(() => tick(new Date()), 30000);
    return () => clearInterval(interval);
  }, []);
  const today = mskDay(now),
    [finance, showFinance] = useState(false);
  const items = dayTasks(s, life, now);
  const sourceIds = new Set(s.reports.flatMap((r) => r.noticeIds ?? []));
  const fallback = !s.reports.length ? lastJobResult(s.jobs) : undefined;
  const notices = s.notices.filter(
    (n) =>
      !sourceIds.has(n.id) &&
      !(fallback && n.id.startsWith("job:" + fallback.id + ":done:")),
  );
  return (
    <div className="pa-daydesk">
      <Approvals drafts={s.drafts} go={go} renderDraft={renderDraft} />
      <TaskBoard
        items={items}
        today={today}
        go={go}
        act={act}
        life={life}
        lifeFailed={lifeFailed}
      />
      <ReportView s={s} fallback={fallback} act={act} />
      <details
        className="pa-section pa-fold"
        onToggle={(e) => showFinance(e.currentTarget.open)}
      >
        <summary>Сколько можно потратить?</summary>
        {finance && <QuickFinance today={today} open={() => go("finance")} />}
      </details>
      {!!notices.length && (
        <details className="pa-section pa-fold">
          <summary>Уведомления</summary>
          <div className="pa-fold-body">
            <Notices notices={notices} act={act} />
          </div>
        </details>
      )}
      <ActivityFoot s={s} />
    </div>
  );
}
