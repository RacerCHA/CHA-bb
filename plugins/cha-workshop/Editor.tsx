import React, { useCallback, useEffect, useRef, useState } from "react";
import { Agent } from "./Agent";
import { Viewport } from "./Viewport";
import { References } from "./References";
import { Concept } from "./Concept";
import { api, asset, err, imageFile, json, post, size, upload } from "./client";
import type { Asset, Workspace } from "./types";
const tabs = [
  "Состав",
  "Агент",
  "ТЗ",
  "Референсы",
  "Концепты",
  "Файлы",
  "Проверки",
] as const;
type Tab = (typeof tabs)[number];
const modes = ["Модель", "Рядом", "Изображение"] as const;
type Mode = (typeof modes)[number];
export function Editor({ id, back }: { id: string; back: () => void }) {
  const [ws, setWs] = useState<Workspace | null>(null),
    [tab, setTab] = useState<Tab>("Состав"),
    [mode, setMode] = useState<Mode | "auto">("auto"),
    [chosen, setChosen] = useState(""),
    [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(""),
    [historical, setHistorical] = useState(""),
    [units, setUnits] = useState("mm"),
    [draft, setDraft] = useState<string | null>(null);
  const [fold, setFold] = useState(false),
    [partFilter, setPartFilter] = useState("");
  const [panelWidth, setPanelWidth] = useState(
    () => Number(localStorage.getItem("cha-workshop-panel-width")) || 360,
  );
  function resizePanel(px: number) {
    const width = Math.max(285, Math.min(660, Math.round(px)));
    setPanelWidth(width);
    localStorage.setItem("cha-workshop-panel-width", String(width));
  }
  const uploadInput = useRef<HTMLInputElement>(null),
    role = useRef("reference"),
    request = useRef(0),
    seq = useRef(Promise.resolve()),
    live = useRef(true);
  const refresh = useCallback(async () => {
    const ticket = ++request.current;
    const res: Workspace = await json(
      api +
        "/workspace?" +
        new URLSearchParams({
          p: id,
          ...(historical ? { r: historical } : {}),
        }),
    );
    if (ticket === request.current && live.current) setWs(res);
  }, [id, historical]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      request.current++;
    };
  }, []);
  useEffect(() => {
    const load = () => refresh().catch((e) => live.current && setError(err(e)));
    void load();
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 6000);
    return () => {
      clearInterval(interval);
      request.current++;
    };
  }, [refresh]);
  const rev = ws?.revision,
    r = rev?.id ?? null,
    latest = r === (ws?.project.latestRevision ?? null);
  const pinnedName = ws?.approvedConcept?.name;
  useEffect(() => {
    if (pinnedName) {
      setChosen("");
      setMode("auto");
    }
  }, [pinnedName]);
  const briefBase = useRef("");
  if (draft === null && ws) briefBase.current = ws.brief;
  const revisionKey = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!ws || revisionKey.current === r) return;
    revisionKey.current = r;
    setSelected([]);
    setPartFilter("");
    // Serialize view writes so a slow click cannot restore an older selection.
    record(r, []);
  }, [r, !!ws]);
  function record(revision: string | null, names: string[]) {
    seq.current = seq.current
      .then(() => post(api + "/view", { id, r: revision, selected: names }))
      .then(() => {})
      .catch((e) => {
        if (live.current) setError(err(e));
      });
  }
  function pick(name: string, multi: boolean) {
    const next = multi
      ? selected.includes(name)
        ? selected.filter((n) => n !== name)
        : [...selected, name]
      : [name];
    setSelected(next);
    record(r, next);
  }
  async function run(label: string, fn: () => Promise<unknown>) {
    setError("");
    setBusy(label);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(err(e));
    } finally {
      setBusy("");
    }
  }
  function chooseFile(kind: string) {
    role.current = kind;
    const el = uploadInput.current;
    if (!el) return;
    el.accept =
      kind === "model"
        ? ".step,.stp,.fcstd,.blend,.obj,.glb"
        : kind === "concept"
          ? "image/png,image/jpeg,image/webp"
          : "image/png,image/jpeg,image/webp,.pdf";
    el.click();
  }
  if (!ws)
    return (
      <div className="cw cw-loading">
        <button onClick={back}>‹ Мастерская</button>
        {error ? (
          <p role="alert">
            {error}{" "}
            <button onClick={() => refresh().catch((e) => setError(err(e)))}>
              Повторить
            </button>
          </p>
        ) : (
          <p>Открытие проекта…</p>
        )}
      </div>
    );
  const files = [...ws.drafts, ...(rev?.files ?? [])],
    concepts = files.filter((f) => f.role === "concept" && imageFile(f)),
    pin = ws.approvedConcept,
    conceptList = pin
      ? [pin, ...concepts.filter((f) => f.name !== pin.name)]
      : concepts,
    legacy = files.filter(
      (f) => f.role === "reference" || /\.pdf$/i.test(f.name),
    ),
    images = [
      ...conceptList,
      ...ws.references.filter(imageFile),
      ...legacy.filter(imageFile),
    ],
    picture = images.find((f) => f.name === chosen) ?? pin ?? images[0];
  function show(f: Asset) {
    setChosen(f.name);
    setMode(rev ? "Рядом" : "Изображение");
  }
  async function approve(f: Asset | null) {
    await post(api + "/approve", {
      id,
      r,
      name: f?.name ?? null,
      draft: !!f?.draft,
      previous: pin?.name ?? null,
    });
    if (f) show(f);
  }
  const available: Mode[] = rev
    ? picture
      ? [...modes]
      : ["Модель"]
    : picture
      ? ["Изображение"]
      : [];
  const preferred = mode === "auto" ? (pin && rev ? "Рядом" : "Модель") : mode;
  const current = available.includes(preferred) ? preferred : available[0];
  const geometry = rev?.files.find((f) => f.role === "preview"),
    parts = rev?.objects ?? [];
  const printable =
    selected.length > 0 &&
    selected.every((n) =>
      parts.some((o) => o.name === n && (!o.role || o.role === "part")),
    );
  const currentPart =
    selected.length === 1 ? parts.find((o) => o.name === selected[0]) : null;
  function inspector(t: Tab) {
    setFold(false);
    setTab(t);
  }
  const allowWrite = latest && !busy;
  function downloads(list: Asset[]) {
    return list.map((f) => (
      <a className="cw-file" key={f.name} href={asset(id, r, f, true)} download>
        <span>
          <strong>{f.title || f.name}</strong>
          <small>
            {f.name.split(".").pop()?.toUpperCase()} · {size(f.bytes)}
          </small>
        </span>
        <span aria-hidden>↓</span>
      </a>
    ));
  }
  return (
    <main className="cw cw-editor">
      <header className="cw-title">
        <button onClick={back} aria-label="Назад в мастерскую">
          ‹ Мастерская
        </button>
        <h1>{ws.project.name}</h1>
        {rev && (
          <select
            aria-label="Ревизия"
            value={historical}
            onChange={(e) => {
              setHistorical(e.target.value);
              setError("");
            }}
          >
            <option value="">R{ws.history[0].number} · Актуальная</option>
            {ws.history.slice(1).map((v) => (
              <option key={v.id} value={v.id}>
                R{v.number} · {v.label}
              </option>
            ))}
          </select>
        )}
      </header>
      {error && (
        <div role="alert">
          {error}
          <button onClick={() => setError("")} aria-label="Закрыть сообщение">
            ×
          </button>
        </div>
      )}
      <div
        className={"cw-layout" + (fold ? " cw-fold" : "")}
        style={{ "--cw-panel-width": panelWidth + "px" } as React.CSSProperties}
      >
        <section className="cw-stage">
          <div className="cw-bar">
            <div className="cw-segment">
              {available.map((m) => (
                <button
                  aria-pressed={current === m}
                  onClick={() => setMode(m)}
                  key={m}
                >
                  {m}
                </button>
              ))}
            </div>
            <button
              onClick={() => setFold(!fold)}
              aria-label={fold ? "Показать панель" : "Скрыть панель"}
            >
              {fold ? "← Панель" : "Панель →"}
            </button>
          </div>
          <div className={"cw-views" + (current === "Рядом" ? " cw-pair" : "")}>
            {geometry && current !== "Изображение" && (
              <Viewport
                key={r}
                camera={ws.camera}
                onSave={(camera) =>
                  run("Сохранение ракурса…", () =>
                    post(api + "/camera", { id, r, camera }),
                  )
                }
                url={asset(id, r, geometry)}
                selected={selected}
                onPick={pick}
              />
            )}
            {picture && current !== "Модель" && (
              <figure>
                <img
                  src={asset(id, r, picture)}
                  alt={picture.title || picture.name}
                />
                <figcaption>
                  {picture.name === pin?.name
                    ? "Утверждённый концепт"
                    : picture.role === "concept"
                      ? "Вариант концепта"
                      : "Референс"}{" "}
                  · {picture.title || picture.name}
                </figcaption>
              </figure>
            )}
            {!available.length && (
              <div className="cw-empty">
                <h2>Первая модель</h2>
                <button
                  className="cw-primary"
                  onClick={() => inspector("Агент")}
                >
                  Поставить задачу агенту
                </button>
                <button onClick={() => inspector("Файлы")}>
                  Импортировать модель
                </button>
                <button onClick={() => inspector("Концепты")}>
                  Добавить концепт
                </button>
              </div>
            )}
          </div>
          <footer className="cw-foot" role="status">
            <span>
              {busy ||
                (!latest
                  ? "Архивная ревизия"
                  : rev
                    ? "R" + rev.number + " · " + rev.label
                    : "Проект без ревизий")}
            </span>
            {selected.length > 0 ? (
              <button onClick={() => inspector("Агент")}>
                Агенту · {selected.length} выбрано ↗
              </button>
            ) : (
              <span>{rev ? "Объектов " + parts.length : ""}</span>
            )}
          </footer>
        </section>
        {!fold && (
          <aside className="cw-panel">
            <div
              className="cw-grip"
              role="separator"
              aria-label="Ширина панели проекта"
              aria-orientation="vertical"
              aria-valuemin={285}
              aria-valuemax={660}
              aria-valuenow={panelWidth}
              tabIndex={0}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  resizePanel(
                    e.currentTarget.parentElement!.getBoundingClientRect()
                      .right - e.clientX,
                  );
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  resizePanel(panelWidth + (e.key === "ArrowLeft" ? 20 : -20));
                }
              }}
            />
            <nav aria-label="Панели проекта">
              {tabs.map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  onClick={() => setTab(t)}
                >
                  {t}
                </button>
              ))}
            </nav>
            {tab === "Агент" ? (
              <Agent ws={ws} selected={selected} refresh={refresh} />
            ) : (
              <div className="cw-inside">
                {tab === "Состав" && (
                  <>
                    <h2>
                      Объекты сборки <small>{parts.length}</small>
                    </h2>
                    {currentPart && (
                      <section className="cw-readout">
                        <h3>Габариты, мм</h3>
                        <strong>
                          {currentPart.dimensionsMm
                            .map((x) =>
                              x.toLocaleString("ru", {
                                maximumFractionDigits: 2,
                              }),
                            )
                            .join(" × ")}
                        </strong>
                        {typeof currentPart.nonManifoldEdges === "number" && (
                          <small>
                            Рёбра non-manifold · {currentPart.nonManifoldEdges}
                          </small>
                        )}
                        {(!currentPart.role || currentPart.role === "part") && (
                          <small>
                            {currentPart.dimensionsMm.every(
                              (x) => x <= 300.0001,
                            )
                              ? "В пределах 300 мм"
                              : "Превышен предел 300 мм"}
                          </small>
                        )}
                      </section>
                    )}
                    {parts.length > 6 && (
                      <input
                        type="search"
                        aria-label="Найти объект"
                        placeholder="Найти объект…"
                        value={partFilter}
                        onChange={(e) => setPartFilter(e.target.value)}
                      />
                    )}
                    {parts
                      .filter((p) =>
                        p.name.toLowerCase().includes(partFilter.toLowerCase()),
                      )
                      .map((p) => (
                        <label className="cw-part" key={p.name}>
                          <input
                            type="checkbox"
                            checked={selected.includes(p.name)}
                            onChange={() => pick(p.name, true)}
                          />
                          <span>{p.name}</span>
                        </label>
                      ))}
                    {!parts.length && (
                      <p>
                        Состав появится после построения или импорта модели.
                      </p>
                    )}
                  </>
                )}
                {tab === "ТЗ" && (
                  <>
                    <h2>Техническое задание</h2>
                    <label>
                      Требования к изделию
                      <textarea
                        className="cw-brief"
                        maxLength={20000}
                        value={draft ?? ws.brief}
                        onChange={(e) => setDraft(e.target.value)}
                      />
                    </label>
                    <button
                      className="cw-primary"
                      disabled={!!busy || draft === null || draft === ws.brief}
                      onClick={() =>
                        run("Сохранение ТЗ…", async () => {
                          await post(api + "/brief", {
                            id,
                            brief: draft,
                            previous: briefBase.current,
                          });
                          setDraft(null);
                        })
                      }
                    >
                      Сохранить ТЗ
                    </button>
                    <small>
                      {ws.project.profile === "cockpit"
                        ? "Профиль личного кокпита"
                        : "Общий инженерный профиль"}
                    </small>
                  </>
                )}
                {tab === "Референсы" && (
                  <References
                    project={id}
                    r={r}
                    legacy={legacy}
                    onChange={refresh}
                    compare={show}
                  />
                )}
                {tab === "Концепты" && (
                  <>
                    <h2>Концепты проекта</h2>
                    <button
                      disabled={!allowWrite}
                      onClick={() => chooseFile("concept")}
                    >
                      ＋ Загрузить концепт
                    </button>
                    {conceptList.map((f) => (
                      <article className="cw-concept" key={f.name}>
                        <button className="cw-thumb" onClick={() => show(f)}>
                          <img src={asset(id, r, f)} alt="" />
                          <span>
                            {f.name === pin?.name
                              ? "Утверждённый концепт"
                              : "Вариант"}
                            <strong>{f.title || f.name}</strong>
                          </span>
                        </button>
                        <button
                          disabled={!allowWrite}
                          onClick={() =>
                            run("Сохранение выбора…", () =>
                              approve(f.name === pin?.name ? null : f),
                            )
                          }
                        >
                          {f.name === pin?.name
                            ? "Снять закрепление"
                            : "Утвердить и закрепить"}
                        </button>
                      </article>
                    ))}
                    {latest && (
                      <Concept
                        id={id}
                        r={r}
                        initial={ws.brief}
                        images={images}
                        stageImages={ws.references.filter(
                          (f) => f.stages.includes("concept") && imageFile(f),
                        )}
                        refresh={refresh}
                      />
                    )}
                  </>
                )}
                {tab === "Проверки" && (
                  <>
                    <h2>Проверки {rev && "R" + rev.number}</h2>
                    {rev ? (
                      <>
                        <dl className="cw-checks">
                          {[
                            [
                              "Геометрия",
                              rev.checks?.digitalGeometryInspected
                                ? "Измерена"
                                : "Без измерения",
                            ],
                            [
                              "Сборка на изделии",
                              rev.checks?.physicalFitVerified
                                ? "Подтверждена"
                                : "Без подтверждения",
                            ],
                            [
                              "Прочность",
                              rev.checks?.strengthVerified
                                ? "Подтверждена"
                                : "Без подтверждения",
                            ],
                            ...(rev.stepRoundTripValid !== undefined
                              ? [
                                  [
                                    "Повторное чтение STEP",
                                    rev.stepRoundTripValid
                                      ? "Пройдено"
                                      : "Ошибка",
                                  ],
                                ]
                              : []),
                          ].map(([k, v]) => (
                            <div key={k}>
                              <dt>{k}</dt>
                              <dd>{v}</dd>
                            </div>
                          ))}
                        </dl>
                        {rev.printChecks?.map((p) => (
                          <p key={p.name}>
                            {p.name} ·{" "}
                            {p.within300
                              ? "В пределах 300 мм"
                              : "Больше 300 мм"}{" "}
                            ·{" "}
                            {p.closedMesh ? "Сетка замкнута" : "Открытая сетка"}
                          </p>
                        ))}
                        {downloads(files.filter((f) => f.role === "checks"))}
                        <h2>Инженерное ревью</h2>
                        {ws.reviews.length ? (
                          ws.reviews.map((review) => (
                            <section key={review.created} className="cw-review">
                              <small>
                                {new Date(review.created).toLocaleString("ru")}
                              </small>
                              {[
                                ["Сходство", review.shape],
                                ["Размеры", review.dimensions],
                                ["Собираемость", review.assembly],
                                ["Изготовление", review.fabrication],
                              ].map(([k, v]) => (
                                <p key={k}>
                                  <b>{k}</b> {v}
                                </p>
                              ))}
                            </section>
                          ))
                        ) : (
                          <p>Для этой ревизии ещё нет заключения.</p>
                        )}
                      </>
                    ) : (
                      <p>Проверки появятся после создания модели.</p>
                    )}
                  </>
                )}
                {tab === "Файлы" && (
                  <>
                    <h2>Импорт модели</h2>
                    <label>
                      Единицы OBJ
                      <select
                        value={units}
                        onChange={(e) => setUnits(e.target.value)}
                      >
                        <option value="mm">Миллиметры</option>
                        <option value="cm">Сантиметры</option>
                        <option value="m">Метры</option>
                      </select>
                    </label>
                    <button
                      disabled={!allowWrite}
                      onClick={() => chooseFile("model")}
                    >
                      Импортировать в новую ревизию
                    </button>
                    {rev && (
                      <>
                        <h2>Печать</h2>
                        <button
                          disabled={!allowWrite || !printable}
                          onClick={() =>
                            run("Экспорт STL…", () =>
                              post(api + "/print", { id, r, selected }),
                            )
                          }
                        >
                          Экспорт STL выбранных деталей
                        </button>
                        {!printable && (
                          <small>
                            Отметьте печатные детали в составе сборки.
                          </small>
                        )}
                      </>
                    )}
                    <h2>Файлы {rev ? "R" + rev.number : "проекта"}</h2>
                    {downloads(files)}
                    {!files.length && <p>Файлов пока нет.</p>}
                  </>
                )}
              </div>
            )}
          </aside>
        )}
      </div>
      <input
        type="file"
        hidden
        ref={uploadInput}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f)
            void run("Добавление " + f.name + "…", () =>
              upload(id, r, role.current, f, f.name, units),
            );
        }}
      />
    </main>
  );
}
