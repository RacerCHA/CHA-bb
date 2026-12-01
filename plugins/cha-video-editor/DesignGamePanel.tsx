import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  StudioCatalog,
  GameMetadata,
  ExternalEditor,
  CommunityCatalog,
} from "./DesignGameCatalog";
import { post, uploadFile } from "./client";
import { api } from "./urls";
import { sequenceId } from "./sequences";
import {
  emptyInteractive,
  studioEditorPath,
  isStudioText,
  studioModes,
  type StudioComment,
  type StudioObject,
  type InteractiveWorkspace,
  type StudioScenario,
} from "./design-game";
import {
  buildBridgeSrcDoc,
  parseSpeakerNotes,
  parseDeckSlides,
} from "./design-game-bridge";
import type { Project } from "./model";
import "./design-game.css";

type Mode = "design" | "game" | "review";
type Props = {
  project: Project;
  frame: number;
  seek: (n: number) => void;
  refresh: () => void;
  initialMode?: Mode;
};
type Request = (
  cmd: Record<string, unknown>,
  mutation?: boolean,
) => Promise<any>;
const names: Record<StudioScenario, string> = {
  prototype: "HTML-прототип",
  "mobile-app": "Мобильное приложение",
  deck: "Презентация",
  document: "Печатный документ",
  "web-clone": "Реконструкция страницы",
  "live-artifact": "Документ на данных",
  webgl: "WebGL-сцена",
  "arcade-2d": "2D · Аркада",
  "coop-3d": "3D · Арена",
  "castle-crush": "Castle Crush",
  "comet-guard": "Comet Guard",
  "drift-dash": "Drift Dash",
  "gate-legion": "Gate Legion",
  "glyph-garden": "Glyph Garden",
  "harbor-skirmish": "Harbor Skirmish",
  "hollow-signal": "Hollow Signal",
  "jingyang-ridge": "Jingyang Ridge",
  "lane-turret": "Lane Turret",
  "lantern-hop": "Lantern Hop",
  "last-light": "Last Light",
  "lighthouse-log": "Lighthouse Log",
  "merge-bakery": "Merge Bakery",
  "neon-drift": "Neon Drift",
  "night-train": "Night Train Letters",
  "periscope-depth": "Periscope Depth",
  "pin-rescue": "Pin Rescue",
  "rooftop-roast": "Rooftop Roast",
  "sky-runner": "Sky Runner",
  "skyline-courier": "Skyline Courier",
  "slime-swell": "Slime Swell",
  "sort-stack": "Sort Stack",
  "stack-the-moon": "Stack the Moon",
  "starlight-bastion": "Starlight Bastion",
  tidebreaker: "Tidebreaker",
  "tilt-temple": "Tilt Temple",
};
const modes: Record<Mode, string> = {
  design: "Дизайн",
  game: "Игры",
  review: "Замечания",
};
const devices = {
  desktop: [1280, 720],
  tablet: [820, 1180],
  mobile: [390, 844],
} as const;
type Device = keyof typeof devices;
const uid = () => crypto.randomUUID();
const url = (pid: string, id: string) =>
  api + "/studio-output?" + new URLSearchParams({ project: pid, id });
const gameUrl = (pid: string, id: string) =>
  api + "/studio-play?" + new URLSearchParams({ project: pid, object: id });
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
function useScale(width: number, height: number, view: string) {
  const ref = useRef<HTMLDivElement>(null),
    [scale, setScale] = useState(0.5);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const measure = () => {
      const b = ref.current!.getBoundingClientRect();
      setScale(Math.min(b.width / width, b.height / height, 1));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [width, height, view]);
  return { ref, scale };
}
function Documents({
  items,
  choose,
  workspace,
}: {
  workspace: InteractiveWorkspace;
  items: StudioObject[];
  choose: (o: StudioObject) => void;
}) {
  return (
    <div className="cha-dg-library">
      {items.map((o) => (
        <button className="cha-dg-doc" key={o.id} onClick={() => choose(o)}>
          {o.cover &&
            (() => {
              const b =
                workspace.blobs[
                  o.versions.find((v) => v.id === o.head)?.files[o.cover] ?? ""
                ];
              return b?.encoding === "base64" ? (
                <img
                  className="cha-dg-thumb"
                  alt=""
                  src={"data:image/png;base64," + b.content}
                />
              ) : null;
            })()}
          <strong>{o.title}</strong>
          <small>
            {names[o.scenario]} · v{o.versions.length}
            {o.trash ? " · корзина" : o.publishVersion ? " · опубликовано" : ""}
          </small>
        </button>
      ))}
    </div>
  );
}
function SourceEditor({
  o,
  version,
  files,
  run,
}: {
  o: StudioObject;
  version: string;
  files: Record<string, string>;
  run: Request;
}) {
  const [chosen, setChosen] = useState(""),
    paths = Object.keys(files).filter(isStudioText),
    file = paths.includes(chosen) ? chosen : (paths[0] ?? ""),
    [text, setText] = useState(""),
    [base, setBase] = useState(version),
    [dirty, setDirty] = useState(false),
    [path, setPath] = useState(""),
    [state, setState] = useState("");
  useEffect(() => {
    let live = true;
    if (!file) {
      setText("");
      return;
    }
    if (dirty) return;
    void run({
      action: "read_file",
      object: o.id,
      version,
      path: file,
      limit: 150000,
    })
      .then(async (r) => {
        let s = r.content ?? "",
          next = r.nextOffset;
        while (next != null) {
          const q = await run({
            action: "read_file",
            object: o.id,
            version,
            path: file,
            offset: next,
            limit: 150000,
          });
          s += q.content;
          next = q.nextOffset;
        }
        if (live) {
          setText(s);
          setBase(version);
        }
      })
      .catch((e) => setState(msg(e)));
    return () => {
      live = false;
    };
  }, [o.id, version, file, dirty]);
  async function save() {
    try {
      const r = await run(
        {
          action: "write_files",
          object: o.id,
          version: base,
          files: [{ path: file, content: text, encoding: "text" }],
          summary: "Изменить " + file,
        },
        true,
      );
      setDirty(false);
      setState(
        r.conflict
          ? "Сохранена отдельная конфликтующая версия " + r.savedVersion
          : "Сохранено",
      );
    } catch (e) {
      setState(msg(e));
    }
  }
  return (
    <div className="cha-dg-source">
      <label>
        Открытый файл
        <select
          aria-label="Исходный файл"
          value={file}
          disabled={dirty}
          onChange={(e) => {
            setChosen(e.target.value);
            setState("");
          }}
        >
          {paths.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      <textarea
        spellCheck={false}
        aria-label="Редактор исходника"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setDirty(true);
        }}
      />
      <div className="cha-dg-actions">
        <button disabled={!dirty} onClick={save}>
          Сохранить файл
        </button>
        <button disabled={!dirty} onClick={() => setDirty(false)}>
          Вернуть сохранённый
        </button>
        <button onClick={() => void navigator.clipboard.writeText(text)}>
          Копировать
        </button>
      </div>
      <label>
        Новый файл
        <input
          value={path}
          placeholder="styles/brand.css"
          onChange={(e) => setPath(e.target.value)}
        />
      </label>
      <button
        disabled={!path.trim() || !!files[path]}
        onClick={() =>
          void run(
            {
              action: "write_files",
              object: o.id,
              version,
              files: [{ path, encoding: "text", content: "" }],
            },
            true,
          )
            .then(() => {
              setDirty(false);
              setChosen(path);
              setPath("");
            })
            .catch((e) => setState(msg(e)))
        }
      >
        Добавить файл
      </button>
      <ExternalEditor run={run} object={o.id} version={version} />
      {state && <small role="status">{state}</small>}
    </div>
  );
}
function Reviews({
  list,
  run,
  locate,
}: {
  list: StudioComment[];
  run: Request;
  locate: (c: StudioComment) => void;
}) {
  const [filter, setFilter] = useState("open"),
    [edit, setEdit] = useState(""),
    [text, setText] = useState("");
  return (
    <div className="cha-dg-reviews">
      <select
        aria-label="Фильтр замечаний"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      >
        <option value="open">Открытые</option>
        <option value="resolved">Закрытые</option>
        <option value="">Все</option>
      </select>
      {list
        .filter((x) => !filter || x.status === filter)
        .map((c) => (
          <article key={c.id}>
            <button className="cha-dg-jump" onClick={() => locate(c)}>
              {c.anchor.kind === "frame"
                ? "Кадр " + c.anchor.frame
                : c.anchor.label ||
                  (
                    {
                      element: "Элемент",
                      pen: "Штрих",
                      region: "Область",
                    } as const
                  )[c.anchor.kind]}{" "}
              · r{c.sourceRevision}
            </button>
            {edit === c.id ? (
              <>
                <textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <button
                  onClick={() =>
                    void run(
                      {
                        action: "review",
                        command: "text",
                        id: c.id,
                        commentRevision: c.revision,
                        text,
                      },
                      true,
                    ).then(() => setEdit(""))
                  }
                >
                  Сохранить
                </button>
              </>
            ) : (
              <p>{c.text}</p>
            )}
            <small>
              {c.author} · {c.status === "open" ? "открыто" : "закрыто"}
            </small>
            <div className="cha-dg-actions">
              <button
                onClick={() =>
                  void run(
                    {
                      action: "review",
                      id: c.id,
                      command: c.status === "open" ? "resolve" : "reopen",
                      commentRevision: c.revision,
                    },
                    true,
                  )
                }
              >
                {c.status === "open" ? "Закрыть" : "Открыть"}
              </button>
              <button
                onClick={() => {
                  setEdit(c.id);
                  setText(c.text);
                }}
              >
                Исправить
              </button>
              <button
                onClick={() =>
                  void run(
                    {
                      action: "review",
                      id: c.id,
                      command: "delete",
                      commentRevision: c.revision,
                    },
                    true,
                  )
                }
              >
                Удалить
              </button>
            </div>
          </article>
        ))}
    </div>
  );
}
export function DesignGamePanel({
  project: p,
  frame,
  seek,
  refresh,
  initialMode = "design",
}: Props) {
  const panelRef = useRef<HTMLElement>(null),
    [bounds, setBounds] = useState<React.CSSProperties>({});
  const [expanded, setExpanded] = useState(false),
    [mode, setMode] = useState<Mode>(initialMode),
    [current, setCurrent] = useState(""),
    [ver, setVer] = useState(""),
    [tab, setTab] = useState("preview"),
    [trash, setTrash] = useState(false),
    [market, setMarket] = useState(false),
    [q, setQ] = useState(""),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [title, setTitle] = useState(""),
    [scenario, setScenario] = useState<StudioScenario>(
      initialMode === "game" ? "arcade-2d" : "prototype",
    ),
    [template, setTemplate] = useState(""),
    [system, setSystem] = useState(""),
    [allTemplates, setAllTemplates] = useState<any[]>([]),
    [systems, setSystems] = useState<any[]>([]),
    [brief, setBrief] = useState(""),
    [genre, setGenre] = useState("racing"),
    [style, setStyle] = useState("pixel"),
    [setting, setSetting] = useState("modern"),
    [portrait, setPortrait] = useState(true),
    [ad, setAd] = useState(true);
  const [device, setDevice] = useState<Device>("desktop"),
    [rotate, setRotate] = useState(false),
    [zoom, setZoom] = useState(1),
    [html, setHtml] = useState(""),
    [slide, setSlide] = useState(0),
    [notes, setNotes] = useState(false),
    [reload, setReload] = useState(0),
    [seats, setSeats] = useState(1),
    [tool, setTool] = useState<"none" | "element" | "region" | "pen">("none"),
    [draft, setDraft] = useState<StudioComment["anchor"] | null>(null),
    [focusAnchor, setFocusAnchor] = useState<StudioComment["anchor"] | null>(
      null,
    ),
    [comment, setComment] = useState(""),
    [draw, setDraw] = useState<[number, number][]>([]),
    [result, setResult] = useState<any>(null),
    [job, setJob] = useState(""),
    [format, setFormat] = useState("zip");
  const iframe = useRef<HTMLIFrameElement>(null),
    folder = useRef<HTMLInputElement>(null),
    zip = useRef<HTMLInputElement>(null),
    layer = useRef<HTMLDivElement>(null),
    pRef = useRef(p),
    token = useMemo(uid, [current, ver, reload]),
    words = useRef(comment);
  pRef.current = p;
  words.current = comment;
  const w = p.timeline.interactive ?? emptyInteractive(),
    o = w.objects.find((v) => v.id === current),
    v = o?.versions.find((v) => v.id === (ver || o.head)),
    media = p.media;
  const items = w.objects.filter(
      (v) =>
        v.kind === mode &&
        v.trash === trash &&
        (!market || !!v.publishVersion) &&
        (!q || v.title.toLowerCase().includes(q.toLowerCase())),
    ),
    [W, H] = devices[device],
    width = rotate ? H : W,
    height = rotate ? W : H,
    { ref: bay, scale } = useScale(
      width,
      height,
      (o?.id ?? "") + tab + expanded,
    );
  const [genreFilter, setGenreFilter] = useState(""),
    [formatFilter, setFormatFilter] = useState("");
  useLayoutEffect(() => {
    if (!expanded) {
      setBounds({});
      return;
    }
    const host = panelRef.current?.closest(".ve-shell");
    if (!host) return;
    const measure = () => {
      const r = host.getBoundingClientRect();
      setBounds({
        left: Math.max(0, r.left) + 8,
        top: Math.max(0, r.top) + 6,
        right: Math.max(0, innerWidth - r.right) + 8,
        bottom: Math.max(0, innerHeight - r.bottom) + 6,
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      removeEventListener("resize", measure);
    };
  }, [expanded]);
  const [trailerJobs, setTrailerJobs] = useState<
    { id: string; status: string }[]
  >([]);
  const [waitCount, setWait] = useState(0);
  const run: Request = async (cmd, mutation = false) => {
    if (mutation) {
      setWait((n) => n + 1);
      setNotice("");
    }
    try {
      const data = await post<any>("/studio-interactive", {
        id: p.id,
        request: {
          ...(mutation
            ? { revision: pRef.current.revision, requestId: uid() }
            : {}),
          ...cmd,
        },
      });
      if (mutation) refresh();
      return data;
    } catch (e) {
      setNotice(msg(e));
      throw e;
    } finally {
      if (mutation) setWait((n) => Math.max(0, n - 1));
    }
  };
  const safe = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setNotice(msg(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    setMode(initialMode);
    setScenario(initialMode === "game" ? "arcade-2d" : "prototype");
    const id = new URLSearchParams(location.search).get("interactive"),
      target = w.objects.find((v) => v.id === id && v.kind === initialMode);
    if (target) {
      open(target);
      setExpanded(true);
    } else setCurrent("");
  }, [initialMode]);
  useEffect(() => {
    if (mode !== "design" || o) return;
    let live = true;
    void Promise.all(
      ["templates", "systems"].map(async (group) => {
        let all: any[] = [],
          offset = 0;
        while (true) {
          const r = await run({ action: "catalog", group, offset, limit: 100 });
          all.push(...r.items);
          offset += r.items.length;
          if (offset >= r.total || !r.items.length) break;
        }
        if (live) (group === "templates" ? setAllTemplates : setSystems)(all);
      }),
    ).catch((e) => setNotice(msg(e)));
    return () => {
      live = false;
    };
  }, [mode, o?.id, p.id]);
  useEffect(() => {
    if (!job) return;
    let live = true;
    const poll = async () => {
      try {
        const j = await run({ action: "job", job });
        if (!live) return;
        setResult(j);
        if (j.status === "running") timer = setTimeout(poll, 800);
        else {
          setJob("");
          refresh();
        }
      } catch (e) {
        if (live) setNotice(msg(e));
      }
    };
    let timer = setTimeout(poll, 160);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [job, p.id]);
  useEffect(() => {
    if (!o || !v) {
      setHtml("");
      return;
    }
    let live = true;
    setHtml("");
    void run({
      action: "preview",
      object: o.id,
      version: v.id,
      seats: o.scenario === "coop-3d" ? seats : 1,
    })
      .then((r) => {
        if (live) setHtml(r.html);
      })
      .catch((e) => setNotice(msg(e)));
    return () => {
      live = false;
    };
  }, [o?.id, v?.id, reload, seats]);
  useEffect(() => {
    if (!o || o.kind !== "game" || tab !== "deliver") return;
    let live = true;
    void run({ action: "jobs", object: o.id })
      .then((r) => {
        if (live) setTrailerJobs(r.jobs);
      })
      .catch((e) => setNotice(msg(e)));
    return () => {
      live = false;
    };
  }, [o?.id, tab, job]);
  const open = (item: StudioObject) => {
    setMode(item.kind);
    setCurrent(item.id);
    setTitle(item.title);
    setVer("");
    setTab("preview");
    setResult(null);
    setJob("");
    setSlide(0);
    setDraft(null);
    setFocusAnchor(null);
    setTool("none");
    setSeats(1);
    setDevice(
      item.scenario === "mobile-app" || item.metadata.orientation === "portrait"
        ? "mobile"
        : "desktop",
    );
  };
  const anchorBase = (): Partial<StudioComment["anchor"]> => ({
    object: o!.id,
    version: v!.id,
    path: v!.entry,
    viewport: device,
    width,
    height,
    slide,
  });
  const pendingFrame = useRef<{ sequence: string; frame: number } | null>(null);
  useEffect(() => {
    const pending = pendingFrame.current;
    if (pending && sequenceId(p.timeline) === pending.sequence) {
      pendingFrame.current = null;
      requestAnimationFrame(() => seek(pending.frame));
    }
  }, [p.timeline]);
  const showComment = (c: StudioComment) => {
    const a = c.anchor;
    if (a.kind === "frame") {
      if (a.sequence && a.sequence !== sequenceId(p.timeline)) {
        pendingFrame.current = { sequence: a.sequence, frame: a.frame! };
        void safe(async () => {
          await post("/edit", {
            id: p.id,
            revision: p.revision,
            operations: [
              { op: "sequence", edit: { action: "open", id: a.sequence } },
            ],
          });
          refresh();
        });
      } else seek(a.frame!);
      setExpanded(false);
      return;
    }
    const target = w.objects.find((v) => v.id === a.object);
    if (!target) return;
    open(target);
    setVer(a.version ?? "");
    setSlide(a.slide ?? 0);
    setDevice(a.viewport ?? "desktop");
    setFocusAnchor(a);
  };
  useEffect(() => {
    const listener = (ev: MessageEvent) => {
      if (ev.source !== iframe.current?.contentWindow) return;
      const d = ev.data;
      if (d?.type === "od:slide-state") {
        setSlide(Math.max(0, Math.min(999, Number(d.active) || 0)));
      }
      if (
        d?.type === "om:design-pick" &&
        d.token === token &&
        tool === "element" &&
        o &&
        v &&
        typeof d.element?.selector === "string"
      ) {
        const r = d.rect,
          x = d.viewport?.width || width,
          y = d.viewport?.height || height;
        const clamp = (n: number) => Math.max(0, Math.min(1, n));
        setDraft({
          ...anchorBase(),
          kind: "element",
          selector: d.element.selector.slice(0, 640),
          label: String(d.element.label ?? "").slice(0, 500),
          region: [
            clamp(r.x / x),
            clamp(r.y / y),
            clamp(r.width / x),
            clamp(r.height / y),
          ],
        });
        setTool("none");
      }
    };
    window.addEventListener("message", listener);
    return () => removeEventListener("message", listener);
  }, [o?.id, v?.id, tool, device, slide, token, width, height]);
  const doc = useMemo(
    () => (html ? buildBridgeSrcDoc(html, "data:,", token, false) : ""),
    [html, token],
  );
  useEffect(() => {
    iframe.current?.contentWindow?.postMessage(
      { type: "om:design-mode", token, pick: tool === "element" },
      "*",
    );
  }, [tool, token, html]);
  const notesList = useMemo(() => parseSpeakerNotes(html), [html]),
    slides = useMemo(() => parseDeckSlides(html), [html]),
    go = (i: number) => {
      const index = Math.max(0, Math.min(slides.length - 1, i));
      setSlide(index);
      iframe.current?.contentWindow?.postMessage(
        { type: "od:slide", action: "go", index },
        "*",
      );
    };
  const popup = () => {
    const win = window.open("", "_blank", "width=1100,height=760");
    if (!win) return;
    win.opener = null;
    win.document.title = o?.title ?? "Просмотр";
    const f = win.document.createElement("iframe");
    f.sandbox.add("allow-scripts");
    f.title = "Изолированный просмотр";
    f.style.cssText = "width:100%;height:76vh;border:0";
    f.srcdoc = doc;
    win.document.body.append(f);
    let n = slide;
    const info = win.document.createElement("p"),
      update = () => {
        f.contentWindow?.postMessage(
          { type: "od:slide", action: "go", index: n },
          "*",
        );
        info.textContent =
          n + 1 + " / " + slides.length + " · " + (notesList[n] ?? "");
        go(n);
      };
    f.onload = update;
    if (slides.length) {
      for (const [name, d] of [
        ["←", -1],
        ["→", 1],
      ] as const) {
        const b = win.document.createElement("button");
        b.textContent = name;
        b.onclick = () => {
          n = Math.max(0, Math.min(slides.length - 1, n + d));
          update();
        };
        win.document.body.append(b);
      }
      win.document.body.append(info);
    }
  };
  const action = (cmd: Record<string, unknown>, mutation = false) =>
    void safe(async () => {
      const r = await run(
        {
          ...(["job", "import_result"].includes(String(cmd.action))
            ? {}
            : { object: o?.id }),
          ...cmd,
        },
        mutation,
      );
      setResult(r);
      if (r.job) setJob(r.job);
      if (r.object && r.object !== o?.id && typeof r.object === "string") {
        setCurrent(r.object);
        setVer("");
      }
      return r;
    });
  const pending = busy || waitCount > 0,
    formStyle = { width, height, transform: "scale(" + scale * zoom + ")" };
  const point = (e: React.PointerEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (e.clientX - r.x) / r.width)),
      Math.max(0, Math.min(1, (e.clientY - r.y) / r.height)),
    ] as [number, number];
  };
  const addComment = () =>
    void safe(async () => {
      const a = draft ?? {
        kind: "frame",
        frame,
        sequence: sequenceId(p.timeline),
      };
      await run({ action: "comment", anchor: a, text: comment }, true);
      setDraft(null);
      setComment("");
      setFocusAnchor(a);
    });
  const outputId =
    typeof result?.artifact === "string"
      ? result.artifact
      : result?.artifact?.id;
  const selectMode = (m: Mode) => {
    setMode(m);
    setCurrent("");
    setTitle("");
    setMarket(false);
    setTrash(false);
    setResult(null);
    setScenario(m === "game" ? "arcade-2d" : "prototype");
  };
  return (
    <section
      ref={panelRef}
      style={expanded ? bounds : undefined}
      className={"cha-dg" + (expanded ? " cha-dg-expanded" : "")}
      aria-label="Интерактивная студия"
    >
      <header className="cha-dg-bar">
        <nav>
          {Object.entries(modes).map(([id, name]) => (
            <button
              key={id}
              aria-pressed={mode === id}
              onClick={() => selectMode(id as Mode)}
            >
              {name}
            </button>
          ))}
        </nav>
        <button onClick={() => setExpanded((x) => !x)}>
          {expanded ? "Свернуть" : "Развернуть студию"}
        </button>
      </header>
      {notice && (
        <p role="alert" className="cha-dg-error">
          {notice}
        </p>
      )}
      {mode === "review" ? (
        <>
          <h3>Замечания к выпуску</h3>
          <label>
            Замечание к кадру {frame}
            <textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
          <button disabled={pending || !comment.trim()} onClick={addComment}>
            Закрепить на кадре
          </button>
          <Reviews list={w.comments} run={run} locate={showComment} />
        </>
      ) : !o ? (
        <div className="cha-dg-home">
          <div>
            <div className="cha-dg-actions">
              <input
                type="search"
                aria-label="Найти объект"
                placeholder="Поиск по названию"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <button
                aria-pressed={trash}
                onClick={() => {
                  setTrash((x) => !x);
                  setMarket(false);
                }}
              >
                Корзина
              </button>
              {mode === "game" && (
                <button
                  aria-pressed={market}
                  onClick={() => {
                    setMarket((x) => !x);
                    setTrash(false);
                  }}
                >
                  Локальная витрина
                </button>
              )}
            </div>
            {mode === "game" && (
              <div className="cha-dg-actions">
                <select
                  aria-label="Фильтр по жанру"
                  value={genreFilter}
                  onChange={(e) => setGenreFilter(e.target.value)}
                >
                  <option value="">Все жанры</option>
                  {[
                    ...new Set(
                      items.map((v) => v.metadata.genre).filter(Boolean),
                    ),
                  ].map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
                <select
                  aria-label="Фильтр по ориентации"
                  value={formatFilter}
                  onChange={(e) => setFormatFilter(e.target.value)}
                >
                  <option value="">Любой формат</option>
                  <option value="portrait">Вертикальный</option>
                  <option value="landscape">Горизонтальный</option>
                </select>
              </div>
            )}
            <Documents
              workspace={w}
              items={items.filter(
                (v) =>
                  mode !== "game" ||
                  ((!genreFilter || genreFilter === v.metadata.genre) &&
                    (!formatFilter || formatFilter === v.metadata.orientation)),
              )}
              choose={open}
            />
            {mode === "game" && (
              <CommunityCatalog
                run={run}
                onRemix={(item) => {
                  setTitle(item.title + " · Вариация");
                  setGenre(item.genre);
                  setStyle(item.style || "3d");
                  setBrief(
                    "Оригинальная игра по референсу " +
                      item.title +
                      " (" +
                      item.url +
                      "). " +
                      item.description,
                  );
                }}
              />
            )}
            {mode === "design" && <StudioCatalog run={run} />}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void safe(async () => {
                const chosen =
                  (mode === "game" && !names[scenario]) ||
                  (mode === "game" && studioModes.indexOf(scenario) < 7)
                    ? "arcade-2d"
                    : scenario;
                const r = await run(
                  {
                    action: "create",
                    scenario: chosen,
                    title: title.trim(),
                    brief,
                    template: (mode === "design" && template) || undefined,
                    system: (mode === "design" && system) || undefined,
                    metadata:
                      mode === "game"
                        ? {
                            genre,
                            style,
                            setting,
                            orientation: portrait ? "portrait" : "landscape",
                            playableAd: ad,
                          }
                        : undefined,
                  },
                  true,
                );
                setCurrent(r.object);
                setVer("");
                setDevice(
                  (portrait && mode === "game") || chosen === "mobile-app"
                    ? "mobile"
                    : "desktop",
                );
                setExpanded(true);
                setResult(null);
              });
            }}
          >
            <h3>{mode === "game" ? "Новая игра" : "Новый дизайн"}</h3>
            <label>
              Название
              <input
                required
                maxLength={160}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label>
              Тип проекта
              <select
                value={scenario}
                onChange={(e) => {
                  setScenario(e.target.value as StudioScenario);
                  setTemplate("");
                }}
              >
                {studioModes
                  .filter((_, i) => (mode === "game" ? i >= 7 : i < 7))
                  .map((v) => (
                    <option key={v} value={v}>
                      {names[v]}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Бриф
              <textarea
                value={brief}
                onChange={(e) => setBrief(e.target.value)}
                maxLength={8000}
              />
            </label>
            {mode === "design" ? (
              <>
                <label>
                  Исходный шаблон
                  <select
                    value={template}
                    onChange={(e) => setTemplate(e.target.value)}
                  >
                    <option value="">Базовый</option>
                    {allTemplates
                      .filter((v) => v.scenario === scenario)
                      .map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.title}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Дизайн-система
                  <select
                    value={system}
                    onChange={(e) => setSystem(e.target.value)}
                  >
                    <option value="">Авторское оформление</option>
                    {systems.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <>
                <div className="cha-dg-actions">
                  {[
                    [
                      genre,
                      setGenre,
                      [
                        "shooter",
                        "platformer",
                        "story",
                        "casual",
                        "racing",
                        "horror",
                      ],
                    ],
                    [
                      style,
                      setStyle,
                      ["pixel", "minimal", "ascii", "voxel", "anime", "3d"],
                    ],
                    [
                      setting,
                      setSetting,
                      [
                        "medieval",
                        "cyberpunk",
                        "retro",
                        "modern",
                        "space",
                        "fantasy",
                      ],
                    ],
                  ].map(([v, set, options], i) => (
                    <label key={i}>
                      {["Жанр", "Стиль", "Мир"][i]}
                      <select
                        value={v as string}
                        onChange={(e) =>
                          (set as (v: string) => void)(e.target.value)
                        }
                      >
                        {(options as string[]).map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={portrait}
                    onChange={(e) => setPortrait(e.target.checked)}
                  />{" "}
                  Портретный формат
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={ad}
                    onChange={(e) => setAd(e.target.checked)}
                  />{" "}
                  Playable ad · одно касание
                </label>
              </>
            )}
            <div className="cha-dg-actions">
              <button disabled={pending || !title.trim()}>Создать</button>
              <button type="button" onClick={() => zip.current?.click()}>
                Импорт ZIP
              </button>
              <button type="button" onClick={() => folder.current?.click()}>
                Импорт папки
              </button>
            </div>
          </form>
        </div>
      ) : (
        <>
          <div className="cha-dg-heading">
            <button
              aria-label="К библиотеке студии"
              onClick={() => {
                setCurrent("");
                setTitle("");
                setResult(null);
              }}
            >
              ←
            </button>
            <div>
              <strong>{o.title}</strong>
              <small>
                {names[o.scenario]} · v
                {o.versions.findIndex((x) => x.id === v?.id) + 1}
                {v?.conflict ? " · конфликтующая версия" : ""}
              </small>
            </div>
          </div>
          {o.trash ? (
            <div className="cha-dg-actions">
              <button
                onClick={() =>
                  action({ action: "organize", command: "restore" }, true)
                }
              >
                Восстановить из корзины
              </button>
              <button
                onClick={() => {
                  if (window.confirm("Удалить объект и его версии из корзины?"))
                    action({ action: "organize", command: "delete" }, true);
                }}
              >
                Удалить окончательно
              </button>
            </div>
          ) : (
            v && (
              <>
                <div className="cha-dg-tabs">
                  {[
                    ["preview", "Просмотр"],
                    ["source", "Исходники"],
                    ["reviews", "Замечания"],
                    ["versions", "Версии"],
                    ["deliver", "Выпуск"],
                  ].map(([id, n]) => (
                    <button
                      key={id}
                      aria-pressed={tab === id}
                      onClick={() => setTab(id)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                {tab === "source" ? (
                  <SourceEditor
                    key={o.id}
                    o={o}
                    version={v.id}
                    files={v.files}
                    run={run}
                  />
                ) : tab === "reviews" ? (
                  <Reviews
                    list={w.comments.filter((c) => c.anchor.object === o.id)}
                    run={run}
                    locate={showComment}
                  />
                ) : tab === "versions" ? (
                  <div className="cha-dg-versions">
                    {[...o.versions].reverse().map((x, i) => (
                      <article key={x.id}>
                        <b>{x.summary}</b>
                        <small>
                          v{o.versions.length - i} · {x.origin}
                          {x.conflict ? " · конфликт" : ""}
                        </small>
                        <div className="cha-dg-actions">
                          <button
                            onClick={() => {
                              setVer(x.id);
                              setTab("preview");
                            }}
                          >
                            Открыть версию
                          </button>
                          <button
                            disabled={x.id === o.head}
                            onClick={() => {
                              action(
                                { action: "restore_version", version: x.id },
                                true,
                              );
                              setVer("");
                            }}
                          >
                            Восстановить новой
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : tab === "preview" ? (
                  <>
                    <div className="cha-dg-actions">
                      <select
                        aria-label="Устройство просмотра"
                        value={device}
                        onChange={(e) => setDevice(e.target.value as Device)}
                      >
                        {Object.entries({
                          desktop: "Компьютер",
                          tablet: "Планшет",
                          mobile: "Телефон",
                        }).map(([id, n]) => (
                          <option key={id} value={id}>
                            {n}
                          </option>
                        ))}
                      </select>
                      <button onClick={() => setRotate((v) => !v)}>
                        ↻ Экран
                      </button>
                      <select
                        aria-label="Масштаб превью"
                        value={zoom}
                        onChange={(e) => setZoom(+e.target.value)}
                      >
                        {[0.5, 1, 1.5, 2].map((v) => (
                          <option key={v} value={v}>
                            {v === 1 ? "Вписать" : v * 100 + "%"}
                          </option>
                        ))}
                      </select>
                      <button onClick={() => setReload((n) => n + 1)}>
                        Перезапустить
                      </button>
                      <button onClick={popup}>Отдельное окно</button>
                      <button
                        onClick={() => void bay.current?.requestFullscreen()}
                      >
                        Во весь экран
                      </button>
                    </div>
                    {o.scenario === "coop-3d" && (
                      <label>
                        Игроки в одной комнате
                        <select
                          value={seats}
                          onChange={(e) => setSeats(+e.target.value)}
                        >
                          {[1, 2, 3, 4].map((v) => (
                            <option key={v}>{v}</option>
                          ))}
                        </select>
                      </label>
                    )}
                    <div className="cha-dg-bay" ref={bay}>
                      <div
                        style={{
                          width: width * scale * zoom,
                          height: height * scale * zoom,
                          position: "relative",
                          flexShrink: 0,
                        }}
                      >
                        <div
                          className="cha-dg-port"
                          style={formStyle}
                          ref={layer}
                        >
                          {doc && (
                            <iframe
                              title="Изолированный просмотр"
                              key={token}
                              ref={iframe}
                              sandbox="allow-scripts"
                              allow="autoplay"
                              referrerPolicy="no-referrer"
                              srcDoc={doc}
                              onLoad={() => {
                                iframe.current?.contentWindow?.postMessage(
                                  {
                                    type: "om:design-mode",
                                    token,
                                    pick: tool === "element",
                                  },
                                  "*",
                                );
                                if (slide) go(slide);
                              }}
                            />
                          )}
                          {(tool === "region" ||
                            tool === "pen" ||
                            focusAnchor ||
                            draft) && (
                            <svg
                              className={
                                "cha-dg-draw" +
                                (tool === "region" || tool === "pen"
                                  ? " edit"
                                  : "")
                              }
                              viewBox="0 0 1000 1000"
                              preserveAspectRatio="none"
                              aria-label="Область замечания"
                              onPointerDown={(e) => {
                                if (tool !== "region" && tool !== "pen") return;
                                e.currentTarget.setPointerCapture(e.pointerId);
                                setDraw([point(e)]);
                              }}
                              onPointerMove={(e) => {
                                if (e.buttons !== 1 || !draw.length) return;
                                const next = point(e);
                                setDraw((d) => [...d.slice(0, 998), next]);
                              }}
                              onPointerUp={(e) => {
                                if (!draw.length) return;
                                const last = point(e),
                                  start = draw[0],
                                  region = [
                                    Math.min(start[0], last[0]),
                                    Math.min(start[1], last[1]),
                                    Math.abs(last[0] - start[0]),
                                    Math.abs(last[1] - start[1]),
                                  ] as [number, number, number, number];
                                setDraft({
                                  ...anchorBase(),
                                  kind: tool === "pen" ? "pen" : "region",
                                  ...(tool === "pen"
                                    ? { points: [...draw, last] }
                                    : { region }),
                                });
                                setTool("none");
                                setDraw([]);
                              }}
                            >
                              {(draft ?? focusAnchor)?.region &&
                                (() => {
                                  const [x, y, w, h] = (draft ?? focusAnchor)!
                                    .region!;
                                  return (
                                    <rect
                                      x={x * 1000}
                                      y={y * 1000}
                                      width={w * 1000}
                                      height={h * 1000}
                                    />
                                  );
                                })()}
                              <polyline
                                points={(draw.length
                                  ? draw
                                  : ((draft ?? focusAnchor)?.points ?? [])
                                )
                                  .map(([x, y]) => x * 1000 + "," + y * 1000)
                                  .join(" ")}
                              />
                            </svg>
                          )}
                        </div>
                      </div>
                    </div>
                    {slides.length > 0 && (
                      <>
                        <div className="cha-dg-actions">
                          <button onClick={() => go(slide - 1)}>← Слайд</button>
                          <select
                            aria-label="Слайд"
                            value={slide}
                            onChange={(e) => go(+e.target.value)}
                          >
                            {slides.map((s) => (
                              <option key={s.index} value={s.index}>
                                {s.index + 1} · {s.label}
                              </option>
                            ))}
                          </select>
                          <button onClick={() => go(slide + 1)}>Слайд →</button>
                          <button onClick={() => setNotes((v) => !v)}>
                            Заметки
                          </button>
                          <button onClick={popup}>Докладчик</button>
                        </div>
                        {notes && <p>{notesList[slide] || "Заметок нет"}</p>}
                      </>
                    )}
                    <div className="cha-dg-actions">
                      {[
                        ["element", "Элемент"],
                        ["region", "Область"],
                        ["pen", "Перо"],
                      ].map(([id, n]) => (
                        <button
                          key={id}
                          aria-pressed={tool === id}
                          onClick={() => {
                            setTool(tool === id ? "none" : (id as typeof tool));
                            setDraft(null);
                            setFocusAnchor(null);
                          }}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                    {draft && (
                      <label>
                        Замечание
                        <textarea
                          autoFocus
                          value={comment}
                          onChange={(e) => setComment(e.target.value)}
                        />
                        <span className="cha-dg-actions">
                          <button
                            disabled={!comment.trim()}
                            onClick={addComment}
                          >
                            Сохранить замечание
                          </button>
                          <button onClick={() => setDraft(null)}>
                            Отменить
                          </button>
                        </span>
                      </label>
                    )}
                  </>
                ) : (
                  <>
                    <label>
                      Название объекта
                      <input
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                      />
                    </label>
                    <div className="cha-dg-actions">
                      <button
                        disabled={!title.trim() || title === o.title}
                        onClick={() =>
                          action(
                            { action: "organize", command: "rename", title },
                            true,
                          )
                        }
                      >
                        Переименовать
                      </button>
                      <button
                        onClick={() =>
                          action(
                            { action: "organize", command: "duplicate" },
                            true,
                          )
                        }
                      >
                        {o.kind === "game" ? "Ремикс игры" : "Создать копию"}
                      </button>
                      <button
                        onClick={() =>
                          action({ action: "organize", command: "trash" }, true)
                        }
                      >
                        В корзину
                      </button>
                    </div>
                    <div className="cha-dg-actions">
                      <button
                        onClick={() =>
                          void safe(async () => {
                            const r = await run({
                              action: "handoff",
                              object: o.id,
                              comments: true,
                            });
                            await navigator.clipboard.writeText(r.text);
                            setNotice("Бриф и замечания скопированы");
                          })
                        }
                      >
                        Копировать бриф для CHA-ve
                      </button>
                      <button
                        onClick={() =>
                          void navigator.clipboard.writeText(
                            new URL(studioEditorPath(p.id, o), location.origin)
                              .href,
                          )
                        }
                      >
                        Копировать ссылку на исходники
                      </button>
                      {o.publishVersion && (
                        <button
                          onClick={() =>
                            void navigator.clipboard.writeText(
                              new URL(gameUrl(p.id, o.id), location.origin)
                                .href,
                            )
                          }
                        >
                          Копировать ссылку на игру в BB
                        </button>
                      )}
                    </div>
                    <div className="cha-dg-actions">
                      <select
                        aria-label="Формат дизайн-экспорта"
                        value={format}
                        onChange={(e) => setFormat(e.target.value)}
                      >
                        {[
                          "zip",
                          "open-design",
                          "html",
                          "png",
                          "pdf",
                          ...(o.scenario === "deck" ? ["pptx"] : []),
                        ].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                      <button
                        disabled={pending}
                        onClick={() =>
                          action({
                            action: "export",
                            version: v.id,
                            format,
                            width,
                            height,
                          })
                        }
                      >
                        Экспортировать
                      </button>
                    </div>
                    {p.media.length > 0 && (
                      <details>
                        <summary>Добавить из Media Pool в исходники</summary>
                        {p.media.map((m) => (
                          <button
                            key={m.id}
                            onClick={() =>
                              action(
                                {
                                  action: "import_asset",
                                  version: v.id,
                                  media: m.id,
                                  path:
                                    "assets/" + m.name.replace(/[\\/:]/g, "_"),
                                },
                                true,
                              )
                            }
                          >
                            {m.name}
                          </button>
                        ))}
                      </details>
                    )}
                    {o.kind === "game" && (
                      <>
                        {trailerJobs.length > 0 && (
                          <details>
                            <summary>Записи трейлера</summary>
                            {trailerJobs.map((j) => (
                              <button
                                key={j.id}
                                onClick={() =>
                                  void safe(async () => {
                                    const r = await run({
                                      action: "job",
                                      job: j.id,
                                    });
                                    setResult(r);
                                    if (r.status === "running") setJob(j.id);
                                  })
                                }
                              >
                                {j.status} · {j.id.slice(0, 8)}
                              </button>
                            ))}
                          </details>
                        )}
                        <GameMetadata key={o.id} o={o} run={run} />
                        <label>
                          Статус игры
                          <select
                            aria-label="Статус игры"
                            value={o.status}
                            onChange={(e) =>
                              action(
                                { action: "status", status: e.target.value },
                                true,
                              )
                            }
                          >
                            <option value="building">В разработке</option>
                            <option value="ready">Готово</option>
                            {o.status === "published" && (
                              <option value="published">Опубликовано</option>
                            )}
                            <option value="failed">Ошибка</option>
                          </select>
                        </label>
                        <div className="cha-dg-actions">
                          <button
                            onClick={() => action({ action: "validate" })}
                          >
                            Валидация
                          </button>
                          <button
                            onClick={() =>
                              action({ action: "playtest", clients: seats })
                            }
                          >
                            Игровой тест
                          </button>
                          <button
                            onClick={() =>
                              action({
                                action: "simulate",
                                players: seats,
                                scripts: "reference",
                              })
                            }
                          >
                            Симуляция
                          </button>
                          <button
                            onClick={() =>
                              action({ action: "capture_cover" }, true)
                            }
                          >
                            Снять обложку
                          </button>
                          <button
                            disabled={pending || !!job}
                            onClick={() => action({ action: "trailer" }, true)}
                          >
                            Записать трейлер
                          </button>
                          <button
                            onClick={() => action({ action: "publish" }, true)}
                          >
                            Опубликовать в BB
                          </button>
                        </div>
                        {o.publishVersion && (
                          <a
                            target="_blank"
                            rel="noopener noreferrer"
                            href={gameUrl(p.id, o.id)}
                          >
                            Играть · локальная витрина BB
                          </a>
                        )}
                      </>
                    )}
                    {result && (
                      <div className="cha-dg-result">
                        {result.passed !== undefined ? (
                          <strong>
                            {result.passed
                              ? "Тест пройден"
                              : "Тест обнаружил ошибки"}
                          </strong>
                        ) : null}
                        {result.ok !== undefined && (
                          <strong>
                            {result.ok ? "Проверено" : "Обнаружены ошибки"}
                          </strong>
                        )}
                        {result.tick && (
                          <p>
                            Тиков {result.tick} · {result.summary?.phase}
                          </p>
                        )}
                        {result.status && (
                          <p>
                            {result.status} ·{" "}
                            {Math.round((result.progress ?? 0) * 100)}%
                          </p>
                        )}
                        {[
                          ...(result.errors ?? []),
                          ...(result.warnings ?? []),
                        ].map((s, i) => (
                          <small key={i}>{s}</small>
                        ))}
                        {result.sequence && (
                          <button
                            onClick={() =>
                              void safe(async () => {
                                await post("/edit", {
                                  id: p.id,
                                  revision: p.revision,
                                  operations: [
                                    {
                                      op: "sequence",
                                      edit: {
                                        action: "open",
                                        id: result.sequence,
                                      },
                                    },
                                  ],
                                });
                                refresh();
                                setExpanded(false);
                                seek(0);
                              })
                            }
                          >
                            Открыть монтаж трейлера
                          </button>
                        )}
                        {result.sequence && result.artifact && (
                          <video
                            controls
                            preload="metadata"
                            style={{ width: "100%", maxHeight: "360px" }}
                            src={url(p.id, result.artifact)}
                          />
                        )}
                        {job && (
                          <button
                            onClick={() =>
                              action({ action: "job", command: "cancel", job })
                            }
                          >
                            Отменить запись
                          </button>
                        )}
                        {outputId && (
                          <>
                            <a href={url(p.id, outputId)} download>
                              Скачать {result.artifact?.filename ?? "результат"}
                            </a>
                            {(result.artifact?.mime?.startsWith("image/") ||
                              result.artifact?.mime?.startsWith("video/") ||
                              typeof result.artifact === "string") && (
                              <button
                                onClick={() =>
                                  action(
                                    {
                                      action: "import_result",
                                      artifact: outputId,
                                    },
                                    true,
                                  )
                                }
                              >
                                Импортировать в Media Pool
                              </button>
                            )}
                          </>
                        )}
                        {result.media && (
                          <small>В медиатеке · {result.media}</small>
                        )}
                      </div>
                    )}
                  </>
                )}
              </>
            )
          )}
        </>
      )}
      <input
        hidden
        type="file"
        accept=".zip"
        ref={zip}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file)
            void safe(async () => {
              await uploadFile(
                p.id,
                file,
                () => {},
                async (uploadId) => {
                  const r = await run({ action: "import", uploadId }, true);
                  setCurrent(r.object);
                  setVer("");
                },
              );
            });
        }}
      />
      <input
        hidden
        type="file"
        multiple
        {...{ webkitdirectory: "" }}
        ref={folder}
        onChange={(e) => {
          const fs = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (fs.length)
            void safe(async () => {
              const files = await Promise.all(
                fs.map(async (f) => {
                  const path =
                    f.webkitRelativePath.split("/").slice(1).join("/") ||
                    f.name;
                  if (isStudioText(path))
                    return { path, encoding: "text", content: await f.text() };
                  const data = await new Promise<string>((res, rej) => {
                    const fr = new FileReader();
                    fr.onload = () => res(String(fr.result).split(",")[1]);
                    fr.onerror = rej;
                    fr.readAsDataURL(f);
                  });
                  return { path, encoding: "base64", content: data };
                }),
              );
              const r = await run({ action: "import", files }, true);
              setCurrent(r.object);
              setVer("");
            });
        }}
      />
    </section>
  );
}
