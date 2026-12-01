import { ScrubField } from "./InspectorControl";
import React, { useEffect, useState } from "react";
import type { Project } from "./model";
import { endFrame } from "./model";
import { post, uploadFile } from "./client";
import { api } from "./urls";
import {
  defaultView,
  type ArchiveRecord,
  type CacheEntry,
  type SavedShot,
  type ViewSettings,
  type WorkAction,
} from "./workbench-model";
import type { TransferEntry } from "./interchange";
import { formatTimecode } from "./timebase";
import "./workbench.css";

type Records = {
  revision: number;
  view: ViewSettings;
  cache: CacheEntry[];
  snapshots: SavedShot[];
  archives: ArchiveRecord[];
  reports: { id: string }[];
};
type ConformClip = {
  id: string;
  path: string;
  name: string;
  reel: string;
  source: number;
  duration: number;
  state: string;
  candidates: {
    name: string;
    media: string;
    path: string;
    reasons: string[];
  }[];
};
type ImportPreview = {
  preview: string;
  revision: number;
  name: string;
  clips: ConformClip[];
  report: TransferEntry[];
};
const send = <T,>(p: Project, request: WorkAction) =>
  post<T>("/workbench", { id: p.id, request });
const states: Record<string, string> = {
  ready: "Готов",
  stale: "Устарел",
  rendering: "Рендер",
  queued: "В очереди",
  failed: "Ошибка",
  transferred: "Перенесён",
  omitted: "Пропущен",
  baked: "Растрирован",
  metadata: "В метаданных",
  modified: "Изменён",
  reordered: "Изменён порядок",
  added: "Добавлен",
  removed: "Удалён",
};
export function LibraryWorkbench({ project: p }: { project: Project }) {
  const [tab, setTab] = useState<"cache" | "shots" | "transfer">("cache"),
    [open, setOpen] = useState(false),
    [records, setRecords] = useState<Records | null>(null),
    [working, setWorking] = useState(false),
    [error, setError] = useState("");
  const [media, setMedia] = useState(""),
    [first, setFirst] = useState(0),
    [last, setLast] = useState(Math.max(1, endFrame(p.timeline))),
    [name, setName] = useState(p.timeline.name);
  const [orig, setOrig] = useState(true),
    [prox, setProx] = useState(true),
    [message, setMessage] = useState(""),
    [diff, setDiff] = useState<
      { group: string; id: string; change: string; fields?: string[] }[]
    >([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null),
    [choices, setChoices] = useState<Record<string, string>>({}),
    [report, setReport] = useState<TransferEntry[]>([]);
  const [compareTo, setCompareTo] = useState("");
  const refresh = () => send<Records>(p, { action: "list" }).then(setRecords);
  useEffect(() => {
    if (!open) return;
    let live = true;
    const go = () =>
      send<Records>(p, { action: "list" })
        .then((r) => {
          if (live) setRecords(r);
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    void go();
    const id = setInterval(go, 2200);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [open, p.id, p.revision]);
  const v = records?.view ?? defaultView,
    selected = p.media.find((m) => m.id === media) ?? p.media[0];
  async function act(fn: () => Promise<unknown>) {
    if (working) return;
    setWorking(true);
    setError("");
    setMessage("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  }
  const update = (value: ViewSettings) =>
    act(() => send(p, { action: "view", revision: p.revision, view: value }));
  const request = <T,>(q: unknown) =>
    post<T>("/conform", { id: p.id, request: q });
  function reports(rows: TransferEntry[]) {
    return (
      <div className="cha-wb-list">
        {rows.map((r, i) => (
          <div key={r.id + i}>
            <strong>
              {states[r.state] ?? r.state} · {r.id}
            </strong>
            <small>
              {r.kind} · {r.detail}
            </small>
          </div>
        ))}
      </div>
    );
  }
  return (
    <details
      className="cha-wb"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>Кэш, снимки и перенос</summary>
      <section>
        <nav>
          {(
            [
              ["cache", "Предпросмотр"],
              ["shots", "Снимки"],
              ["transfer", "Перенос"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>
        <fieldset disabled={working}>
          {tab === "cache" && (
            <>
              <label>
                Источник Viewer
                <select
                  value={v.mode}
                  onChange={(e) =>
                    update({
                      ...v,
                      mode: e.target.value as ViewSettings["mode"],
                    })
                  }
                >
                  <option value="proxy">Прокси</option>
                  <option value="original">Оригинал</option>
                </select>
              </label>
              <label>
                Качество прокси
                <select
                  value={v.quality}
                  onChange={(e) =>
                    update({
                      ...v,
                      quality: e.target.value as ViewSettings["quality"],
                    })
                  }
                >
                  <option value="low">Низкое · 480 px</option>
                  <option value="standard">Стандартное · 960 px</option>
                  <option value="high">Высокое · 1920 px</option>
                </select>
              </label>
              {!!p.media.length && (
                <>
                  <label>
                    Исходник
                    <select
                      value={selected?.id}
                      onChange={(e) => setMedia(e.target.value)}
                    >
                      {p.media.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} · {m.id.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    onClick={() =>
                      act(async () => {
                        await send(p, {
                          action: "regenerate",
                          media: selected!.id,
                          revision: p.revision,
                          quality: v.quality,
                        });
                        setMessage("Прокси обновлён");
                      })
                    }
                  >
                    Пересоздать этот прокси
                  </button>
                </>
              )}
              <h4>Render cache</h4>
              <label>
                <input
                  type="checkbox"
                  checked={v.cache}
                  onChange={(e) => update({ ...v, cache: e.target.checked })}
                />
                Использовать кэш при воспроизведении
              </label>
              <div className="cha-wb-grid">
                <ScrubField draftOnly label="Первый кадр" value={first} min={0} unit="кадр" onCommit={setFirst} />
                <ScrubField draftOnly label="Конец (исключая)" value={last} min={1} unit="кадр" onCommit={setLast} />
              </div>
              <button
                onClick={() =>
                  act(() =>
                    send(p, {
                      action: "cache",
                      revision: p.revision,
                      first,
                      last,
                    }),
                  )
                }
              >
                Поставить участок в очередь
              </button>
              <div className="cha-wb-list">
                {records?.cache.map((c) => (
                  <div key={c.id}>
                    <strong>
                      {formatTimecode(c.first, p.timeline)} —{" "}
                      {formatTimecode(c.last, p.timeline)}
                    </strong>
                    <small>
                      {states[c.state]}
                      {c.error && " · " + c.error}
                    </small>
                    <button
                      onClick={() =>
                        act(() =>
                          send(p, {
                            action: "clearCache",
                            revision: p.revision,
                            id: c.id,
                          }),
                        )
                      }
                    >
                      Удалить кэш
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
          {tab === "shots" && (
            <>
              <label>
                Название снимка или копии
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <button
                onClick={() =>
                  act(() =>
                    send(p, { action: "snapshot", revision: p.revision, name }),
                  )
                }
              >
                Сохранить снимок секвенции
              </button>
              {!!records?.snapshots.length && (
                <label>
                  Сравнить с
                  <select
                    value={compareTo}
                    onChange={(e) => setCompareTo(e.target.value)}
                  >
                    <option value="">Текущая секвенция</option>
                    {records.snapshots.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · r{s.revision}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="cha-wb-list">
                {records?.snapshots.map((s) => (
                  <div key={s.id}>
                    <strong>{s.name}</strong>
                    <small>
                      r{s.revision} · {new Date(s.created).toLocaleString()}
                    </small>
                    <button
                      onClick={() =>
                        act(async () => {
                          const v = await send<{ changes: typeof diff }>(p, {
                            action: "compare",
                            id: s.id,
                            ...(compareTo && { against: compareTo }),
                          });
                          setDiff(v.changes);
                          setMessage(
                            v.changes.length
                              ? "Различия снимков"
                              : "Различий нет",
                          );
                        })
                      }
                    >
                      Сравнить
                    </button>
                    <button
                      onClick={() =>
                        act(async () => {
                          await send(p, {
                            action: "restoreSnapshot",
                            revision: p.revision,
                            id: s.id,
                            name: (name || s.name) + " · копия",
                          });
                          setMessage("Открыта новая секвенция");
                        })
                      }
                    >
                      Восстановить в копию
                    </button>
                  </div>
                ))}
              </div>
              {diff.map((r, i) => (
                <small key={i}>
                  {states[r.change]} · {r.group} / {r.id} ·{" "}
                  {r.fields?.join(", ")}
                </small>
              ))}
            </>
          )}
          {tab === "transfer" && (
            <>
              <h4>Conform</h4>
              <label>
                Импорт OTIO или FCP 7 XML
                <input
                  type="file"
                  accept=".otio,.xml"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f)
                      void act(async () => {
                        if (f.size > 16 * 1024 * 1024)
                          throw Error("Файл обмена больше 16 МБ");
                        const r = await request<ImportPreview>({
                          action: "preview",
                          revision: p.revision,
                          format: f.name.toLowerCase().endsWith(".otio")
                            ? "otio"
                            : "fcp7",
                          text: await f.text(),
                        });
                        setPreview(r);
                        setName(r.name);
                        setChoices({});
                        setReport(r.report);
                      });
                  }}
                />
              </label>
              {preview && (
                <>
                  <label>
                    Новая секвенция
                    <input
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <div className="cha-wb-list">
                    {preview.clips.map((c) => (
                      <label key={c.id}>
                        {c.name} ·{" "}
                        {c.state === "unique"
                          ? "Совпадение"
                          : c.state === "ambiguous"
                            ? "Неоднозначно"
                            : "Нет совпадений"}
                        <small>
                          {c.path} · {c.reel} · In {c.source} / {c.duration}{" "}
                          кадров
                        </small>
                        <select
                          value={
                            choices[c.id] ??
                            (c.state === "unique" ? c.candidates[0].media : "")
                          }
                          onChange={(e) =>
                            setChoices({ ...choices, [c.id]: e.target.value })
                          }
                        >
                          <option value="">Выберите соответствие</option>
                          <option value="-">Пропустить</option>
                          {c.candidates
                            .filter((k) => k.media.startsWith("graphic-"))
                            .map((k) => (
                              <option key={k.media} value={k.media}>
                                Растрированная графика этой передачи
                              </option>
                            ))}
                          {p.media.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name} ·{" "}
                              {c.candidates.find((k) => k.media === m.id)
                                ?.path ?? m.id.slice(0, 8)}{" "}
                              {c.candidates
                                .find((k) => k.media === m.id)
                                ?.reasons.join(" + ")}
                            </option>
                          ))}
                        </select>
                      </label>
                    ))}
                  </div>
                  <button
                    disabled={preview.clips.some(
                      (c) => c.state !== "unique" && !choices[c.id],
                    )}
                    onClick={() =>
                      act(async () => {
                        const r = await request<{ report: TransferEntry[] }>({
                          action: "apply",
                          revision: preview.revision,
                          preview: preview.preview,
                          name,
                          choices: Object.fromEntries(
                            Object.entries(choices).map(([k, v]) => [
                              k,
                              v === "-" ? null : v,
                            ]),
                          ),
                        });
                        setReport(r.report);
                        setPreview(null);
                        setMessage("Импортирована новая секвенция");
                      })
                    }
                  >
                    Создать секвенцию из файла
                  </button>
                </>
              )}
              {records?.reports.map((r) => (
                <button
                  key={r.id}
                  onClick={() =>
                    act(async () =>
                      setReport(
                        (
                          await request<{ report: TransferEntry[] }>({
                            action: "report",
                            sequence: r.id,
                          })
                        ).report,
                      ),
                    )
                  }
                >
                  Отчёт conform · {r.id.slice(0, 8)}
                </button>
              ))}
              {reports(report)}
              <h4>Переносимый архив</h4>
              <label>
                Имя архива или проекта
                <input value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={orig}
                  onChange={(e) => setOrig(e.target.checked)}
                />
                Вложить оригиналы
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={prox}
                  onChange={(e) => setProx(e.target.checked)}
                />
                Вложить прокси
              </label>
              <button
                onClick={() =>
                  act(() =>
                    send(p, {
                      action: "archive",
                      name,
                      originals: orig,
                      proxies: prox,
                      revision: p.revision,
                    }),
                  )
                }
              >
                Упаковать проект
              </button>
              <label>
                Восстановить из файла .chave
                <input
                  type="file"
                  accept=".chave"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f)
                      void act(async () => {
                        await uploadFile(
                          p.id,
                          f,
                          () => {},
                          async (upload) => {
                            const r = await post<{ id: string }>(
                              "/backup-upload",
                              { id: p.id, upload, name, revision: p.revision },
                            );
                            setMessage("Восстановлен новый проект · " + r.id);
                          },
                        );
                      });
                  }}
                />
              </label>
              <div className="cha-wb-list">
                {records?.archives.map((a) => (
                  <div key={a.id}>
                    <strong>{a.name}</strong>
                    <small>
                      r{a.revision} · {(a.bytes / 1024 / 1024).toFixed(1)} МБ
                    </small>
                    <a
                      href={
                        api +
                        "/work-file?" +
                        new URLSearchParams({
                          project: p.id,
                          id: a.id,
                          kind: "archive",
                        })
                      }
                      download
                    >
                      Скачать архив
                    </a>
                    <button
                      onClick={() =>
                        act(async () => {
                          const r = await send<{
                            files: number;
                            sha256Manifest: string;
                          }>(p, { action: "verifyArchive", id: a.id });
                          setMessage(
                            "SHA-256 проверена · " +
                              r.files +
                              " файлов · " +
                              r.sha256Manifest.slice(0, 12),
                          );
                        })
                      }
                    >
                      Проверить SHA-256
                    </button>
                    <button
                      onClick={() =>
                        act(async () => {
                          const r = await send<{ id: string }>(p, {
                            action: "restoreArchive",
                            revision: p.revision,
                            id: a.id,
                            name: (name || a.name) + " · копия",
                          });
                          setMessage("Восстановлен новый проект · " + r.id);
                        })
                      }
                    >
                      Восстановить проект
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </fieldset>
        {working && <p role="status">Обработка…</p>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
      </section>
    </details>
  );
}
