import { ScrubField } from "./InspectorControl";
import React, { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderOpen,
  Headphones,
  Image as ImageIcon,
  Layers,
  Palette,
  Pin,
  Search,
  Upload,
} from "lucide-react";
import { post } from "./client";
import { api } from "./urls";
import type { Project } from "./model";
import type {
  CreativeAction,
  Brand,
  CreativeLibraryState,
  Generation,
  MotionPackage,
} from "./creative-library-model";
import type { CatalogItem } from "./creative-library-catalog";
import type { ConnectionParameter } from "./creative-library-connection";
import type { Provider } from "./creative-library-providers";
import "./creative-library.css";
type Job = {
  id: string;
  state: string;
  error?: string;
  remote?: string;
  spec: Generation;
};
type List = {
  brands: Brand[];
  packages: Omit<MotionPackage, "archive">[];
  versions: CreativeLibraryState["versions"];
  pins: CreativeLibraryState["pins"];
  jobs: Job[];
};
type Card = Pick<
  CatalogItem,
  | "id"
  | "name"
  | "description"
  | "group"
  | "version"
  | "mode"
  | "tags"
  | "colors"
  | "poster"
  | "posterUrl"
  | "filmstrips"
  | "origin"
>;
type SearchResult = {
  items: Card[];
  groups: Record<string, number>;
  total: number;
};
const groups: Record<string, string> = {
  "project-package": "Пакеты проекта",
  "remote-motion": "OpenDesign · удалённая публикация",
  motion: "Шаблоны Motion",
  component: "Компоненты",
  "design-template": "Шаблоны Design",
  "design-system": "Дизайн-системы",
  "design-skill": "Навыки Design",
  brand: "Бренд-киты",
  skill: "Навыки Motion",
  "core-skill": "Основные навыки",
  font: "Шрифты",
  builtin: "Готовые проекты",
  showcase: "Витрина",
  example: "Примеры",
  "example-brand": "Примеры брендов",
  collection: "Коллекции",
  sound: "Рецепты звука",
  cinema: "Рецепты Cinema",
  voice: "Прослушивание голосов",
  package: "Motion Package",
  "design-craft": "Практики Design",
  "design-route": "Сценарии Design",
};
const modes: Record<string, string> = {
  "package-local": "В проекте",
  editable: "Редактируется",
  "editable-candidate": "Исходник-кандидат",
  "design-source": "Исходник Design",
  recipe: "Рецепт",
  reference: "Внешний пример",
  "remote-source": "Удалённый исходник",
  "remote-font": "Шрифт по ссылке",
  package: "Пакет",
  brand: "Бренд-кит",
  preset: "Рецепт",
  audition: "Прослушивание",
  collection: "Коллекция",
};
const kindNames: Record<string, string> = {
  image: "Изображение",
  video: "Видео",
  speech: "Диктор",
  music: "Музыка",
  sfx: "Шумы и эффекты",
};
const url = (project: string, id: string, slot: string) =>
  api + "/creative-file?" + new URLSearchParams({ project, id, slot });
const statusName: Record<string, string> = {
  queued: "В очереди",
  running: "Генерируется",
  done: "Готово",
  failed: "Ошибка",
  cancelled: "Отменено",
};
const defaultBrand = (): Brand => ({
  id: crypto.randomUUID(),
  name: "Новый бренд",
  version: 1,
  style: {
    background: "#121922",
    foreground: "#ffffff",
    primary: "#ef782f",
    onPrimary: "#111111",
    surface: "#283246",
    headingFont: "Arial",
    bodyFont: "Arial",
    radius: "8px",
    gradient: "none",
  },
  palette: ["#121922", "#ffffff", "#ef782f", "#283246"],
  hierarchy: [],
  spacing: [],
  materials: [],
  components: [],
  rules: [],
  sources: [],
});
export function CreativeLibrary({
  project,
  refresh,
  onError,
}: {
  project: Project;
  refresh: () => void | Promise<unknown>;
  onError?: (m: string) => void;
}) {
  const [tab, tabTo] = useState("Каталог"),
    [query, setQuery] = useState(""),
    [group, setGroup] = useState(""),
    [mode, setMode] = useState(""),
    [collection, setCollection] = useState(""),
    [offset, page] = useState(0),
    [results, setResults] = useState<SearchResult>({
      items: [],
      groups: {},
      total: 0,
    });
  const [detail, setDetail] = useState<CatalogItem | null>(null),
    [selectedFile, selectFile] = useState(""),
    [source, setSource] = useState(""),
    [related, setRelated] = useState<Card[]>([]),
    [list, setList] = useState<List>({
      packages: [],
      brands: [],
      versions: [],
      pins: [],
      jobs: [],
    });
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [browseStamp, setBrowseStamp] = useState(0);
  const [entryFrame, setFrame] = useState(0),
    [track, setTrack] = useState("v1"),
    [clip, setClip] = useState(""),
    [brand, setBrand] = useState<Brand>(defaultBrand),
    [site, setSite] = useState(""),
    [part, setPart] = useState(""),
    [pack, setPack] = useState(""),
    [packName, setPackName] = useState("motion-study"),
    [packVersion, setPackVersion] = useState("1.0.0"),
    [motion, setMotion] = useState(""),
    [design, setDesign] = useState(""),
    [fileInfo, showInfo] = useState("");
  const [providerStatus, setProviderStatus] = useState<"loading"|"ready"|"error">("loading");
  const [providerRetry, retryProviders] = useState(0);
  const [providers, setProviders] = useState<Provider[]>([]),
    [kind, setKind] = useState<Generation["kind"]>("image"),
    [provider, setProvider] = useState(""),
    [prompt, setPrompt] = useState(""),
    [refs, setRefs] = useState<string[]>([]),
    [voice, setVoice] = useState(""),
    [seconds, setSeconds] = useState(6),
    [speed, setSpeed] = useState(1),
    [style, setStyle] = useState<Generation["style"]>("pulse"),
    [format, setFormat] = useState("640x360"),
    [seed, setSeed] = useState(1),
    [parent, setParent] = useState(""),
    [sourceId, setSourceId] = useState(""),
    [sample, setSample] = useState<{ id: string; slot: string } | null>(null);
  const [options, setOptions] = useState<
    Record<string, string | number | boolean>
  >({});
  const [shelf, setShelf] = useState<
      {
        project: string;
        projectName: string;
        name: string;
        version: CreativeLibraryState["versions"][number];
      }[]
    >([]),
    [shelfQ, setShelfQ] = useState(""),
    [assetURL, setAssetURL] = useState(""),
    [assetName, setAssetName] = useState("");
  const upload = useRef<HTMLInputElement>(null),
    dseq = useRef(0),
    rev = useRef(project.revision);
  rev.current = Math.max(rev.current, project.revision);
  const req = <T,>(a: unknown) =>
    post<T>("/creative", { id: project.id, request: a });
  const fail = (e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    setError(message);
    onError?.(message);
  };
  async function fetchList() {
    setList(await req<List>({ action: "list" }));
  }
  useEffect(() => {
    let alive = true;
    req<List>({ action: "list" })
      .then((v) => {
        if (alive) setList(v);
      })
      .catch(fail);
    return () => { alive = false; };
  }, [project.id, project.revision, browseStamp]);
  useEffect(() => {
    let alive = true;
    setProviderStatus("loading");
    req<{ list: Provider[] }>({ action: "providers" })
      .then((v) => {
        if (alive) { setProviders(v.list); setProviderStatus("ready"); }
      })
      .catch(e=>{if(alive){setProviderStatus("error");fail(e);}});
    return () => { alive = false; };
  }, [project.id, providerRetry]);
  useEffect(() => {
    if (!list.jobs.some((j) => ["running", "queued"].includes(j.state))) return;
    const id = setInterval(() => void fetchList().catch(fail), 1500);
    return () => clearInterval(id);
  }, [list.jobs]);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      req<SearchResult>({
        action: "search",
        query,
        group: group || undefined,
        mode: mode || undefined,
        collection: collection || undefined,
        offset,
        limit: 24,
      })
        .then((v) => {
          if (alive) setResults(v);
        })
        .catch(fail);
    }, 130);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [project.id, query, group, mode, collection, offset]);
  useEffect(() => {
    page(0);
  }, [group, mode, query, collection]);
  const available = providers.filter((p) => p.kinds.includes(kind));
  const selected =
    available.find((p) => p.id === provider) ??
    available.find(
      (p) =>
        p.id === project.catalog?.creative?.modelDefaults?.[kind]?.provider,
    ) ??
    available.find((p) => p.available) ??
    available[0];
  const voices = (selected?.parameters?.voices as string[] | undefined) ?? [];
  async function perform<T extends { revision?: number }>(
    a: Record<string, unknown>,
    message: string,
    after?: (result: T) => void,
    write = true,
  ) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await req<T>({ ...a, ...(write && { revision: rev.current }) });
      if (r.revision) rev.current = r.revision;
      after?.(r);
      setNotice(message);
      await fetchList();
      await refresh();
      return r;
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  async function open(id: string) {
    const token = ++dseq.current;
    setError("");
    setSource("");
    try {
      const v = await req<CatalogItem>({ action: "get", id });
      if (token !== dseq.current) return;
      setDetail(v);
      selectFile(
        v.guide ??
          v.entry ??
          v.files[0] ??
          (v.group === "remote-motion"
            ? v.remote?.find((f) => f.path === "TEMPLATE.md")?.path
            : "") ??
          "",
      );
      const near = await req<SearchResult>({
        action: "recommend",
        id,
        limit: 4,
      });
      if (token === dseq.current) setRelated(near.items);
    } catch (e) {
      fail(e);
    }
  }
  useEffect(() => {
    if (!detail || !selectedFile) {
      setSource("");
      return;
    }
    let ok = true;
    req<{ text: string }>({
      action: "get",
      id: detail.id,
      version: detail.version,
      file: selectedFile,
    })
      .then((v) => {
        if (ok) setSource(v.text);
      })
      .catch(fail);
    return () => {
      ok = false;
    };
  }, [detail?.id, selectedFile]);
  useEffect(() => setOptions({}), [kind, selected?.id]);
  const commitBrand = () =>
    void perform<{ brand: Brand; revision: number }>(
      { action: "brandSave", brand },
      "Версия бренд-кита сохранена",
      (v) => setBrand(v.brand),
    );
  const field = (key: "name", v: string) => setBrand({ ...brand, [key]: v });
  const clipOptions = project.timeline.clips.map((c) => (
    <option key={c.id} value={c.id}>
      {c.text || project.media.find((m) => m.id === c.media)?.name || c.id} ·{" "}
      {c.id}
    </option>
  ));
  const trackSelect = (
    <label>
      Дорожка
      <select value={track} onChange={(e) => setTrack(e.target.value)}>
        {project.timeline.tracks
          .filter((t) => !t.locked)
          .map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
      </select>
    </label>
  );
  const frameInput = (
    <ScrubField draftOnly label="Кадр секвенции" value={entryFrame} min={0} unit="кадр" onCommit={setFrame} />
  );
  function cover(c: Card) {
    return c.poster ? (
      <img alt="" src={url(project.id, c.id, "poster")} />
    ) : c.filmstrips?.[0]?.file ? (
      <img alt="" src={url(project.id, c.id, "filmstrip-0")} />
    ) : c.posterUrl ? (
      <img
        loading="lazy"
        referrerPolicy="no-referrer"
        alt=""
        src={c.posterUrl}
      />
    ) : c.colors?.length ? (
      <span className="cr-palette">
        {c.colors.slice(0, 4).map((color, i) => (
          <i key={i} style={{ background: color }} />
        ))}
      </span>
    ) : (
      <span className="cr-icon">
        {c.group === "font" ? (
          "Aa"
        ) : c.group === "voice" || c.group === "sound" ? (
          <Headphones />
        ) : c.mode === "recipe" ? (
          <BookOpen />
        ) : c.group === "cinema" ? (
          <Film />
        ) : (
          <Layers />
        )}
      </span>
    );
  }
  return (
    <section className="cr-library">
      <header>
        <h3>Творческая библиотека</h3>
        <nav aria-label="Разделы библиотеки">
          {["Каталог", "Бренды", "Cinema и Sound", "Пакеты"].map((v) => (
            <button
              key={v}
              className={v === tab ? "cr-active" : ""}
              onClick={() => {
                tabTo(v);
                setError("");
                setNotice("");
              }}
            >
              {v}
            </button>
          ))}
        </nav>
      </header>
      {error && (
        <p className="cr-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="cr-feedback">
          <Check size={14} /> {notice}
        </p>
      )}
      {tab === "Каталог" && (
        <>
          <div className="cr-search">
            <Search size={16} />
            <input
              aria-label="Поиск по библиотеке"
              placeholder="Название, стиль, назначение…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              aria-label="Тип каталога"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            >
              <option value="">Все каталоги</option>
              {Object.entries(results.groups).map(([v, n]) => (
                <option key={v} value={v}>
                  {groups[v] ?? v} · {n}
                </option>
              ))}
            </select>
            <select
              aria-label="Доступность источника"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="">Все источники</option>
              {Object.entries(modes).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div className="cr-pager">
            <button
              disabled={busy}
              onClick={() =>
                void perform(
                  { action: "catalogSync" },
                  "Удалённая публикация проверена",
                  () => {
                    setGroup("remote-motion");
                    setQuery("");
                    page(0);
                  },
                )
              }
            >
              Подключить каталог OpenDesign
            </button>
            <span>
              {results.total} материалов{" "}
              {collection && (
                <button onClick={() => setCollection("")}>
                  × {collection}
                </button>
              )}
            </span>
            <button
              aria-label="Предыдущая страница"
              disabled={!offset}
              onClick={() => page(Math.max(0, offset - 24))}
            >
              <ChevronLeft size={15} />
            </button>
            <span>{Math.floor(offset / 24) + 1}</span>
            <button
              aria-label="Следующая страница"
              disabled={offset + 24 >= results.total}
              onClick={() => page(offset + 24)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
          <div className="cr-layout">
            <div className="cr-cards">
              {results.items.map((c) => (
                <button
                  key={c.id}
                  aria-pressed={detail?.id === c.id}
                  onClick={() => void open(c.id)}
                >
                  {cover(c)}
                  <strong>{c.name}</strong>
                  <small>{modes[c.mode] ?? c.mode}</small>
                </button>
              ))}
            </div>
            {detail && (
              <aside className="cr-detail">
                <h4>{detail.name}</h4>
                <p>{detail.description}</p>
                <small>
                  {modes[detail.mode]} · {detail.version}
                </small>
                {/^https:\/\//.test(detail.origin) ? (
                  <a target="_blank" rel="noreferrer" href={detail.origin}>
                    Источник и происхождение ↗
                  </a>
                ) : (
                  <small>{detail.origin}</small>
                )}
                {detail.guideUrl && (
                  <a target="_blank" rel="noreferrer" href={detail.guideUrl}>
                    MOTION.md от издателя ↗
                  </a>
                )}
                {detail.reference && (
                  <a target="_blank" rel="noreferrer" href={detail.reference}>
                    Открыть референс ↗
                  </a>
                )}
                {!!detail.external?.length && (
                  <details>
                    <summary>
                      Внешние ресурсы · {detail.external.length}
                    </summary>
                    {detail.external.map((r, i) => (
                      <div key={r.path + i}>
                        <p>
                          {r.path} · {r.author}
                        </p>
                        <small>
                          {r.license} · SHA-256{" "}
                          {r.sha256 || "издатель не объявил"}
                        </small>
                        <a href={r.url} target="_blank" rel="noreferrer">
                          Оригинал ↗
                        </a>
                        <a href={r.terms} target="_blank" rel="noreferrer">
                          Условия ↗
                        </a>
                      </div>
                    ))}
                    <p>
                      Для анимации GSAP подключите лицензированный файл на хосте
                      через CHA_GSAP_RUNTIME. Для самостоятельного HTML
                      разместите его по пути /cha-runtime/gsap.js.
                    </p>
                  </details>
                )}
                {detail.filmstrips?.map((v, i) => (
                  <img
                    key={i}
                    className="cr-strip"
                    src={url(project.id, detail.id, "filmstrip-" + i)}
                    alt={"Лента кадров " + v.templateId}
                  />
                ))}
                {detail.preview && (
                  <audio
                    controls
                    src={url(project.id, detail.id, "audition")}
                  />
                )}
                <label>
                  Исходники и лицензии
                  <select
                    value={selectedFile}
                    onChange={(e) => selectFile(e.target.value)}
                  >
                    {[
                      ...new Set([
                        ...detail.files,
                        ...detail.notices,
                        ...(detail.group === "remote-motion"
                          ? (detail.remote?.flatMap((f) =>
                              f.path &&
                              /\.(html?|md|css|m?js|txt)$/i.test(f.path)
                                ? [f.path]
                                : [],
                            ) ?? [])
                          : []),
                      ]),
                    ].map((p) => (
                      <option key={p}>{p}</option>
                    ))}
                  </select>
                </label>
                {source && <pre tabIndex={0}>{source}</pre>}
                {detail.mode === "remote-font" && (
                  <div className="cr-row">
                    <label>
                      Композиция
                      <select
                        value={clip}
                        onChange={(e) => setClip(e.target.value)}
                      >
                        <option value="">Выберите Motion-клип</option>
                        {project.timeline.clips
                          .filter((c) => c.motion)
                          .map((v) => (
                            <option key={v.id}>{v.id}</option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Слой (ID)
                      <input
                        value={part}
                        onChange={(e) => setPart(e.target.value)}
                      />
                    </label>
                    <button
                      disabled={busy || !clip}
                      onClick={() =>
                        void perform(
                          {
                            action: "fontApply",
                            clip,
                            layer: part || undefined,
                            id: detail.id,
                            version: detail.version,
                          },
                          "Шрифт и лицензия сохранены с композицией",
                        )
                      }
                    >
                      Применить шрифт
                    </button>
                  </div>
                )}
                <div className="cr-row">
                  <button
                    disabled={busy}
                    onClick={() =>
                      void perform(
                        {
                          action: "pin",
                          id: detail.id,
                          version: detail.version,
                        },
                        "Версия закреплена",
                      )
                    }
                  >
                    <Pin size={14} /> Закрепить
                  </button>
                  {detail.mode === "package-local" ? (
                    <button
                      onClick={() => {
                        setPack(detail.id);
                        tabTo("Пакеты");
                      }}
                    >
                      Открыть пакет проекта
                    </button>
                  ) : detail.mode === "brand" ? (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void perform<{ brand: Brand; revision: number }>(
                          { action: "brandImport", id: detail.id },
                          "Бренд добавлен",
                          (r) => {
                            setBrand(r.brand);
                            tabTo("Бренды");
                          },
                        )
                      }
                    >
                      В бренд-киты
                    </button>
                  ) : detail.mode === "package" ? (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void perform<{ id: string; revision: number }>(
                          { action: "packageImport", catalogId: detail.id },
                          "Пакет импортирован",
                          (r) => {
                            setPack(r.id);
                            tabTo("Пакеты");
                          },
                        )
                      }
                    >
                      Импортировать пакет
                    </button>
                  ) : detail.mode === "collection" ? (
                    <button
                      onClick={() => {
                        setCollection(detail.id);
                        setGroup("");
                        setDetail(null);
                      }}
                    >
                      Открыть коллекцию
                    </button>
                  ) : detail.mode === "preset" ? (
                    <button
                      onClick={() => {
                        setPrompt(detail.description);
                        setKind(
                          detail.group === "cinema"
                            ? "video"
                            : detail.tags.some((v) => v.includes("SFX"))
                              ? "sfx"
                              : detail.tags.some((v) => v.includes("SPEECH"))
                                ? "speech"
                                : "music",
                        );
                        tabTo("Cinema и Sound");
                      }}
                    >
                      Использовать запрос
                    </button>
                  ) : null}
                </div>
                {[
                  "editable",
                  "editable-candidate",
                  "remote-source",
                  "design-source",
                ].includes(detail.mode) && (
                  <div className="cr-row">
                    {trackSelect}
                    {frameInput}
                    <button
                      disabled={busy}
                      onClick={() =>
                        void perform(
                          {
                            action: "apply",
                            id: detail.id,
                            version: detail.version,
                            track,
                            start: entryFrame,
                          },
                          "Редактируемая композиция добавлена",
                        )
                      }
                    >
                      Поместить в секвенцию
                    </button>
                  </div>
                )}
                <details>
                  <summary>Похожие материалы</summary>
                  {related.map((v) => (
                    <button key={v.id} onClick={() => void open(v.id)}>
                      {v.name}
                    </button>
                  ))}
                </details>
              </aside>
            )}
          </div>
        </>
      )}
      {tab === "Бренды" && (
        <div className="cr-form">
          <div className="cr-row">
            <label>
              Сохранённая версия
              <select
                value={
                  list.brands.some(
                    (v) => v.id === brand.id && v.version === brand.version,
                  )
                    ? brand.id + "@" + brand.version
                    : ""
                }
                onChange={(e) => {
                  const v = list.brands.find(
                    (x) => x.id + "@" + x.version === e.target.value,
                  );
                  if (v) setBrand(structuredClone(v));
                }}
              >
                <option value="">Новый бренд-кит</option>
                {list.brands.map((v) => (
                  <option
                    key={v.id + "@" + v.version}
                    value={v.id + "@" + v.version}
                  >
                    {v.name} · v{v.version}
                  </option>
                ))}
              </select>
            </label>
            <button onClick={() => setBrand(defaultBrand())}>
              Новый набор
            </button>
            <button
              onClick={() => {
                setGroup("brand");
                setQuery("");
                tabTo("Каталог");
              }}
            >
              Готовые бренд-киты
            </button>
          </div>
          <label>
            Название бренда
            <input
              value={brand.name}
              onChange={(e) => field("name", e.target.value)}
            />
          </label>
          <div className="cr-row">
            <label>
              Сайт-образец
              <input
                type="url"
                placeholder="https://…"
                value={site}
                onChange={(e) => setSite(e.target.value)}
              />
            </label>
            <button
              disabled={busy || !site}
              onClick={() =>
                void perform<{ revision: number; brand: Brand }>(
                  { action: "brandExtract", url: site, name: brand.name },
                  "Образцы сайта сохранены",
                  (r) => setBrand(r.brand),
                )
              }
            >
              Извлечь с сайта
            </button>
          </div>
          <div className="cr-colors">
            {(
              [
                "background",
                "foreground",
                "primary",
                "onPrimary",
                "surface",
              ] as const
            ).map((k, i) => (
              <label key={k}>
                {["Фон", "Текст", "Акцент", "На акценте", "Плашка"][i]}
                <input
                  type="color"
                  value={brand.style[k]}
                  onChange={(e) => {
                    const v = e.target.value;
                    setBrand({
                      ...brand,
                      style: { ...brand.style, [k]: v },
                      palette: [...new Set([v, ...brand.palette])].slice(0, 18),
                    });
                  }}
                />
              </label>
            ))}
          </div>
          <div className="cr-row">
            {(["headingFont", "bodyFont", "radius", "gradient"] as const).map(
              (k, i) => (
                <label key={k}>
                  {
                    [
                      "Шрифт заголовка",
                      "Наборный шрифт",
                      "Скругление",
                      "Градиент",
                    ][i]
                  }
                  <input
                    value={brand.style[k]}
                    onChange={(e) =>
                      setBrand({
                        ...brand,
                        style: { ...brand.style, [k]: e.target.value },
                      })
                    }
                  />
                </label>
              ),
            )}
          </div>
          <details>
            <summary>Материалы, правила и происхождение</summary>
            <label>
              Логотип из медиатеки
              <select
                value={brand.logo ?? ""}
                onChange={(e) =>
                  setBrand({ ...brand, logo: e.target.value || undefined })
                }
              >
                <option value="">Без логотипа</option>
                {project.media
                  .filter((m) => m.kind === "image")
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
              </select>
            </label>
            {(["spacing", "hierarchy", "components", "rules"] as const).map(
              (k, i) => (
                <label key={k}>
                  {
                    ["Отступы", "Иерархия", "Варианты компонентов", "Правила"][
                      i
                    ]
                  }
                  <textarea
                    value={brand[k].join("\n")}
                    onChange={(e) =>
                      setBrand({ ...brand, [k]: e.target.value.split("\n") })
                    }
                  />
                </label>
              ),
            )}
            <label>
              Материалы · название | URL
              <textarea
                value={brand.materials
                  .map((m) => m.name + " | " + (m.url ?? ""))
                  .join("\n")}
                onChange={(e) =>
                  setBrand({
                    ...brand,
                    materials: e.target.value
                      .split("\n")
                      .filter(Boolean)
                      .map((l) => {
                        const [name, url] = l.split("|").map((v) => v.trim());
                        return { name, url };
                      }),
                  })
                }
              />
            </label>
            {brand.sources.map((v) => (
              <a key={v.url} href={v.url} target="_blank" rel="noreferrer">
                {v.label} ↗
              </a>
            ))}
          </details>
          <div className="cr-row">
            <button disabled={busy} onClick={commitBrand}>
              Сохранить версию бренда
            </button>
            <button
              disabled={busy || !list.brands.some((x) => x.id === brand.id)}
              onClick={() =>
                void perform(
                  {
                    action: "brandStudy",
                    id: brand.id,
                    version: brand.version,
                  },
                  "Создана секвенция Brand study · 12 секунд",
                )
              }
            >
              Собрать brand study · 12 с
            </button>
          </div>
          <div className="cr-row">
            <label>
              Область применения
              <select value={clip} onChange={(e) => setClip(e.target.value)}>
                <option value="">Вся секвенция</option>
                {clipOptions}
              </select>
            </label>
            <label>
              Слои Motion · ID через запятую
              <input
                value={part}
                onChange={(e) => setPart(e.target.value)}
                disabled={!clip}
              />
            </label>
            <button
              disabled={busy || !list.brands.some((x) => x.id === brand.id)}
              onClick={() =>
                void perform(
                  {
                    action: "brandApply",
                    id: brand.id,
                    version: brand.version,
                    clips: clip ? [clip] : undefined,
                    layers:
                      clip && part
                        ? { [clip]: part.split(",").map((x) => x.trim()) }
                        : undefined,
                  },
                  "Бренд применён",
                )
              }
            >
              Применить бренд
            </button>
          </div>
        </div>
      )}
      {tab === "Пакеты" && (
        <div className="cr-form">
          <div className="cr-row">
            <label>
              Motion Package
              <select
                value={pack}
                onChange={(e) => {
                  setPack(e.target.value);
                  showInfo("");
                }}
              >
                <option value="">Выберите пакет</option>
                {list.packages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id}
                  </option>
                ))}
              </select>
            </label>
            <input
              ref={upload}
              hidden
              type="file"
              accept=".zip"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                if (f.size > 16 * 1024 * 1024) {
                  fail("ZIP превышает 16 МиБ");
                  return;
                }
                const reader = new FileReader();
                reader.onload = () =>
                  void perform<{ revision: number; id: string }>(
                    {
                      action: "packageImport",
                      data: String(reader.result).split(",")[1],
                    },
                    "Пакет импортирован",
                    (v) => setPack(v.id),
                  );
                reader.readAsDataURL(f);
                e.target.value = "";
              }}
            />
            <button onClick={() => upload.current?.click()}>
              <Upload size={15} /> Импорт ZIP
            </button>
          </div>
          {pack && (
            <div className="cr-row">
              <button
                onClick={() =>
                  void perform(
                    { action: "packageVerify", id: pack },
                    "Хэши проверены",
                    (r) => showInfo(JSON.stringify(r, null, 2)),
                    false,
                  )
                }
              >
                Проверить SHA-256
              </button>
              <a href={url(project.id, pack, "package")} download>
                <Download size={15} /> Скачать ZIP
              </a>
              {trackSelect}
              {frameInput}
              <button
                disabled={busy}
                onClick={() =>
                  void perform(
                    { action: "apply", id: pack, start: entryFrame, track },
                    "Пакет применён",
                  )
                }
              >
                Применить пакет
              </button>
            </div>
          )}
          {fileInfo && <pre>{fileInfo}</pre>}
          <div className="cr-row">
            <label>
              Имя пакета
              <input
                value={packName}
                onChange={(e) => setPackName(e.target.value)}
              />
            </label>
            <label>
              Версия
              <input
                value={packVersion}
                onChange={(e) => setPackVersion(e.target.value)}
              />
            </label>
          </div>
          <label>
            Исходник
            <select value={clip} onChange={(e) => setClip(e.target.value)}>
              <option value="">Активная секвенция</option>
              {clipOptions}
            </select>
          </label>
          <label>
            MOTION.md
            <textarea
              value={motion}
              onChange={(e) => setMotion(e.target.value)}
              placeholder="Движение, сцены и тайминги"
            />
          </label>
          <label>
            DESIGN.md
            <textarea
              value={design}
              onChange={(e) => setDesign(e.target.value)}
              placeholder="Типографика, композиция и палитра"
            />
          </label>
          <div className="cr-row">
            <button
              disabled={busy}
              onClick={() =>
                void perform<{ revision: number; id: string }>(
                  {
                    action: "packageCreate",
                    name: packName,
                    version: packVersion,
                    description: packName,
                    clip: clip || undefined,
                    motion: motion || undefined,
                    design: design || undefined,
                  },
                  "Пакет создан",
                  (v) => setPack(v.id),
                )
              }
            >
              Создать из проекта
            </button>
            <button
              disabled={busy || !pack || !motion || !design}
              onClick={() =>
                void perform<{ revision: number; id: string }>(
                  {
                    action: "packageDerive",
                    id: pack,
                    name: packName,
                    version: packVersion,
                    motion,
                    design,
                  },
                  "Производный пакет сохранён",
                  (v) => setPack(v.id),
                )
              }
            >
              Сохранить производный
            </button>
          </div>
        </div>
      )}
      {tab === "Cinema и Sound" && (
        <div className="cr-form">
          <div className="cr-row">
            <label>
              Тип результата
              <select
                aria-label="Тип результата"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value as Generation["kind"]);
                  setProvider("");
                  setSample(null);
                }}
              >
                {Object.entries(kindNames).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Подключение
              <select
                aria-label="Подключение"
                disabled={providerStatus!=="ready" || !available.length}
                value={selected?.id ?? ""}
                onChange={(e) => setProvider(e.target.value)}
              >
                {available.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.available ? "" : " · подключение требуется"}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {providerStatus === "loading" && <small role="status">Проверяем подключения BB…</small>}
          {providerStatus === "error" && <button onClick={()=>{setError("");retryProviders(n=>n+1);}}>Повторить поиск подключений</button>}
          {providerStatus === "ready" && !available.length && <p>Для этого типа материала пока нет подключения. <a href="/settings/plugins" target="_blank" rel="noreferrer">Настройки BB ↗</a></p>}
          {selected?.available && (
            <button
              disabled={busy}
              onClick={() =>
                perform(
                  { action: "modelDefault", kind, provider: selected.id },
                  "Модель по умолчанию сохранена",
                )
              }
            >
              По умолчанию для проекта · {kindNames[kind]}
            </button>
          )}
          {selected && (
            <p>
              {selected.available ? selected.model : selected.setup}{" "}
              {selected.available && selected.id==="cha-photo-canvas" && <a href="/plugins/cha-photo-canvas/studio" target="_blank" rel="noreferrer">Открыть Photo Canvas ↗</a>}
              {!selected.available && (
                <a href="/settings/plugins" target="_blank" rel="noreferrer">
                  Настройки BB ↗
                </a>
              )}
            </p>
          )}
          <label>
            {kind === "speech" ? "Текст диктора" : "Задание"}
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          {["image", "video"].includes(kind) && (
            <div className="cr-row">
              <label>
                Референсы
                <select
                  multiple
                  value={refs}
                  onChange={(e) =>
                    setRefs(
                      Array.from(
                        e.target.selectedOptions,
                        (o) => o.value,
                      ).slice(0, 8),
                    )
                  }
                >
                  {project.media
                    .filter((m) => m.kind !== "audio")
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Размер
                <select
                  value={format}
                  onChange={(e) => setFormat(e.target.value)}
                >
                  {[
                    "640x360",
                    "360x640",
                    "512x512",
                    "1280x720",
                    "720x1280",
                  ].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
            </div>
          )}
          {kind === "speech" && (
            <div className="cr-row">
              <label>
                Голос
                <select
                  value={voice || voices[0] || ""}
                  onChange={(e) => setVoice(e.target.value)}
                >
                  {voices.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <ScrubField draftOnly label="Скорость" value={speed} min={0.5} max={2} step={0.1} unit="×" onCommit={setSpeed} />
              <button
                disabled={busy || !selected?.available || !voices.length}
                onClick={() =>
                  void perform(
                    {
                      action: "submit",
                      requestId: crypto.randomUUID(),
                      spec: {
                        kind: "speech",
                        provider: selected.id,
                        model: selected.model,
                        prompt:
                          prompt.slice(0, 120) ||
                          "Проверка голоса. Стартовая решётка готова.",
                        voice: voice || voices[0],
                        speed,
                      },
                    },
                    "Проба голоса добавлена в прослушивание",
                  )
                }
              >
                Проба голоса
              </button>
            </div>
          )}
          {["music", "sfx"].includes(kind) && (
            <div className="cr-row">
              <label>
                Характер
                <select
                  value={style}
                  onChange={(e) =>
                    setStyle(e.target.value as Generation["style"])
                  }
                >
                  {[
                    "pulse",
                    "ambient",
                    "impact",
                    "whoosh",
                    "click",
                    "riser",
                    "rain",
                  ].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <ScrubField draftOnly label="Seed" value={seed} min={1} max={2147483646} onCommit={setSeed} />
            </div>
          )}
          {["music", "sfx", "video"].includes(kind) && (
            <ScrubField draftOnly label="Длительность, с" value={seconds} min={0.1} max={120} step={0.1} unit="с" onCommit={setSeconds} />
          )}
          {(
            selected?.parameters.options as ConnectionParameter[] | undefined
          )?.map((rule) => rule.type === "number" ? (
            <div key={rule.key}>
              {typeof options[rule.key] === "number" ? <>
                <ScrubField draftOnly label={rule.label} value={Number(options[rule.key])} min={rule.min} max={rule.max}
                  step={rule.step} onCommit={v=>setOptions({...options,[rule.key]:v})}/>
                {!rule.required && <button onClick={()=>setOptions(v=>{const copy={...v};delete copy[rule.key];return copy;})}>По умолчанию · {rule.label}</button>}
              </> : <button onClick={()=>setOptions({...options,[rule.key]:rule.min})}>Задать · {rule.label}</button>}
            </div>
          ) : (

            <label key={rule.key}>
              {rule.label}
              {rule.type === "boolean" ? (
                <input
                  type="checkbox"
                  checked={!!options[rule.key]}
                  onChange={(e) =>
                    setOptions({ ...options, [rule.key]: e.target.checked })
                  }
                />
              ) : (
                <select
                  value={String(options[rule.key] ?? "")}
                  onChange={(e) =>
                    setOptions({ ...options, [rule.key]: e.target.value })
                  }
                >
                  <option value="">Выберите значение</option>
                  {rule.values.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              )}
            </label>
          ))}
          <label>
            Версия исходника
            <select value={parent} onChange={(e) => setParent(e.target.value)}>
              <option value="">Новый материал</option>
              {project.media.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          {(!prompt || !selected?.available) && <small className="cha-requirement" id="cha-generation-condition">{!selected?.available ? selected?.setup || "Выберите доступное подключение BB." : "Введите задание для выбранной модели."}</small>}
          <button
            aria-describedby={!prompt || !selected?.available ? "cha-generation-condition" : undefined}
            disabled={busy || !prompt || !selected?.available}
            onClick={() => {
              const [width, height] = format.split("x").map(Number);
              void perform(
                {
                  action: "submit",
                  requestId: crypto.randomUUID(),
                  spec: {
                    kind,
                    provider: selected.id,
                    model: selected.model,
                    prompt,
                    refs: ["video", "image"].includes(kind) ? refs : [],
                    width,
                    height,
                    voice: voice || voices[0],
                    seconds,
                    speed,
                    seed,
                    style,
                    parent: parent || undefined,
                    options: Object.keys(options).length ? options : undefined,
                  },
                },
                "Задание принято",
              );
            }}
          >
            Создать вариант
          </button>
          <details>
            <summary>Общая библиотека ассетов</summary>
            <div className="cr-row">
              <label>
                Поиск ассета
                <input
                  value={shelfQ}
                  onChange={(e) => setShelfQ(e.target.value)}
                />
              </label>
              <button
                onClick={() =>
                  void req<{ items: typeof shelf }>({
                    action: "shelf",
                    query: shelfQ,
                  })
                    .then((v) => setShelf(v.items))
                    .catch(fail)
                }
              >
                Найти версии
              </button>
            </div>
            {shelf.map((x) => (
              <article className="cr-job" key={x.project + x.version.id}>
                <strong>{x.name}</strong>
                <small>
                  {x.projectName} · v{x.version.version} · {x.version.source}
                </small>
                {x.version.spec && <p>{x.version.spec.prompt}</p>}
                {x.project !== project.id ? (
                  <button
                    onClick={() =>
                      void perform(
                        {
                          action: "adoptVersion",
                          from: x.project,
                          version: x.version.id,
                        },
                        "Версия добавлена в проект",
                      )
                    }
                  >
                    В текущий проект
                  </button>
                ) : (
                  <button
                    onClick={() => {
                      setSourceId(x.version.media);
                      setParent(x.version.media);
                      setPrompt(x.version.spec?.prompt ?? "");
                    }}
                  >
                    Выбрать версию
                  </button>
                )}
              </article>
            ))}
            <label>
              Публичная ссылка на исходник
              <input
                type="url"
                value={assetURL}
                onChange={(e) => setAssetURL(e.target.value)}
              />
            </label>
            <label>
              Имя файла с расширением
              <input
                value={assetName}
                onChange={(e) => setAssetName(e.target.value)}
              />
            </label>
            <button
              disabled={busy || !assetURL || !assetName}
              onClick={() =>
                void perform(
                  { action: "assetImport", name: assetName, url: assetURL },
                  "Исходник добавлен в общую библиотеку",
                )
              }
            >
              Импортировать по ссылке
            </button>
          </details>
          {list.jobs.length > 0 && <h4>Задачи и результаты</h4>}
          {list.jobs.map((j) => (
            <article className="cr-job" key={j.id}>
              <div>
                <strong>{j.spec.prompt}</strong>
                <small>
                  {j.spec.model} · {statusName[j.state] ?? j.state}
                </small>
              </div>
              {j.error && <p className="cr-error">{j.error}</p>}
              {j.state === "done" && (
                <>
                  {j.spec.kind === "image" ? (
                    <img
                      src={url(project.id, j.id, "result")}
                      alt={j.spec.prompt}
                    />
                  ) : j.spec.kind === "video" ? (
                    <video controls src={url(project.id, j.id, "result")} />
                  ) : (
                    <audio controls src={url(project.id, j.id, "result")} />
                  )}
                  <button
                    disabled={busy}
                    onClick={() =>
                      void perform(
                        { action: "save", id: j.id },
                        "Результат в медиатеке",
                      )
                    }
                  >
                    Сохранить результат
                  </button>
                </>
              )}
              {["queued", "running"].includes(j.state) && (
                <button
                  onClick={() =>
                    void perform(
                      { action: "cancel", id: j.id },
                      "Задача отменена",
                      undefined,
                      false,
                    )
                  }
                >
                  Отменить
                </button>
              )}
            </article>
          ))}
          <details>
            <summary>Версии и фрагменты исходников</summary>
            <label>
              Материал
              <select
                value={sourceId}
                onChange={(e) => {
                  setSourceId(e.target.value);
                  setSample(null);
                }}
              >
                <option value="">Выберите исходник</option>
                {project.media.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {list.versions.find((v) => v.media === m.id)
                      ? " · v" +
                        list.versions.find((v) => v.media === m.id)!.version
                      : ""}
                  </option>
                ))}
              </select>
            </label>
            <div className="cr-row">
              {frameInput}
              {trackSelect}
              <button
                disabled={!sourceId || busy}
                onClick={() =>
                  void perform(
                    {
                      action: "place",
                      media: sourceId,
                      track,
                      start: entryFrame,
                    },
                    "Материал помещён в секвенцию",
                  )
                }
              >
                Поместить
              </button>
            </div>
            <div className="cr-row">
              <label>
                Клип
                <select value={clip} onChange={(e) => setClip(e.target.value)}>
                  <option value="">Выберите клип</option>
                  {clipOptions}
                </select>
              </label>
              <button
                disabled={!sourceId || !clip || busy}
                onClick={() =>
                  void perform(
                    { action: "assign", clip, media: sourceId },
                    "Материал заменён",
                  )
                }
              >
                Заменить в клипе
              </button>
              <button
                disabled={!sourceId}
                onClick={() =>
                  void perform(
                    { action: "uses", media: sourceId },
                    "Использование найдено",
                    (r) => showInfo(JSON.stringify(r, null, 2)),
                    false,
                  )
                }
              >
                Где используется
              </button>
            </div>
            <div className="cr-row">
              {(["frame", "audio"] as const).map((type) => (
                <button
                  key={type}
                  disabled={!sourceId || busy}
                  onClick={() =>
                    void perform<{
                      revision?: number;
                      id: string;
                      slot: string;
                    }>(
                      {
                        action: "content",
                        media: sourceId,
                        type,
                        frame: entryFrame,
                        seconds,
                      },
                      "Фрагмент прочитан",
                      (r) => setSample(r),
                      false,
                    )
                  }
                >
                  {type === "frame" ? "Прочитать кадр" : "Прочитать звук"}
                </button>
              ))}
            </div>
            {sample &&
              (sample.slot === "frame" ? (
                <img
                  src={url(project.id, sample.id, sample.slot)}
                  alt="Кадр исходника"
                />
              ) : (
                <audio controls src={url(project.id, sample.id, sample.slot)} />
              ))}
            {fileInfo && <pre>{fileInfo}</pre>}
          </details>
        </div>
      )}
    </section>
  );
}
export default CreativeLibrary;
