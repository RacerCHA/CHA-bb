import { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useBbNavigate,
  experimental_Icon as Icon,
} from "@get-bb/plugin-sdk/app";
import {
  channels,
  formats,
  limits,
  statusLabels,
  type Asset,
  type Delivery,
  type Format,
  type Release,
  type Render,
  type Slot,
} from "./model";
import "./style.css";
import { Connections } from "./connections-panel";
import { MobileShare } from "./mobile-share";
const api = "/api/v1/plugins/cha-publisher/http",
  moscow = "Europe/Moscow";
type State = {
  assets: Asset[];
  releases: Release[];
  connections: Record<string, { ok: boolean; detail: string; at: string }>;
};
async function post(endpoint: string, body: unknown) {
  const r = await fetch(api + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const v = await r.json();
  if (!r.ok)
    throw Error(v.error?.message || v.error || "Ошибка BB " + r.status);
  return v;
}
const command = (request: unknown) => post("/command", request),
  preview = (id: string) => api + "/preview?id=" + id;
const fmt = (date: string, zone: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("ru-RU", { ...options, timeZone: zone }).format(
    new Date(date),
  );
const dayKey = (date: string, zone: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(date));
const asLocal = (d: Date, zone: string) =>
  dayKey(d.toISOString(), zone) +
  "T" +
  fmt(d.toISOString(), zone, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
const dayAfter = () => asLocal(new Date(Date.now() + 86400000), moscow);
const newSlot = (): Slot => ({
  key: crypto.randomUUID(),
  format: "story",
  time: "",
  zone: moscow,
  title: "",
  text: "",
});
async function upload(file: File) {
  const { id } = await post("/upload", { name: file.name, bytes: file.size });
  for (let offset = 0; offset < file.size; offset += 1024 * 1024) {
    const chunk = file.slice(offset, offset + 1024 * 1024);
    const data = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(",")[1]);
      r.onerror = reject;
      r.readAsDataURL(chunk);
    });
    const result = await post("/chunk", { id, offset, data });
    if (result.asset) return result.asset as Asset;
  }
  throw Error("Незавершённая загрузка");
}
function Preview({ a }: { a?: Asset }) {
  if (!a) return null;
  return (
    <figure>
      {a.mime === "video/mp4" ? (
        <video controls preload="metadata" src={preview(a.id)} />
      ) : (
        <img src={preview(a.id)} alt={a.name} />
      )}
      <figcaption>
        {a.name} · {a.width}×{a.height}
        {a.revision ? " · рев. " + a.revision : ""}
      </figcaption>
    </figure>
  );
}
function Calendar({
  rows,
  focus,
  onDay,
}: {
  rows: Delivery[];
  focus: string;
  onDay: (s: string) => void;
}) {
  const [month, setMonth] = useState(
    () => new Date(dayKey(new Date().toISOString(), moscow) + "T12:00:00"),
  );
  const first = new Date(month.getFullYear(), month.getMonth(), 1, 12),
    pad = (first.getDay() + 6) % 7;
  const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const shift = (n: number) =>
    setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1, 12));
  const counts = new Map<string, number>();
  for (const s of rows) {
    const d = dayKey(s.date, moscow);
    counts.set(d, (counts.get(d) || 0) + 1);
  }
  return (
    <aside className="pub-cal">
      <header>
        <button aria-label="Предыдущий месяц" onClick={() => shift(-1)}>
          ‹
        </button>
        <b>
          {month.toLocaleDateString("ru-RU", {
            month: "long",
            year: "numeric",
          })}
        </b>
        <button aria-label="Следующий месяц" onClick={() => shift(1)}>
          ›
        </button>
      </header>
      <div className="pub-grid">
        {"Пн Вт Ср Чт Пт Сб Вс".split(" ").map((x) => (
          <small key={x}>{x}</small>
        ))}
        {Array.from({ length: pad }, (_, i) => (
          <span key={"empty" + i} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const key =
            month.getFullYear() +
            "-" +
            String(month.getMonth() + 1).padStart(2, "0") +
            "-" +
            String(i + 1).padStart(2, "0");
          return (
            <button
              key={key}
              className={key === focus ? "sel" : ""}
              onClick={() => onDay(key === focus ? "" : key)}
            >
              {i + 1}
              {counts.has(key) && <i />}
            </button>
          );
        })}
      </div>
      <footer>
        Europe/Moscow <span>UTC+3</span>
      </footer>
      {focus && <button onClick={() => onDay("")}>Показать весь план</button>}
    </aside>
  );
}
function Editor({
  existing,
  state,
  done,
  onError,
}: {
  existing?: Release;
  state: State;
  done: () => void;
  onError: (s: string) => void;
}) {
  const [title, setTitle] = useState(existing?.title || ""),
    [mode, setMode] = useState<"live" | "rehearsal">(existing?.mode || "live");
  const [slots, setSlots] = useState<Slot[]>(() =>
    existing
      ? existing.slots
          .filter((s) => ["prepared", "blocked", "manual"].includes(s.status))
          .map(({ key, format, time, zone, text, title, asset, cover }) => ({
            key,
            format,
            time,
            zone,
            text,
            title,
            asset,
            cover,
          }))
      : [],
  );
  const [assets, setAssets] = useState(state.assets),
    [renders, setRenders] = useState<Render[]>([]),
    [job, setJob] = useState(""),
    [busy, setBusy] = useState(""),
    [frame, setFrame] = useState("0");
  const [description, setDescription] = useState(existing?.description || "");
  const [materials, setMaterials] = useState<Release["materials"]>(
    existing?.materials || [],
  );
  const [selected, setSelected] = useState("");
  function addMaterial(a: Asset) {
    const label = a.mime.startsWith("image")
      ? "Обложка"
      : a.height > a.width
        ? "Вертикальная версия"
        : "Мастер";
    setMaterials((v) =>
      v.some((m) => m.asset === a.id) ? v : [...v, { asset: a.id, label }],
    );
  }
  const file = useRef<HTMLInputElement>(null);
  const release = useRef(existing?.id || crypto.randomUUID());
  useEffect(() => {
    command({ action: "renders" })
      .then(setRenders)
      .catch((e) => onError(String(e)));
  }, []);
  function patch(key: string, p: Partial<Slot>) {
    setSlots((old) => old.map((s) => (s.key === key ? { ...s, ...p } : s)));
  }
  async function act(label: string, fn: () => Promise<void>) {
    setBusy(label);
    onError("");
    try {
      await fn();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  function added(a: Asset) {
    setAssets((v) => [a, ...v.filter((x) => x.id !== a.id)]);
    setSelected(a.id);
    if (!title) setTitle(a.name.replace(/\.[^.]+$/, ""));
    addMaterial(a);
  }
  return (
    <div className="pub-editor">
      <header>
        <h2>{existing ? "Комплект выпуска" : "Новый выпуск"}</h2>
        <button onClick={done}>Закрыть</button>
      </header>
      <fieldset disabled={!!busy}>
        <div className="pub-fields">
          <label>
            Название выпуска
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            Режим
            <select
              value={mode}
              disabled={!!existing}
              onChange={(e) => setMode(e.target.value as typeof mode)}
            >
              <option value="live">Публикация</option>
              <option value="rehearsal">Репетиция без отправки</option>
            </select>
          </label>
        </div>
        <h3>Материалы</h3>
        <div className="pub-tools">
          <select
            aria-label="Готовый экспорт Deliver"
            value={job}
            onChange={(e) => setJob(e.target.value)}
          >
            <option value="">Выбрать экспорт Deliver…</option>
            {renders.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · рев. {r.revision} · {r.id.slice(0, 8)}
              </option>
            ))}
          </select>
          <button
            disabled={!job}
            onClick={() =>
              act("Импорт Deliver", async () =>
                added(await command({ action: "importRender", job })),
              )
            }
          >
            Добавить экспорт
          </button>
          <button onClick={() => file.current?.click()}>Загрузить файлы</button>
          <input
            hidden
            type="file"
            multiple
            ref={file}
            accept="video/mp4,image/jpeg,image/png"
            onChange={(e) => {
              const fs = Array.from(e.target.files || []);
              void act("Загрузка", async () => {
                for (const f of fs) added(await upload(f));
              });
            }}
          />
        </div>
        {!!assets.length && (
          <div className="pub-tools">
            <select
              aria-label="Предпросмотр материала"
              value={selected}
              onChange={(e) => setSelected(e.target.value)}
            >
              <option value="">Предпросмотр материала…</option>
              {assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.width}×{a.height}
                </option>
              ))}
            </select>
            {assets.find((a) => a.id === selected)?.mime === "video/mp4" && (
              <>
                <label>
                  Кадр, с{" "}
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={frame}
                    onChange={(e) => setFrame(e.target.value)}
                  />
                </label>
                <button
                  onClick={() =>
                    act("Извлечение кадра", async () =>
                      added(
                        await command({
                          action: "frame",
                          asset: selected,
                          seconds: Number(frame),
                        }),
                      ),
                    )
                  }
                >
                  Сделать обложку
                </button>
              </>
            )}
          </div>
        )}
        <Preview a={assets.find((a) => a.id === selected)} />
        {selected && !materials.some((m) => m.asset === selected) && (
          <button
            onClick={() => addMaterial(assets.find((a) => a.id === selected)!)}
          >
            Включить в комплект
          </button>
        )}
        {!!materials.length && (
          <section>
            {materials.map((m) => (
              <div className="pub-tools" key={m.asset}>
                <input
                  aria-label="Назначение материала"
                  value={m.label}
                  onChange={(e) =>
                    setMaterials((ms) =>
                      ms.map((v) =>
                        v.asset === m.asset
                          ? { ...v, label: e.target.value }
                          : v,
                      ),
                    )
                  }
                />
                <button onClick={() => setSelected(m.asset)}>
                  {assets.find((a) => a.id === m.asset)?.name}
                </button>
                <button
                  onClick={() =>
                    setMaterials((ms) => ms.filter((v) => v.asset !== m.asset))
                  }
                >
                  Убрать из комплекта
                </button>
              </div>
            ))}
          </section>
        )}
        <label>
          Описание выпуска
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        <h3>Варианты для площадок</h3>
        {slots.map((s, index) => (
          <section className="pub-formrow" key={s.key}>
            <header>
              <b>
                {channels[formats[s.format][0]].name} · {formats[s.format][1]}
              </b>
              <button
                onClick={() => setSlots(slots.filter((x) => x.key !== s.key))}
              >
                Убрать
              </button>
            </header>
            <div className="pub-fields">
              <label>
                Площадка и формат
                <select
                  value={s.format}
                  onChange={(e) =>
                    patch(s.key, {
                      format: e.target.value as Format,
                      cover: undefined,
                    })
                  }
                >
                  {Object.entries(formats).map(([k, v]) => (
                    <option key={k} value={k}>
                      {channels[v[0]].name} · {v[1]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Дата и время
                <input
                  type="datetime-local"
                  value={
                    s.time.length > 16
                      ? asLocal(new Date(s.time), s.zone)
                      : s.time
                  }
                  onChange={(e) => patch(s.key, { time: e.target.value })}
                />
              </label>
              <label>
                Часовой пояс
                <input
                  value={s.zone}
                  onChange={(e) => patch(s.key, { zone: e.target.value })}
                />
              </label>
            </div>
            <div className="pub-fields">
              <label>
                Материал
                <select
                  value={s.asset || ""}
                  onChange={(e) =>
                    patch(s.key, { asset: e.target.value || undefined })
                  }
                >
                  <option value="">Только текст</option>
                  {assets.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              {["youtube", "web_reel", "boosty"].includes(s.format) && (
                <label>
                  Обложка
                  <select
                    value={s.cover || ""}
                    onChange={(e) =>
                      patch(s.key, { cover: e.target.value || undefined })
                    }
                  >
                    <option value="">Без обложки</option>
                    {assets
                      .filter((a) => a.mime.startsWith("image"))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
            {["youtube", "shorts", "boosty"].includes(s.format) && (
              <label>
                Заголовок
                <input
                  value={s.title}
                  onChange={(e) => patch(s.key, { title: e.target.value })}
                />
              </label>
            )}
            <label>
              {s.format === "story"
                ? "Заметка к Stories · надпись должна входить в сам файл"
                : "Текст публикации"}
              <textarea
                rows={2}
                value={s.text}
                onChange={(e) => patch(s.key, { text: e.target.value })}
              />
            </label>
          </section>
        ))}
        <div className="pub-tools">
          <button onClick={() => setSlots([...slots, newSlot()])}>
            + Вариант
          </button>
          <button
            className="primary"
            onClick={() =>
              act("Сохранение", async () => {
                await command({
                  action: "prepare",
                  plan: {
                    title,
                    release: release.current,
                    mode,
                    slots,
                    description,
                    materials,
                    expectedRevision: existing?.revision ?? 0,
                  },
                });
                done();
              })
            }
          >
            Сохранить комплект
          </button>
          {busy && <span>{busy}…</span>}
        </div>
      </fieldset>
    </div>
  );
}
function Panel({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  const routeTab =
    subPath === "connections"
      ? "Подключения"
      : subPath === "kits" || subPath?.startsWith("kit/")
        ? "Комплекты"
        : "Календарь";
  let target = subPath?.startsWith("kit/") ? subPath.slice(4) : "";
  try {
    target = decodeURIComponent(target);
  } catch {
    /* The host may have decoded a literal percent already. */
  }
  const [state, setState] = useState<State>({
      assets: [],
      releases: [],
      connections: {},
    }),
    [error, setError] = useState(""),
    [tab, setTab] = useState(routeTab),
    [focus, setFocus] = useState("");
  const [edit, setEdit] = useState<Release | "new" | null>(null),
    [expanded, setExpanded] = useState(""),
    [move, setMove] = useState(""),
    [time, setTime] = useState(""),
    [busy, setBusy] = useState("");
  const refresh = useCallback(async () => {
    setState(await command({ action: "state" }));
  }, []);
  useEffect(() => {
    let active = true;
    const read = () => {
      if (active)
        refresh().catch((e) => {
          if (active) setError(e.message);
        });
    };
    read();
    const t = setInterval(read, 4000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [refresh]);
  async function act(name: string, request: unknown) {
    setBusy(name);
    setError("");
    try {
      await command(request);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    setTab(routeTab);
    setEdit(null);
  }, [subPath, routeTab]);
  const targetLoaded = !!target && state.releases.some((r) => r.id === target);
  useEffect(() => {
    if (targetLoaded) {
      setTab("Комплекты");
      requestAnimationFrame(() =>
        document
          .getElementById("pub-release-" + target)
          ?.scrollIntoView({ block: "start" }),
      );
    }
  }, [target, targetLoaded]);
  const rows = state.releases
    .flatMap((r) => r.slots)
    .sort((a, b) => a.date.localeCompare(b.date));
  const asset = (id?: string) => state.assets.find((a) => a.id === id);
  function card(s: Delivery) {
    const [ch, label] = formats[s.format],
      channel = channels[ch],
      isOpen = expanded === s.id;
    const editable = [
      "scheduled",
      "checking",
      "prepared",
      "manual",
      "blocked",
    ].includes(s.status);
    return (
      <article
        className="pub-card"
        key={s.id}
        style={{ borderLeftColor: channel.color }}
      >
        <div className="pub-cardhead">
          <button
            className="pub-rowbtn"
            onClick={() => setExpanded(isOpen ? "" : s.id)}
          >
            <time>
              {fmt(s.date, s.zone, { hour: "2-digit", minute: "2-digit" })}
            </time>
            <span>
              <b>
                {channel.name} · {label}
              </b>
              <small>
                {state.releases.find((x) => x.id === s.release)?.title} ·{" "}
                {channel.handle} · {s.zone}
              </small>
            </span>
          </button>
          <span className={"pub-status " + s.status}>
            {s.mode === "rehearsal" && s.status !== "rehearsed"
              ? "Репетиция · "
              : ""}
            {statusLabels[s.status] || s.status}
          </span>
        </div>
        {s.error && (
          <p role="status" className="pub-error">
            {s.error}
          </p>
        )}
        {s.url && /^https:\/\//.test(s.url) && (
          <a href={s.url} target="_blank" rel="noreferrer">
            Открыть на площадке ↗
          </a>
        )}
        {isOpen && (
          <div className="pub-detail">
            <small>
              {fmt(s.date, s.zone, { dateStyle: "full", timeStyle: "short" })} ·{" "}
              {s.zone}
            </small>
            <h3>{s.title}</h3>
            {s.text && <p>{s.text}</p>}
            <div className="pub-preview">
              <Preview a={asset(s.asset)} />
              <Preview a={asset(s.cover)} />
            </div>
            {s.remoteId && <small>ID площадки · {s.remoteId}</small>}
            {["tiktok", "story", "reel"].includes(s.format) &&
              ["prepared", "blocked", "manual", "failed", "cancelled"].includes(s.status) && (
                <MobileShare asset={asset(s.asset)} caption={s.text} />
              )}
            <div className="pub-tools">
              <a href={api + "/package?id=" + s.id} download>
                Скачать пакет
              </a>
              {s.format === "boosty" && (
                <a href={channels.boosty.url} target="_blank" rel="noreferrer">
                  Кабинет Boosty ↗
                </a>
              )}
              {editable && (
                <>
                  <button
                    onClick={() => {
                      setMove(s.id);
                      setTime(asLocal(new Date(s.date), s.zone));
                    }}
                  >
                    Перенести
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={() =>
                      act("Отмена", { action: "cancel", id: s.id })
                    }
                  >
                    Отменить задание
                  </button>
                </>
              )}
              {s.status === "failed" && !s.remoteId && (
                <button
                  onClick={() => {
                    setMove(s.id);
                    setTime(dayAfter());
                  }}
                >
                  Назначить повтор
                </button>
              )}
              {["uncertain", "unverified"].includes(s.status) && (
                <button
                  onClick={() =>
                    act("Сверка", { action: "reconcile", id: s.id })
                  }
                >
                  Сверить результат
                </button>
              )}
            </div>
            {move === s.id && (
              <div className="pub-tools">
                <input
                  aria-label="Новое время"
                  type="datetime-local"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                />
                <button
                  disabled={!!busy}
                  onClick={async () => {
                    await act("Перенос", {
                      action: s.status === "failed" ? "retry" : "move",
                      id: s.id,
                      time,
                      zone: s.zone,
                    });
                    setMove("");
                  }}
                >
                  Применить перенос
                </button>
              </div>
            )}
          </div>
        )}
      </article>
    );
  }
  return (
    <main className="pub">
      <header className="pub-top">
        <div>
          <small>CHA Dynamics</small>
          <h1>Публикации</h1>
        </div>
        <button
          className="primary"
          onClick={() => {
            setError("");
            setEdit("new");
          }}
        >
          <Icon name="Plus" /> Новый выпуск
        </button>
      </header>
      <nav>
        {["Календарь", "Комплекты", "Подключения"].map((t) => (
          <button
            className={t === tab ? "selected" : ""}
            key={t}
            onClick={() => {
              navigate.toPluginPanel("calendar", {
                subPath:
                  t === "Подключения"
                    ? "connections"
                    : t === "Комплекты"
                      ? "kits"
                      : "",
              });
              setTab(t);
              setEdit(null);
            }}
          >
            {t}
          </button>
        ))}
      </nav>
      {error && (
        <p role="alert" className="pub-error">
          {error}
        </p>
      )}
      {edit ? (
        <Editor
          key={edit === "new" ? "new" : edit.id}
          existing={edit === "new" ? undefined : edit}
          state={state}
          onError={setError}
          done={() => {
            setEdit(null);
            navigate.toPluginPanel("calendar", { subPath: "kits" });
            setTab("Комплекты");
            refresh().catch((e) => setError(e.message));
          }}
        />
      ) : tab === "Календарь" ? (
        <div className="pub-layout">
          <Calendar rows={rows} focus={focus} onDay={setFocus} />
          <div className="pub-agenda">
            {Array.from(new Set(rows.map((s) => dayKey(s.date, moscow))))
              .filter((d) => !focus || d === focus)
              .map((d) => (
                <section key={d}>
                  <h3>
                    {fmt(d + "T12:00:00Z", moscow, {
                      weekday: "long",
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    })}
                  </h3>
                  {rows.filter((s) => dayKey(s.date, moscow) === d).map(card)}
                </section>
              ))}
            {!rows.some((s) => !focus || dayKey(s.date, moscow) === focus) && (
              <p>На выбранные даты публикаций нет.</p>
            )}
          </div>
        </div>
      ) : tab === "Комплекты" ? (
        <div>
          {!state.releases.length && (
            <p>Создайте выпуск и выберите готовый экспорт Deliver или файл.</p>
          )}
          {state.releases.map((r) => (
            <section className="pub-kit" key={r.id} id={"pub-release-" + r.id}>
              <header>
                <div>
                  <small>
                    {r.mode === "rehearsal" ? "Репетиция" : "Выпуск"} · версия{" "}
                    {r.revision}
                  </small>
                  <h2>{r.title}</h2>
                </div>
                <div className="pub-tools">
                  <button onClick={() => setEdit(r)}>Изменить комплект</button>
                  {r.slots.some((s) =>
                    ["prepared", "blocked"].includes(s.status),
                  ) && (
                    <button
                      className="primary"
                      disabled={!!busy}
                      onClick={() =>
                        act("Планирование", {
                          action: "submit",
                          release: r.id,
                          revision: r.revision,
                        })
                      }
                    >
                      {r.mode === "rehearsal"
                        ? "Запустить репетицию"
                        : "Поставить в очередь"}
                    </button>
                  )}
                </div>
              </header>
              {r.description && (
                <p className="pub-description">{r.description}</p>
              )}
              {!!r.materials.length && (
                <div className="pub-review">
                  {r.materials.map((m) => (
                    <section key={m.asset}>
                      <h3>{m.label}</h3>
                      <Preview a={asset(m.asset)} />
                      <MobileShare asset={asset(m.asset)} caption={r.description} />
                    </section>
                  ))}
                </div>
              )}
              {r.slots.map(card)}
            </section>
          ))}
        </div>
      ) : (
        <Connections />
      )}
    </main>
  );
}
export default definePluginApp((app) =>
  app.slots.navPanel({
    id: "calendar",
    title: "Публикации",
    path: "calendar",
    icon: "CalendarDays",
    component: Panel,
  }),
);
