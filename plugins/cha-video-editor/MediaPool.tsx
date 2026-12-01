import { containDialogFocus } from "./EditorWorkspaces";
import React, { useEffect, useRef, useState } from "react";
import { post } from "./client";
import {
  emptyCatalog,
  nativeRate,
  poolRows,
  subclipRange,
  type PoolFilter,
  type PoolEdit,
  type PoolMeta,
  type Subclip,
} from "./pool-model";
import type { PoolAction } from "./pool-service";
import type { LinkView, Match } from "./pool-files";
import type { Media, Project } from "./model";
import { formatTimecode, parseTimecode, rescale } from "./timebase";
import { startDrag } from "./EditorTimeline";
import { thumbUrl } from "./urls";
import type { SourceRange } from "./EditorControls";
import "./pool.css";

type Props = {
  project: Project;
  query: string;
  sourceId: string | null;
  range?: SourceRange;
  open: (m: Media, s?: Subclip) => void;
  upload: () => void;
  busy: boolean;
  refresh: () => Promise<void>;
};
type Status = Record<string, LinkView & { mode: string }>;
type API = <T>(a: PoolAction) => Promise<T>;
const bad = (e: unknown) => (e instanceof Error ? e.message : String(e));
function tree(
  c: ReturnType<typeof emptyCatalog>,
  parent: string | null = null,
  depth = 0,
): { id: string; name: string }[] {
  return c.bins
    .filter((b) => b.parent === parent)
    .flatMap((b) => [
      {
        id: b.id,
        name: "　".repeat(depth) + (b.filter ? "◇ " : "▸ ") + b.name,
      },
      ...tree(c, b.id, depth + 1),
    ]);
}
export function MediaPool({
  project: p,
  query,
  sourceId,
  range,
  open,
  upload,
  busy,
  refresh,
}: Props) {
  const [bin, setBin] = useState(""),
    [chosen, setChosen] = useState(""),
    [dialog, setDialog] = useState<"bins" | "card" | "links" | null>(null);
  const [filter, setFilter] = useState<PoolFilter>({}),
    [status, setStatus] = useState<Status>({}),
    [problem, setProblem] = useState(""),
    [working, setWorking] = useState(false);
  const c = p.catalog ?? emptyCatalog(),
    selected = c.bins.find((b) => b.id === bin),
    offline = Object.fromEntries(
      Object.entries(status)
        .filter(([, v]) => v.status !== "online")
        .map(([id, v]) => [id, v.status]),
    );
  const rows = poolRows(
    p,
    {
      ...selected?.filter,
      ...(selected && !selected.filter && { bin }),
      ...filter,
      ...(query && { query }),
    },
    offline,
  );
  const selectedId = chosen || sourceId || "",
    s = c.subclips.find((x) => x.id === selectedId),
    m = p.media.find((x) => x.id === (s?.media ?? selectedId));
  const call: API = (a) => post("/pool", { id: p.id, request: a });
  const dialogEl = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (dialog && !dialogEl.current?.open) dialogEl.current?.showModal();
  }, [dialog]);
  useEffect(() => {
    let active = true;
    const scan = () =>
      call<{ status: Status }>({ action: "status" })
        .then((r) => {
          if (active) setStatus(r.status);
        })
        .catch((e) => {
          if (active) setProblem(bad(e));
        });
    void scan();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") void scan();
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [p.id, p.revision]);
  async function act(fn: () => Promise<unknown>) {
    if (working) return;
    setWorking(true);
    setProblem("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setProblem(bad(e));
      await refresh().catch(() => {});
    } finally {
      setWorking(false);
    }
  }
  async function edit(...ops: PoolEdit[]) {
    await call({ action: "edit", revision: p.revision, ops });
  }
  const bins = tree(c),
    entries = bins.map((b) => (
      <option key={b.id} value={b.id}>
        {b.name}
      </option>
    ));
  return (
    <div className="cha-pool">
      <div className="cha-pool-tools">
        <select
          aria-label="Корзина медиатеки"
          value={bin}
          onChange={(e) => {
            setBin(e.target.value);
            setFilter({});
          }}
        >
          <option value="">Вся медиатека</option>
          {entries}
        </select>
        <button
          type="button"
          onClick={() => setDialog("bins")}
          aria-label="Корзины и поиск"
          title="Корзины и поиск"
        >
          ▤
        </button>
        <button
          type="button"
          onClick={() => setDialog("links")}
          title="Исходники и перепривязка"
        >
          Связи
        </button>
      </div>
      {m && (
        <button
          className="cha-pool-card"
          type="button"
          onClick={() => setDialog("card")}
        >
          Карточка · {s?.name ?? m.name}
        </button>
      )}
      {Object.keys(offline).length > 0 && (
        <button
          className="cha-pool-offline"
          type="button"
          onClick={() => {
            setFilter({ offline: true });
            setBin("");
            setDialog("links");
          }}
        >
          Offline · {Object.keys(offline).length}
        </button>
      )}
      {!p.media.length ? (
        <button
          type="button"
          className="cha-empty-bin"
          disabled={busy}
          onClick={upload}
        >
          <span>Перетащите исходники сюда</span>
          <small>Видео, звук и изображения</small>
        </button>
      ) : (
        <div className="cha-bin-list">
          {rows.map((r) => (
            <button
              type="button"
              key={r.id}
              className={
                "cha-asset" + (selectedId === r.id ? " is-active" : "")
              }
              draggable
              onDragStart={(e) => startDrag(e, { kind: "media", id: r.id })}
              title={r.name + " • Открыть в исходнике"}
              onClick={() => {
                setChosen(r.id);
                open(r.m, r.sub);
              }}
            >
              <span className={"cha-asset-thumb " + r.m.kind}>
                <img
                  src={thumbUrl(p.id, r.m.id)}
                  alt=""
                  loading="lazy"
                  draggable={false}
                />
              </span>
              <span className="cha-asset-text">
                <b>{r.name}</b>
                <small>
                  {offline[r.m.id] ? "● Offline · " : ""}
                  {r.sub
                    ? "Субклип · " + formatTimecode(r.sub.first, r.sub)
                    : r.m.kind === "image"
                      ? r.m.width + " × " + r.m.height
                      : formatTimecode(
                          Math.round(r.m.seconds * p.timeline.fps),
                          p.timeline.fps,
                        )}
                </small>
              </span>
            </button>
          ))}
          {!rows.length && <p className="cha-hint">Совпадений нет.</p>}
        </div>
      )}
      {problem && !dialog && <p role="alert">{problem}</p>}
      {dialog && (
        <dialog
          ref={dialogEl}
          className="cha-pool-dialog"
          onCancel={() => setDialog(null)}
          onKeyDown={e => { containDialogFocus(e); e.stopPropagation(); }}
        >
          <header>
            <b>Медиатека</b>
            <button
              type="button"
              onClick={() => setDialog(null)}
              aria-label="Закрыть медиатеку"
            >
              ×
            </button>
          </header>
          <nav>
            {(
              [
                ["bins", "Корзины и поиск"],
                ["card", "Карточка"],
                ["links", "Связи с оригиналами"],
              ] as const
            ).map(([key, label]) => (
              <button
                type="button"
                key={key}
                aria-pressed={dialog === key}
                onClick={() => setDialog(key)}
              >
                {label}
              </button>
            ))}
          </nav>
          <fieldset disabled={working || busy}>
            {dialog === "bins" && (
              <BinPanel
                key={bin}
                project={p}
                bin={bin}
                setBin={setBin}
                filter={filter}
                setFilter={setFilter}
                query={query}
                act={act}
                edit={edit}
              />
            )}
            {dialog === "card" &&
              (m ? (
                <ItemCard
                  key={selectedId + "/" + p.revision}
                  project={p}
                  m={m}
                  sub={s}
                  range={range}
                  entries={entries}
                  act={act}
                  edit={edit}
                  created={(id) => setChosen(id)}
                />
              ) : (
                <p>Выберите исходник или субклип в медиатеке.</p>
              ))}
            {dialog === "links" && (
              <Links
                project={p}
                media={m}
                call={call}
                act={act}
                status={status}
                setStatus={setStatus}
              />
            )}
          </fieldset>
          {working && <p role="status">Выполняется…</p>}
          {problem && <p role="alert">{problem}</p>}
        </dialog>
      )}
    </div>
  );
}
type Action = (fn: () => Promise<unknown>) => Promise<void>;
type Edit = (...ops: PoolEdit[]) => Promise<void>;
function BinPanel({
  project: p,
  bin,
  setBin,
  filter,
  setFilter,
  query,
  act,
  edit,
}: {
  project: Project;
  bin: string;
  setBin: (s: string) => void;
  filter: PoolFilter;
  setFilter: (s: PoolFilter) => void;
  query: string;
  act: Action;
  edit: Edit;
}) {
  const c = p.catalog ?? emptyCatalog(),
    b = c.bins.find((b) => b.id === bin);
  const [name, setName] = useState(""),
    [parent, setParent] = useState(b?.parent ?? ""),
    [f, setF] = useState<PoolFilter>({
      ...b?.filter,
      ...filter,
      ...(query && { query }),
    });
  const save = (smart: boolean, id: string) =>
    act(async () => {
      await edit({
        op: "bin",
        id,
        name: name.trim() || (id === bin ? b?.name : "") || "",
        parent: parent || null,
        ...(smart && { filter: f }),
      });
      setBin(id);
      setFilter({});
    });
  const options = tree(c).map((b) => (
    <option key={b.id} value={b.id}>
      {b.name}
    </option>
  ));
  return (
    <>
      <label>
        Рабочая корзина
        <select value={bin} onChange={(e) => setBin(e.target.value)}>
          <option value="">Вся медиатека</option>
          {options}
        </select>
      </label>
      <div className="cha-pool-grid">
        <label>
          Название
          <input
            value={name}
            placeholder={b?.name ?? "Например, Пит-лейн"}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Родительская папка
          <select value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">Корень медиатеки</option>
            {tree(c)
              .filter((x) => !c.bins.find((b) => b.id === x.id)?.filter)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </select>
        </label>
      </div>
      <div className="cha-pool-actions">
        <button
          disabled={!name.trim()}
          onClick={() => save(false, crypto.randomUUID())}
        >
          Создать папку
        </button>
        {b && (
          <>
            <button onClick={() => save(!!b.filter, b.id)}>
              Сохранить корзину
            </button>
            <button
              onClick={() =>
                act(async () => {
                  await edit({ op: "removeBin", id: b.id });
                  setBin("");
                })
              }
            >
              Удалить корзину
            </button>
          </>
        )}
      </div>
      <h4>Условия поиска</h4>
      <div className="cha-pool-grid">
        {(
          [
            ["query", "Поиск"],
            ["tag", "Метка"],
            ["scene", "Сцена"],
            ["shot", "Кадр"],
            ["take", "Дубль"],
            ["camera", "Камера"],
          ] as const
        ).map(([k, label]) => (
          <label key={k}>
            {label}
            <input
              value={f[k] ?? ""}
              onChange={(e) => setF({ ...f, [k]: e.target.value || undefined })}
            />
          </label>
        ))}
        <label>
          Тип
          <select
            value={f.kind ?? ""}
            onChange={(e) =>
              setF({
                ...f,
                kind: (e.target.value || undefined) as PoolFilter["kind"],
              })
            }
          >
            <option value="">Все</option>
            {["video", "audio", "image", "subclip"].map((v, i) => (
              <option key={v} value={v}>
                {["Видео", "Аудио", "Изображения", "Субклипы"][i]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Состояние
          <select
            value={f.offline === undefined ? "" : String(f.offline)}
            onChange={(e) =>
              setF({
                ...f,
                offline:
                  e.target.value === "" ? undefined : e.target.value === "true",
              })
            }
          >
            <option value="">Все</option>
            <option value="true">Offline</option>
            <option value="false">Online</option>
          </select>
        </label>
      </div>
      <div className="cha-pool-actions">
        <button
          onClick={() => {
            setBin("");
            setFilter(f);
          }}
        >
          Применить поиск
        </button>
        <button
          disabled={!name.trim()}
          onClick={() => save(true, crypto.randomUUID())}
        >
          Создать умную корзину
        </button>
        <button
          onClick={() => {
            setF({});
            setFilter({});
            setBin("");
          }}
        >
          Сбросить поиск
        </button>
      </div>
    </>
  );
}
function ItemCard({
  project: p,
  m,
  sub: s,
  range,
  entries,
  act,
  edit,
  created,
}: {
  project: Project;
  m: Media;
  sub?: Subclip;
  range?: SourceRange;
  entries: React.ReactNode;
  act: Action;
  edit: Edit;
  created: (id: string) => void;
}) {
  const c = p.catalog ?? emptyCatalog(),
    id = s?.id ?? m.id,
    rate = s ?? nativeRate(m, p);
  const [meta, setMeta] = useState<PoolMeta>({
      ...c.items[m.id],
      ...c.items[id],
    }),
    [tags, setTags] = useState(meta.tags?.join(", ") ?? "");
  const first = s?.first ?? rescale(range?.first ?? 0, p.timeline, rate),
    last =
      s?.last ??
      Math.min(
        Math.ceil((m.seconds * rate.num) / rate.den),
        rescale(
          range?.last ?? Math.ceil(m.seconds * p.timeline.fps),
          p.timeline,
          rate,
        ),
      );
  const [name, setName] = useState(s?.name ?? m.name + " · фрагмент"),
    [inTc, setIn] = useState(formatTimecode(first, rate)),
    [outTc, setOut] = useState(formatTimecode(last, rate));
  return (
    <>
      <h3>{s?.name ?? m.name}</h3>
      <p>
        {s ? "Субклип · " : ""}
        {m.name} · {m.width || "—"} × {m.height || "—"}
      </p>
      <p>
        {m.sourceTimebase &&
          [
            formatTimecode(0, m.sourceTimebase),
            m.sourceTimebase.num + "/" + m.sourceTimebase.den + " fps",
            m.variableRate ? "VFR" : "CFR",
          ].join(" · ")}
        {m.nativeFrames ? " · " + m.nativeFrames + " кадр." : ""}
        {m.audioSampleRate ? " · " + m.audioSampleRate + " Гц" : ""}
        {m.audioSamples ? " · " + m.audioSamples + " сэмплов" : ""}
      </p>
      <label>
        Корзина
        <select
          value={meta.bin ?? ""}
          onChange={(e) => setMeta({ ...meta, bin: e.target.value || null })}
        >
          <option value="">Корень медиатеки</option>
          {tree(c)
            .filter((b) => !c.bins.find((k) => k.id === b.id)?.filter)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
        </select>
      </label>
      <div className="cha-pool-grid">
        {(
          [
            ["scene", "Сцена"],
            ["shot", "Кадр"],
            ["take", "Дубль"],
            ["camera", "Камера"],
            ["reel", "Reel / кассета"],
          ] as const
        ).map(([k, label]) => (
          <label key={k}>
            {label}
            <input
              value={meta[k] ?? ""}
              onChange={(e) => setMeta({ ...meta, [k]: e.target.value })}
            />
          </label>
        ))}
      </div>
      <label>
        Тематические метки через запятую
        <input value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>
      <button
        onClick={() =>
          act(() =>
            edit({
              op: "metadata",
              ids: [id],
              patch: {
                ...meta,
                tags: tags
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
              },
            }),
          )
        }
      >
        Сохранить карточку
      </button>
      {m.kind !== "image" && (
        <>
          <h4>Субклип</h4>
          <label>
            Имя субклипа
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="cha-pool-grid">
            <label>
              Source In
              <input value={inTc} onChange={(e) => setIn(e.target.value)} />
            </label>
            <label>
              Source Out (исключая)
              <input value={outTc} onChange={(e) => setOut(e.target.value)} />
            </label>
          </div>
          <button
            onClick={() =>
              act(async () => {
                const key = s?.id ?? crypto.randomUUID();
                await edit({
                  op: "subclip",
                  id: key,
                  name,
                  media: m.id,
                  first: parseTimecode(inTc, rate),
                  last: parseTimecode(outTc, rate),
                  ...(meta.bin && { bin: meta.bin }),
                });
                created(key);
              })
            }
          >
            {s ? "Обновить субклип" : "Создать субклип"}
          </button>
          {s && (
            <button
              onClick={() =>
                act(async () => {
                  await edit({ op: "removeSubclip", id: s.id });
                  created(m.id);
                })
              }
            >
              Удалить субклип
            </button>
          )}
        </>
      )}
    </>
  );
}
function Links({
  project: p,
  media,
  call,
  act,
  status,
  setStatus,
}: {
  project: Project;
  media?: Media;
  call: API;
  act: Action;
  status: Status;
  setStatus: (s: Status) => void;
}) {
  const [roots, setRoots] = useState<{ id: string; name: string }[]>([]),
    [root, setRoot] = useState(""),
    [dir, setDir] = useState(""),
    [path, setPath] = useState("");
  const [files, setFiles] = useState<
      { name: string; path: string; dir: boolean }[]
    >([]),
    [error, setError] = useState(""),
    [targets, setTargets] = useState<string[]>(
      p.media.filter((m) => status[m.id]?.status !== "online").map((m) => m.id),
    );
  const [preview, setPreview] = useState<{
      preview: string;
      rows: Match[];
      revision: number;
    } | null>(null),
    [choices, setChoices] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    call<{ roots: typeof roots }>({ action: "roots" })
      .then((r) => {
        if (alive) {
          setRoots(r.roots);
          setRoot(r.roots[0]?.id ?? "");
        }
      })
      .catch((e) => {
        if (alive) setError(bad(e));
      });
    return () => {
      alive = false;
    };
  }, [p.id]);
  useEffect(() => {
    let alive = true;
    setFiles([]);
    setPath(dir);
    setPreview(null);
    if (root)
      call<{ entries: typeof files }>({ action: "browse", root, path: dir })
        .then((r) => {
          if (alive) {
            setFiles(r.entries);
            setError("");
          }
        })
        .catch((e) => {
          if (alive) setError(bad(e));
        });
    return () => {
      alive = false;
    };
  }, [dir, root]);
  async function scan() {
    const r = await call<{ status: Status }>({ action: "status" });
    setStatus(r.status);
    setTargets(
      p.media
        .filter((m) => r.status[m.id]?.status !== "online")
        .map((m) => m.id),
    );
    setPreview(null);
  }
  const targetIds = targets.length ? targets : media ? [media.id] : [];
  return (
    <>
      <div className="cha-pool-actions">
        <button onClick={() => act(scan)}>Проверить оригиналы</button>
      </div>
      <div className="cha-pool-source-list">
        {p.media.map((m) => (
          <label key={m.id}>
            <input
              type="checkbox"
              checked={targets.includes(m.id)}
              onChange={(e) => {
                setPreview(null);
                setTargets(
                  e.target.checked
                    ? [...targets, m.id]
                    : targets.filter((x) => x !== m.id),
                );
              }}
            />
            <span>
              <b>{m.name}</b>
              <small>
                {status[m.id]?.status === "online"
                  ? "Online"
                  : status[m.id]?.status === "changed"
                    ? "Изменён"
                    : "Offline"}{" "}
                · {status[m.id]?.mode === "linked" ? "Связанный" : "Копия"} ·{" "}
                {status[m.id]?.path}
              </small>
            </span>
          </label>
        ))}
      </div>
      <label>
        Рабочая папка BB
        <select
          value={root}
          onChange={(e) => {
            setRoot(e.target.value);
            setDir("");
          }}
        >
          {roots.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <button type="button" onClick={()=>act(async()=>{
        const approved=await call<{id:string;name:string}>({action:"chooseFolder",revision:p.revision});
        setRoots(r=>r.some(v=>v.id===approved.id)?r:[...r,approved]);setRoot(approved.id);setDir("");
      })}>Выбрать папку на компьютере…</button>
      <div className="cha-pool-path">
        <button
          disabled={!dir}
          onClick={() => setDir(dir.split(/[\\/]/).slice(0, -1).join("/"))}
        >
          ↑
        </button>
        <span>{dir || "/"}</span>
      </div>
      <div className="cha-pool-files" translate="no">
        {files.map((f) => (
          <button
            key={f.path}
            type="button"
            aria-pressed={path === f.path}
            onClick={() => {
              setPreview(null);
              if (f.dir) setDir(f.path);
              else setPath(f.path);
            }}
          >
            {f.dir ? "▸ " : ""}
            {f.name}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="cha-pool-actions">
        <button
          disabled={!root || path === dir}
          onClick={() =>
            act(() =>
              call({ action: "link", revision: p.revision, root, path }),
            )
          }
        >
          Импортировать по ссылке
        </button>
        <button
          disabled={!root || !targetIds.length}
          onClick={() =>
            act(async () => {
              const r = await call<NonNullable<typeof preview>>({
                action: "previewRelink",
                root,
                path,
                media: targetIds,
                revision: p.revision,
              });
              setPreview(r);
              setChoices(
                Object.fromEntries(
                  r.rows
                    .filter((x) => x.state === "unique")
                    .map((x) => [x.id, x.matches[0]]),
                ),
              );
            })
          }
        >
          Предпросмотр соответствий
        </button>
      </div>
      {preview && (
        <>
          <h4>Соответствия SHA-256</h4>
          {preview.rows.map((r) => (
            <label key={r.id}>
              {r.previous} ·{" "}
              {r.state === "unique"
                ? "Точное совпадение"
                : r.state === "ambiguous"
                  ? "Несколько совпадений"
                  : "Совпадений нет"}
              {!!r.matches.length && (
                <select
                  value={choices[r.id] ?? ""}
                  onChange={(e) =>
                    setChoices({ ...choices, [r.id]: e.target.value })
                  }
                >
                  <option value="">Пропустить</option>
                  {r.matches.map((f) => (
                    <option key={f}>{f}</option>
                  ))}
                </select>
              )}
            </label>
          ))}
          <button
            disabled={!Object.values(choices).some(Boolean)}
            onClick={() =>
              act(async () => {
                await call({
                  action: "applyRelink",
                  revision: preview.revision,
                  preview: preview.preview,
                  choices: Object.entries(choices)
                    .filter(([, v]) => v)
                    .map(([media, path]) => ({ media, path })),
                });
                await scan();
              })
            }
          >
            Применить выбранные связи
          </button>
        </>
      )}
    </>
  );
}
