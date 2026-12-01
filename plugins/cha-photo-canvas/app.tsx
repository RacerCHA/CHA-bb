import React, { useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useBbContext,
  useComposer,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import {
  canvas,
  clamp,
  decode,
  guessedRole,
  imageUrl,
  inkColors,
  exportAreas,
  selectionAreas,
  nextArea,
  selectionColors,
  textHandle,
  transformText,
  uuid,
  nearText,
  newScene,
  paint,
  png,
  request,
  roles,
  upload,
} from "./scene.mjs";
import { applyPosePreset, createPose, dragPose, scalePose } from "./pose.mjs";
import { PosePicker } from "./pose-picker";
import "./style.css";

const OPEN = "cha-photo-canvas:open";

const show = (detail: any) =>
  window.dispatchEvent(new CustomEvent(OPEN, { detail }));
const presets = [
  [1024, 1024],
  [1536, 1024],
  [1920, 1080],
  [1080, 1920],
];
const tools = [
  ["sketch", "Кисть"],
  ["mask", "Выделить"],
  ["eraseMask", "Вычесть"],
  ["text", "Надпись"],
  ["pose", "Поза"],
];
const paths = {
  sketch: "m4 20 4-1 12-12-3-3L5 16z",
  mask: "M7 3H4v4m6-4h4m3 0h3v4m0 3v4m0 3v3h-3m-3 0h-4m-3 0H4v-3m0-3v-4",
  eraseMask: "m3 14 10-10 8 8-8 8H9z M9 20h12",
  text: "M3 5h18M12 5v15m-4 0h8",
  pose: "M9 4a3 3 0 1 0 6 0 3 3 0 1 0-6 0m3 4v6m-8-3 8-2 8 2m-8 3-6 7m6-7 6 7",
  upload: "M12 16V3m-6 6 6-6 6 6M4 16v5h16v-5",
  undo: "m8 5-5 5 5 5m-5-5h11a6 6 0 0 1 0 12",
  redo: "m16 5 5 5-5 5m5-5H10a6 6 0 0 0 0 12",
  close: "m5 5 14 14m0-14L5 19",
  expand: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
  image: "M3 4h18v16H3z M4 17l5-6 4 4 3-3 4 5 M14 8h2",
  play: "m7 3 14 9-14 9z",
  back: "m14 5-7 7 7 7",
  save: "M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4",
};
function Icon({ name }: any) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] || paths.image} />
    </svg>
  );
}
function Btn({ icon, children, ...props }: any) {
  return (
    <button type="button" {...props}>
      {icon && <Icon name={icon} />} {children}
    </button>
  );
}
function readSaved(k: string) {
  try {
    return JSON.parse(localStorage.getItem(k) || "null");
  } catch {
    return null;
  }
}
function Card({ attributes, message }: any) {
  const id = attributes.id,
    [row, set] = useState<any>(null),
    [err, fail] = useState("");
  useEffect(() => {
    if (!/^[a-f0-9-]{36}$/i.test(id || "")) return;
    let live = true,
      t: any;
    async function sync() {
      clearTimeout(t);
      let poll = true;
      try {
        const r = await request(
          "/job?id=" + id + (attributes.exact === "1" ? "" : "&cover=1"),
        );
        if (live) {
          set(r);
          poll = r.state === "running";
          fail("");
        }
      } catch (e) {
        if (live) fail(e.message);
      }
      if (live && poll) t = setTimeout(sync, document.hidden ? 10000 : 4000);
    }
    sync();
    window.addEventListener("cha-photo:version", sync);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener("cha-photo:version", sync);
      window.removeEventListener("focus", sync);
      live = false;
      clearTimeout(t);
    };
  }, [id]);
  if (!id) return null;
  return (
    <div className="ph-card" data-photo-canvas="card">
      {row?.state === "done" ? (
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0 && !(e.target instanceof HTMLImageElement)) return;
            show({
              job: row.id,
              anchor: id,
              threadId: message.threadId,
              projectId: message.projectId,
            });
          }}
          aria-label="Открыть изображение"
        >
          <img
            src={imageUrl(row.result)}
            alt={row.spec.prompt || "Результат генерации"}
            loading="lazy"
          />
        </button>
      ) : row?.state === "error" || err ? (
        <span>
          {err || row.error}{" "}
          <Btn onClick={() => show({ job: id })}>Открыть холст</Btn>
        </span>
      ) : (
        <span className="ph-wait">Генерируется изображение…</span>
      )}
    </div>
  );
}
function Overlay() {
  const [origin, set] = useState<any>(null);
  const ctx = useBbContext();
  useEffect(() => {
    const open = (e: any) => set({ ...e.detail, serial: uuid() });
    window.addEventListener(OPEN, open);
    const photos = (e: MouseEvent) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      )
        return;
      const img = e.target;
      if (
        !(img instanceof HTMLImageElement) ||
        !img.currentSrc ||
        img.closest("[data-photo-canvas]")
      )
        return;
      const hit = img.closest("button,a,[role=button]") || img;
      const label =
        (hit.getAttribute("aria-label") || "") +
        " " +
        (hit.getAttribute("title") || "");
      const attached =
        /open image preview|открыть предпросмотр изображения|просмотр изображения|открыть изображение/i.test(
          label,
        );
      const timeline = img.closest(
        "[data-timeline-items],.prose,[data-timeline-item-id]",
      );
      if (
        !attached &&
        !(timeline && img.naturalWidth >= 120 && img.clientWidth >= 65)
      )
        return;
      const src = img.currentSrc;
      if (!/^(blob:|data:image\/|https?:)/.test(src)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      set({
        src,
        serial: uuid(),
        threadId: ctx.threadId,
        projectId: ctx.projectId,
      });
    };
    document.addEventListener("click", photos, true);
    return () => {
      window.removeEventListener(OPEN, open);
      document.removeEventListener("click", photos, true);
    };
  }, [ctx.threadId]);
  if (!origin) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Просмотр изображения"
      className="ph-overlay"
      data-photo-canvas="overlay"
    >
      <Studio key={origin.serial} origin={origin} close={() => set(null)} />
    </div>
  );
}

function Studio({ origin, close }: any) {
  const composer = useComposer(),
    sdk = useSdk();
  const ctx = useBbContext(),
    scope = ctx.projectId || "personal",
    lastKey = "ph:recent:" + scope;
  const shelfKey = "ph:finished:" + scope;
  const [shelf, setShelf] = useState<any[]>(() => readSaved(shelfKey) || []);
  const [doc, setDoc] = useState(() =>
    origin ? uuid() : localStorage.getItem(lastKey) || uuid(),
  );
  const [scene, setScene] = useState<any>(
    () => (!origin && readSaved("ph:draft:" + doc)) || newScene(),
  );
  const [stage, setStage] = useState(
    origin ? "view" : readSaved("ph:draft:" + doc) ? "edit" : "home",
  );
  const [src, setSrc] = useState<string>(origin?.src || ""),
    [base, setBase] = useState<HTMLImageElement | null>(null);
  const [job, setJob] = useState<any>(null),
    [compare, setCompare] = useState(false),
    [history, setHistory] = useState<any[]>([]);
  const [tool, setTool] = useState("sketch"),
    [color, setColor] = useState("#152235"),
    [brush, setBrush] = useState(1.7),
    [idx, setIdx] = useState(-1);
  const [areaId, setAreaId] = useState("default"),
    [sheet, setSheet] = useState("");
  const areas = selectionAreas(scene),
    area = areas.find((a) => a.id === areaId) || areas[0];
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [feedback, setFeedback] = useState(""),
    [drag, setDrag] = useState(false);
  const [w, setW] = useState(1024),
    [h, setH] = useState(1024),
    [quick, setQuick] = useState("");
  const surface = useRef<HTMLCanvasElement>(null),
    file = useRef<HTMLInputElement>(null),
    refs = useRef<HTMLInputElement>(null),
    hist = useRef<any[]>([]),
    future = useRef<any[]>([]),
    gesture = useRef<any>(null),
    latest = useRef(scene);
  const alive = useRef(true),
    gate = useRef(false),
    pendingReq = useRef<string | null>(null);
  latest.current = scene;
  const docKey = "ph:draft:" + doc;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (stage !== "edit") return;
    let gone = false;
    setBase(null);
    if (scene.base)
      decode(imageUrl(scene.base))
        .then((i) => {
          if (!gone) {
            setBase(i);
          }
        })
        .catch((e) => {
          if (!gone) setError(e.message);
        });
    return () => {
      gone = true;
    };
  }, [scene.base, stage]);
  useEffect(() => {
    if (stage !== "edit") return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(docKey, JSON.stringify(scene));
        localStorage.setItem(lastKey, doc);
      } catch {
        setError("Браузер не смог сохранить черновик.");
      }
    }, 180);
    return () => clearTimeout(t);
  }, [doc, stage, scene]);
  useEffect(() => {
    const c = surface.current;
    if (!c || stage !== "edit") return;
    let frame = 0;
    const render = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        paint(c, scene, base, { tool, active: idx }),
      );
    };
    render();
    const observer = new ResizeObserver(render);
    observer.observe(c.parentElement!);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [scene, stage, base, tool, idx]);
  function mutate(next: any, record = true) {
    if (record) {
      hist.current.push(latest.current);
      if (hist.current.length > 45) hist.current.shift();
      future.current = [];
    }
    latest.current = next;
    setScene(next);
    setFeedback("");
  }
  function patch(v: any) {
    mutate({ ...latest.current, ...v });
  }
  function undo(redo = false) {
    const from = redo ? future.current : hist.current,
      to = redo ? hist.current : future.current;
    if (from.length) {
      to.push(latest.current);
      mutate(from.pop(), false);
      setIdx(-1);
    }
  }
  function ready(d: any) {
    hist.current = [];
    future.current = [];
    setBase(null);
    mutate(d, false);
    setIdx(-1);
    setSheet("");
    setStage("edit");
    setError("");
  }
  function startBlank() {
    if (
      !Number.isInteger(w) ||
      !Number.isInteger(h) ||
      w < 32 ||
      h < 32 ||
      w > 4096 ||
      h > 4096 ||
      w * h > 13000000
    )
      throw Error("Размер каждой стороны — от 32 до 4096 пикселей, до 13 Мп.");
    const s = newScene(w, h);
    s.prompt = quick;
    ready(s);
    return s;
  }
  function newDoc() {
    pendingReq.current = null;
    setDoc(uuid());
    setJob(null);
    setSrc("");
    setHistory([]);
    setStage("home");
    setError("");
    setFeedback("");
    setQuick("");
  }
  async function refresh(d = doc) {
    try {
      const items = await request("/history?doc=" + d);
      if (alive.current) setHistory(items);
    } catch {}
  }
  function adopt(r: any) {
    if (r.state === "done" && r.result) {
      const previous = readSaved(shelfKey) || [];
      const updated = [
        {
          doc: r.doc,
          id: r.id,
          result: r.result,
          title: r.spec.prompt || "Изображение",
        },
        ...previous.filter((v) => v.doc !== r.doc),
      ].slice(0, 36);
      try {
        localStorage.setItem(shelfKey, JSON.stringify(updated));
      } catch {}
      setShelf(updated);
    }
    setJob(r);
    setDoc(r.doc);
    if (r.result) {
      setSrc(imageUrl(r.result));
      setStage("view");
      setCompare(false);
    } else if (r.state === "error") {
      const draft = readSaved("ph:draft:" + r.doc) || {
        ...newScene(r.spec.w, r.spec.h),
        base: r.spec.base,
        prompt: r.spec.prompt,
        refs: r.spec.refs,
      };
      ready(draft);
      setError(r.error);
    } else setStage("running");
    refresh(r.doc);
  }
  useEffect(() => {
    if (!origin?.job) {
      if (!origin) {
        refresh();
        let j = localStorage.getItem("ph:pending:" + doc);
        if (j)
          request("/job?id=" + j)
            .then((r) => {
              if (alive.current) adopt(r);
            })
            .catch(() => {});
      }
      return;
    }
    let live = true;
    request("/job?id=" + origin.job)
      .then((r) => {
        if (live) adopt(r);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (stage !== "running" || !job?.id) return;
    let live = true,
      t: any;
    async function poll() {
      try {
        const r = await request("/job?id=" + job.id);
        if (!live) return;
        if (r.state !== "running") {
          localStorage.removeItem("ph:pending:" + r.doc);
          adopt(r);
          return;
        }
      } catch (e) {
        if (live) setError(e.message);
      }
      if (live) t = setTimeout(poll, 2100);
    }
    poll();
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [stage, job?.id]);
  async function task(fn: any) {
    if (gate.current) return;
    gate.current = true;
    setBusy("Подготовка…");
    setError("");
    try {
      await fn();
    } catch (e) {
      if (alive.current) setError(e.message || String(e));
    } finally {
      gate.current = false;
      if (alive.current) setBusy("");
    }
  }
  async function imageFile(b: Blob) {
    const tmp = URL.createObjectURL(b);
    try {
      const i: any = await decode(tmp);
      if (
        i.naturalWidth * i.naturalHeight > 13000000 ||
        Math.max(i.naturalWidth, i.naturalHeight) > 4096 ||
        Math.min(i.naturalWidth, i.naturalHeight) < 32
      )
        throw Error(
          "Для холста нужен файл до 4096 px по стороне, до 13 Мп и от 32 px по стороне.",
        );
      const c = canvas(i.naturalWidth, i.naturalHeight);
      c.getContext("2d").drawImage(i, 0, 0);
      const id = await upload(await png(c));
      return { id, w: c.width, h: c.height };
    } finally {
      URL.revokeObjectURL(tmp);
    }
  }
  async function openFile(b: File) {
    const a = await imageFile(b);
    const d = newScene(a.w, a.h);
    d.base = a.id;
    setJob(null);
    setSrc("");
    setDoc(uuid());
    setHistory([]);
    ready(d);
  }
  async function putInChat() {
    const projectId =
      origin?.projectId || ctx.projectId || composer.selection?.projectId;
    if (!projectId || !job?.result) throw Error("Открой фото из нужного чата.");
    const res = await fetch(imageUrl(job.result));
    if (!res.ok) throw Error("Не удалось прочитать версию.");
    const file = new File(
      [await res.blob()],
      "Фотохолст-" + job.id.slice(0, 8) + ".png",
      { type: "image/png" },
    );
    const item = await sdk.projects.attachments.upload({
      projectId,
      clientFile: file,
    });
    composer.replace((draft) => ({
      ...draft,
      attachments: [
        ...draft.attachments,
        {
          type: "localImage",
          path: item.path,
          name: file.name,
          sizeBytes: file.size,
          mimeType: file.type,
          sourceProjectId: projectId,
        },
      ],
    }));
    if (close) close();
    else setFeedback("Версия добавлена в поле сообщения.");
  }
  async function edit() {
    if (job?.result) {
      const s = newScene(job.spec.w, job.spec.h);
      s.base = job.result;
      s.refs = job.spec.refs.map((r) => ({
        ...r,
        name: r.name || r.note || "Референс",
        role: r.originalRole || r.role,
      }));
      ready(s);
      return;
    }
    if (src) {
      const url = new URL(src, location.href);
      const r = await fetch(url.href, {
        credentials: url.origin === location.origin ? "same-origin" : "omit",
      });
      if (!r.ok) throw Error("Не удалось открыть исходник.");
      await openFile(new File([await r.blob()], "Из чата"));
    }
  }
  async function addRefs(fs: File[]) {
    if (fs.length + latest.current.refs.length > 8)
      throw Error("Можно добавить до восьми референсов.");
    const plus = [];
    for (const f of fs) {
      const tmp = URL.createObjectURL(f);
      try {
        const i: any = await decode(tmp);
        const k = Math.min(1, 3072 / Math.max(i.naturalWidth, i.naturalHeight));
        const c = canvas(
          Math.max(1, Math.round(i.naturalWidth * k)),
          Math.max(1, Math.round(i.naturalHeight * k)),
        );
        c.getContext("2d").drawImage(i, 0, 0, c.width, c.height);
        const id = await upload(await png(c));
        plus.push({
          id,
          name: f.name,
          note: "",
          role: "auto",
          guess: guessedRole(f.name),
        });
      } finally {
        URL.revokeObjectURL(tmp);
      }
    }
    patch({ refs: [...latest.current.refs, ...plus] });
    for (const r of plus)
      request("/recognize", { id: r.id })
        .then((a) => {
          const guess = guessedRole(r.name, a.faces);
          if (guess !== r.guess) {
            if (!alive.current) return;
            const now = latest.current;
            mutate(
              {
                ...now,
                refs: now.refs.map((o) =>
                  o.id === r.id ? { ...o, guess } : o,
                ),
              },
              false,
            );
          }
        })
        .catch(() => {});
  }
  function pos(e: any) {
    const b = surface.current!.getBoundingClientRect();
    return [
      clamp((e.clientX - b.left) / b.width),
      clamp((e.clientY - b.top) / b.height),
    ];
  }
  function down(e: any) {
    if (e.button !== 0 || gesture.current || busy || stage !== "edit") return;
    const pt = pos(e),
      s = latest.current;
    surface.current!.setPointerCapture(e.pointerId);
    if (["mask", "eraseMask", "sketch"].includes(tool)) {
      const st = {
        kind: tool,
        area: tool === "sketch" ? undefined : area.id,
        size: brush / 100,
        color,
        points: [pt],
      };
      mutate({ ...s, strokes: [...s.strokes, st] });
      gesture.current = { type: "stroke", pointer: e.pointerId };
    }
    if (tool === "text") {
      const handle = textHandle(s, s.texts[idx], surface.current, pt);
      if (handle) {
        mutate(s);
        gesture.current = {
          type: handle,
          i: idx,
          pt,
          start: s.texts[idx],
          pointer: e.pointerId,
        };
        return;
      }
      let i = nearText(s, pt, surface.current),
        next = s;
      if (i < 0) {
        i = s.texts.length;
        if (i >= 16) return;
        next = {
          ...s,
          texts: [
            ...s.texts,
            { text: "Текст", style: "", size: 0.075, x: pt[0], y: pt[1] },
          ],
        };
      }
      mutate(next);
      setIdx(i);
      gesture.current = {
        type: "text",
        i,
        pt,
        start: next.texts[i],
        pointer: e.pointerId,
      };
    }
    if (tool === "pose") {
      let best: any = null;
      for (const [i, p] of s.poses.entries())
        p.points.forEach((a, j) => {
          const d = Math.hypot((pt[0] - a[0]) * s.w, (pt[1] - a[1]) * s.h);
          if (d < Math.min(s.w, s.h) * 0.065 && (!best || d < best.d))
            best = { i, j, d };
        });
      if (best) {
        mutate(s);
        setIdx(best.i);
        gesture.current = {
          type: "pose",
          ...best,
          whole: e.shiftKey || best.j === 8,
          pt,
          start: s.poses[best.i],
          pointer: e.pointerId,
        };
      }
    }
  }
  function move(e: any) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    const p = pos(e),
      s = latest.current;
    if (g.type === "stroke") {
      const strokes = s.strokes.slice(),
        n = strokes.length - 1;
      strokes[n] = { ...strokes[n], points: [...strokes[n].points, p] };
      mutate({ ...s, strokes }, false);
    } else if (g.type === "text") {
      mutate(
        {
          ...s,
          texts: s.texts.map((t, i) =>
            i === g.i
              ? {
                  ...t,
                  x: clamp(g.start.x + p[0] - g.pt[0]),
                  y: clamp(g.start.y + p[1] - g.pt[1]),
                }
              : t,
          ),
        },
        false,
      );
    } else if (g.type === "scale" || g.type === "rotate") {
      mutate(
        {
          ...s,
          texts: s.texts.map((t, i) =>
            i === g.i ? transformText(s, g.start, g.pt, p, g.type) : t,
          ),
        },
        false,
      );
    } else {
      const delta = [p[0] - g.pt[0], p[1] - g.pt[1]];
      mutate(
        {
          ...s,
          poses: s.poses.map((a, i) =>
            i === g.i ? dragPose(g.start, s.w, s.h, g.j, p, g.whole, delta) : a,
          ),
        },
        false,
      );
    }
  }
  function addPose() {
    const s = latest.current;
    if (s.poses.length >= 6) return;
    setTool("pose");
    setIdx(s.poses.length);
    patch({ poses: [...s.poses, createPose(s.w, s.h, s.poses.length)] });
  }
  function selectTool(k: string) {
    if (k !== tool) {
      setTool(k);
      setIdx(
        k === "pose" && scene.poses.length
          ? 0
          : k === "text" && scene.texts.length
            ? 0
            : -1,
      );
    }
    if (k === "pose" && !scene.poses.length) addPose();
  }
  function addArea() {
    const a = nextArea(areas);
    if (!a) return;
    patch({ areas: [...areas, a] });
    setTool("mask");
    setAreaId(a.id);
  }
  function removeArea() {
    const rest = areas.filter((a) => a.id !== area.id);
    if (!rest.length) rest.push({ ...area, comment: "" });
    setAreaId(rest[0].id);
    patch({
      areas: rest,
      strokes: scene.strokes.filter(
        (st) => st.kind === "sketch" || (st.area || "default") !== area.id,
      ),
    });
  }
  function updateEntry(key: string, i: number, v: any) {
    const s = latest.current;
    patch({ [key]: s[key].map((a, n) => (n === i ? { ...a, ...v } : a)) });
  }
  async function generate(s = latest.current) {
    if (
      s.mode === "strict" &&
      (!s.base || !s.strokes.some((st) => st.kind === "mask"))
    )
      throw Error("Обведи участок для точной правки.");
    let baseImage = s.base ? await decode(imageUrl(s.base)) : null,
      guide = null,
      mask = null;
    if (
      s.strokes.some((st) => st.kind === "sketch") ||
      s.texts.length ||
      s.poses.length
    ) {
      const c = canvas(s.w, s.h);
      paint(c, s, baseImage, { editor: false });
      guide = await upload(await png(c));
    }
    let areaMap = null,
      labels = [];
    if (s.strokes.some((st) => st.kind === "mask")) {
      const maps = exportAreas(s);
      if (maps) {
        mask = await upload(await png(maps.union));
        labels = maps.labels;
        if (labels.length > 1 || labels.some((a) => a.comment.trim()))
          areaMap = await upload(await png(maps.sheet));
      }
    }
    if (s.mode === "strict" && !mask)
      throw Error("В выделении не осталось закрашенных пикселей.");
    if (!s.prompt.trim() && !guide && !labels.some((a) => a.comment.trim()))
      throw Error("Опиши правку в комментарии области или в общем запросе.");
    const key = pendingReq.current || uuid();
    pendingReq.current = key;
    const spec = {
      w: s.w,
      h: s.h,
      base: s.base,
      mode: s.mode,
      prompt: s.prompt,
      poses: s.poses,
      texts: s.texts,
      guide,
      mask,
      areaMap,
      areas: labels,
      refs: s.refs.map((r) => ({
        ...r,
        role: r.role === "auto" ? r.guess || "auto" : r.role,
        originalRole: r.role,
      })),
    };
    const j = await request("/start", { spec, doc, request: key });
    pendingReq.current = null;
    localStorage.setItem("ph:pending:" + doc, j.id);
    localStorage.setItem("ph:draft:" + doc, JSON.stringify(s));
    localStorage.setItem(lastKey, doc);
    adopt(j);
  }
  function drop(e: any) {
    e.preventDefault();
    setDrag(false);
    const fs = Array.from(e.dataTransfer.files) as File[];
    if (!fs.length) return;
    task(() => (stage === "edit" ? addRefs(fs) : openFile(fs[0])));
  }
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (
        (e.target as HTMLElement)?.closest(
          "input,textarea,select,[contenteditable=true]",
        )
      )
        return;
      if (e.key === "Escape" && close) {
        e.preventDefault();
        close();
      } else if (
        stage === "edit" &&
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "z"
      ) {
        e.preventDefault();
        undo(e.shiftKey);
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [stage, close]);
  const t = scene.texts[idx],
    p = scene.poses[idx];
  const input = (
    <>
      <input
        type="file"
        ref={file}
        hidden
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) task(() => openFile(f));
        }}
      />
      <input
        type="file"
        ref={refs}
        hidden
        multiple
        accept="image/png,image/jpeg,image/webp"
        onChange={(e) => {
          const fs = Array.from(e.target.files || []);
          e.target.value = "";
          task(() => addRefs(fs));
        }}
      />
    </>
  );
  const versions = history.filter((v) => v.state === "done");
  return (
    <div
      data-photo-canvas="studio"
      className={"ph " + (drag ? "ph-drag " : "") + "ph-" + stage}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDrag(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false);
      }}
      onDrop={drop}
    >
      {input}
      <header className="ph-top">
        <div className="ph-heading">
          <span className="ph-mark">
            <Icon name="image" />
          </span>
          <strong>
            {stage === "edit"
              ? "Редактор"
              : stage === "view"
                ? "Просмотр"
                : stage === "running"
                  ? "Генерация"
                  : "Фотохолст"}
          </strong>
          {stage === "edit" && (
            <small>
              {scene.w} × {scene.h}
            </small>
          )}
        </div>
        <div>
          {stage !== "home" && !close && (
            <Btn onClick={newDoc}>Новый холст</Btn>
          )}
          {stage === "edit" && job?.result && (
            <Btn
              icon="back"
              onClick={() => {
                setSrc(imageUrl(job.result));
                setStage("view");
              }}
            >
              К просмотру
            </Btn>
          )}
          {stage === "view" && job?.result && origin?.threadId && (
            <Btn onClick={() => task(putInChat)}>В сообщение</Btn>
          )}
          {stage === "view" && src && (
            <a className="ph-button" href={src} download="photo-canvas.png">
              <Icon name="save" /> Скачать
            </a>
          )}
          {close && <Btn icon="close" aria-label="Закрыть" onClick={close} />}
        </div>
      </header>
      {(error || feedback) && (
        <div className={error ? "ph-alert" : "ph-info"} role="status">
          {error || feedback}
          <Btn
            aria-label="Скрыть сообщение"
            onClick={() => {
              setError("");
              setFeedback("");
            }}
          >
            ×
          </Btn>
        </div>
      )}
      {stage === "home" && (
        <main className="ph-home">
          <div className="ph-start">
            <div className="ph-starthead">
              <h1>С чего начнём?</h1>
            </div>
            <button className="ph-drop" onClick={() => file.current?.click()}>
              <span className="ph-dropicon">
                <Icon name="upload" />
              </span>
              <strong>Открыть фото</strong>
              <small>Перетащи сюда изображение или выбери файл</small>
            </button>
            <div className="ph-home-controls">
              <strong>Новый холст</strong>
              <div className="ph-presets">
                {presets.map(([x, y], i) => (
                  <Btn
                    key={i}
                    className={w === x && h === y ? "sel" : ""}
                    onClick={() => {
                      setW(x);
                      setH(y);
                    }}
                  >
                    {["1:1", "3:2", "16:9", "9:16"][i]}
                  </Btn>
                ))}
              </div>
              <div className="ph-sizes">
                <input
                  aria-label="Ширина"
                  type="number"
                  value={w}
                  onChange={(e) => setW(+e.target.value)}
                />
                <span>×</span>
                <input
                  aria-label="Высота"
                  type="number"
                  value={h}
                  onChange={(e) => setH(+e.target.value)}
                />
                <small>px</small>
              </div>
            </div>
            <textarea
              rows={2}
              aria-label="Промпт"
              placeholder="Опиши изображение или начни с эскиза…"
              value={quick}
              onChange={(e) => setQuick(e.target.value)}
            />
            <div className="ph-foot">
              <Btn
                disabled={!!busy}
                icon="sketch"
                onClick={() => task(async () => startBlank())}
              >
                Открыть холст
              </Btn>
              <Btn
                className="primary"
                disabled={!!busy || !quick.trim()}
                onClick={() => task(() => generate(startBlank()))}
              >
                Сгенерировать
              </Btn>
            </div>
            {shelf.length > 0 && (
              <section className="ph-shelf">
                <h3>Недавние работы</h3>
                <div>
                  {shelf.map((v) => (
                    <button
                      key={v.doc}
                      title={v.title}
                      aria-label={v.title}
                      onClick={() =>
                        task(async () =>
                          adopt(await request("/job?id=" + v.id)),
                        )
                      }
                    >
                      <img src={imageUrl(v.result)} alt="" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </main>
      )}
      {stage === "running" && (
        <main className="ph-running">
          <span className="ph-orb" />
          <h2>Создаётся изображение</h2>
          <p>{job?.spec.prompt}</p>
          <small>Codex · можно закрыть окно</small>
          <Btn onClick={() => task(() => request("/cancel", { id: job.id }))}>
            Остановить
          </Btn>
        </main>
      )}
      {stage === "view" && src && (
        <main className="ph-viewbox">
          <img
            className="ph-result"
            src={compare && job?.spec.base ? imageUrl(job.spec.base) : src}
            alt={compare ? "Исходник" : "Изображение"}
          />
          {job?.review &&
            (job.review.unavailable || job.review.missing?.length > 0) && (
              <div className="ph-review">
                {job.review.unavailable
                  ? "Проверка текста недоступна"
                  : "Проверь надпись: " + job.review.missing.join(" · ")}
              </div>
            )}
          <div className="ph-dock">
            {job?.spec.base && (
              <Btn aria-pressed={compare} onClick={() => setCompare(!compare)}>
                {compare ? "Показать результат" : "Показать исходник"}
              </Btn>
            )}
            <Btn
              className="primary ph-edit"
              icon="sketch"
              disabled={!!busy}
              onClick={() => task(edit)}
            >
              Редактировать
            </Btn>
            {job?.result && versions.length > 1 && (
              <Btn
                onClick={() =>
                  task(async () => {
                    await request("/cover", {
                      job: job.id,
                      anchor: origin?.anchor || job.id,
                    });
                    window.dispatchEvent(new Event("cha-photo:version"));
                    setFeedback("Этот вариант выбран для карточки.");
                  })
                }
              >
                Выбрать вариант
              </Btn>
            )}
          </div>
        </main>
      )}
      {stage === "edit" && (
        <main className="ph-work" data-sheet={sheet}>
          <aside className="ph-left">
            <div className="ph-desktop-tools">
              <h3>Инструменты</h3>
              {tools.map(([k, v]) => (
                <Btn
                  key={k}
                  icon={k}
                  className={tool === k ? "sel" : ""}
                  onClick={() => selectTool(k)}
                >
                  {v}
                </Btn>
              ))}
            </div>
            <div className="ph-sheet-head">
              <strong>{tools.find(([k]) => k === tool)?.[1]}</strong>
              <Btn
                aria-label="Свернуть инструменты"
                onClick={() => setSheet("")}
              >
                Готово
              </Btn>
            </div>
            {(tool === "mask" || tool === "eraseMask") && (
              <section className="ph-areas">
                <h3>Области</h3>
                <div className="ph-area-list">
                  {areas.map((a, i) => (
                    <button
                      type="button"
                      key={a.id}
                      aria-pressed={a.id === area.id}
                      aria-label={"Область " + (i + 1)}
                      title={a.comment || "Область " + (i + 1)}
                      onClick={() => setAreaId(a.id)}
                    >
                      <i style={{ background: a.color }} />
                      {i + 1}
                    </button>
                  ))}
                </div>
                <Btn
                  disabled={areas.length >= selectionColors.length}
                  onClick={addArea}
                >
                  ＋ Область
                </Btn>
                <label>
                  Правка области {areas.indexOf(area) + 1}
                  <textarea
                    rows={2}
                    maxLength={700}
                    placeholder="Что здесь изменить?"
                    value={area.comment}
                    onChange={(e) =>
                      patch({
                        areas: areas.map((a) =>
                          a.id === area.id
                            ? { ...a, comment: e.target.value }
                            : a,
                        ),
                      })
                    }
                  />
                </label>
                <div className="ph-area-mode">
                  <Btn
                    aria-pressed={tool === "mask"}
                    onClick={() => setTool("mask")}
                  >
                    Добавить
                  </Btn>
                  <Btn
                    aria-pressed={tool === "eraseMask"}
                    onClick={() => setTool("eraseMask")}
                  >
                    Вычесть
                  </Btn>
                </div>
                <Btn onClick={removeArea}>
                  {areas.length > 1 ? "Удалить область" : "Очистить область"}
                </Btn>
              </section>
            )}
            {["sketch", "mask", "eraseMask"].includes(tool) && (
              <>
                <label>
                  Размер кисти
                  <input
                    type="range"
                    min=".3"
                    max="18"
                    step=".2"
                    value={brush}
                    onChange={(e) => setBrush(+e.target.value)}
                  />
                </label>
                {tool === "sketch" && (
                  <div className="ph-colors">
                    {inkColors.map((c) => (
                      <button
                        key={c}
                        aria-label={"Цвет " + c}
                        aria-pressed={c === color}
                        onClick={() => setColor(c)}
                        style={{ background: c }}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
            {tool === "pose" && (
              <>
                <label>
                  Активный скелет
                  <select
                    aria-label="Активный скелет"
                    value={p ? idx : ""}
                    onChange={(e) => setIdx(+e.target.value)}
                  >
                    {!p && (
                      <option value="" disabled>
                        Выбери скелет
                      </option>
                    )}
                    {scene.poses.map((_, i) => (
                      <option key={i} value={i}>
                        Скелет {i + 1}
                      </option>
                    ))}
                  </select>
                </label>
                <Btn disabled={scene.poses.length >= 6} onClick={addPose}>
                  + Скелет
                </Btn>
                <small>Тяни суставы. Таз перемещает всю фигуру.</small>
                {p && (
                  <>
                    <label>
                      Размер фигуры · {Math.round((p.scale || 1) * 100)}%
                      <input
                        aria-label="Размер фигуры"
                        type="range"
                        min=".25"
                        max="2"
                        step=".01"
                        value={p.scale || 1}
                        onChange={(e) =>
                          updateEntry(
                            "poses",
                            idx,
                            scalePose(p, scene.w, scene.h, +e.target.value),
                          )
                        }
                      />
                    </label>
                    <PosePicker
                      current={p.preset}
                      onPick={(preset) =>
                        updateEntry(
                          "poses",
                          idx,
                          applyPosePreset(p, scene.w, scene.h, preset),
                        )
                      }
                    />
                    <label>
                      Персонаж
                      <select
                        value={p.ref || 0}
                        onChange={(e) =>
                          updateEntry("poses", idx, { ref: +e.target.value })
                        }
                      >
                        <option value={0}>Автоматически</option>
                        {scene.refs.map((r, i) => (
                          <option key={r.id + i} value={i + 1}>
                            {r.name || "Фото " + (i + 1)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Btn
                      onClick={() => {
                        patch({
                          poses: scene.poses.filter((_, i) => i !== idx),
                        });
                        setIdx(-1);
                      }}
                    >
                      Убрать скелет
                    </Btn>
                  </>
                )}
              </>
            )}
            {tool === "text" && (
              <>
                <small>
                  Касание добавляет надпись. Квадрат меняет масштаб, круг
                  поворачивает.
                </small>
                {t && (
                  <>
                    <label>
                      Точный текст
                      <textarea
                        value={t.text}
                        onChange={(e) =>
                          updateEntry("texts", idx, { text: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Оформление
                      <input
                        value={t.style}
                        placeholder="Гравировка, хром…"
                        onChange={(e) =>
                          updateEntry("texts", idx, { style: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Масштаб · {Math.round((t.scale || 1) * 100)}%
                      <input
                        type="range"
                        aria-label="Масштаб надписи"
                        min=".25"
                        max="4"
                        step=".01"
                        value={t.scale || 1}
                        onChange={(e) =>
                          updateEntry("texts", idx, { scale: +e.target.value })
                        }
                      />
                    </label>
                    <label>
                      Поворот · {t.rotation || 0}°
                      <input
                        type="range"
                        aria-label="Поворот надписи"
                        min="-180"
                        max="180"
                        value={t.rotation || 0}
                        onChange={(e) =>
                          updateEntry("texts", idx, {
                            rotation: +e.target.value,
                          })
                        }
                      />
                    </label>
                    <label>
                      Кегль
                      <input
                        type="range"
                        min=".015"
                        max=".3"
                        step=".005"
                        value={t.size}
                        onChange={(e) =>
                          updateEntry("texts", idx, { size: +e.target.value })
                        }
                      />
                    </label>
                    <Btn
                      onClick={() => {
                        patch({
                          texts: scene.texts.filter((_, i) => i !== idx),
                        });
                        setIdx(-1);
                      }}
                    >
                      Убрать надпись
                    </Btn>
                  </>
                )}
              </>
            )}
            <div className="ph-undobar">
              <Btn
                title="Отменить"
                aria-label="Отменить"
                icon="undo"
                disabled={!hist.current.length}
                onClick={() => undo()}
              />
              <Btn
                title="Повторить"
                aria-label="Повторить"
                icon="redo"
                disabled={!future.current.length}
                onClick={() => undo(true)}
              />
            </div>
          </aside>
          <div className="ph-stage">
            <div
              className="ph-paper"
              style={{
                aspectRatio: scene.w + "/" + scene.h,
                width: "min(100cqw, calc(100cqh * " + scene.w / scene.h + "))",
              }}
            >
              <canvas
                ref={surface}
                aria-label="Холст"
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={() => (gesture.current = null)}
                onPointerCancel={() => (gesture.current = null)}
              />
            </div>
          </div>
          <aside className="ph-right">
            <div className="ph-sheet-head">
              <strong>Задание</strong>
              <Btn onClick={() => setSheet("")}>Готово</Btn>
            </div>
            <label>
              Следующая генерация
              <textarea
                rows={4}
                placeholder="Что нарисовать или изменить?"
                value={scene.prompt}
                onChange={(e) => patch({ prompt: e.target.value })}
              />
            </label>
            {scene.base && (
              <label>
                Область правки
                <select
                  value={scene.mode}
                  onChange={(e) => patch({ mode: e.target.value })}
                >
                  <option value="blend">Вписать в сцену</option>
                  <option value="strict">Строго внутри</option>
                </select>
                <small>
                  {scene.mode === "strict"
                    ? "За границей маски остаются исходные пиксели."
                    : "Можно менять освещение, тени и отражения рядом."}
                </small>
              </label>
            )}
            <div className="ph-section">
              <h3>Референсы</h3>
              <Btn
                title="Добавить референсы"
                aria-label="Добавить референсы"
                disabled={!!busy}
                onClick={() => refs.current?.click()}
              >
                ＋
              </Btn>
            </div>
            {!scene.refs.length && (
              <button
                className="ph-refdrop"
                onClick={() => refs.current?.click()}
              >
                Перетащи фото или добавь файл
              </button>
            )}
            {scene.refs.map((r, i) => (
              <div className="ph-ref" key={r.id + i}>
                <img src={imageUrl(r.id)} alt="" />
                <div>
                  <strong>{r.name || "Референс " + (i + 1)}</strong>
                  <select
                    aria-label={"Роль референса " + (i + 1)}
                    value={r.role}
                    onChange={(e) =>
                      updateEntry("refs", i, { role: e.target.value })
                    }
                  >
                    {Object.entries(roles).map(([key, v]) => (
                      <option key={key} value={key}>
                        {key === "auto" && r.guess && r.guess !== "auto"
                          ? "Авто · " + roles[r.guess]
                          : v}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  aria-label="Убрать референс"
                  onClick={() =>
                    patch({
                      refs: scene.refs.filter((_, k) => k !== i),
                      poses: scene.poses.map((p) => ({
                        ...p,
                        ref:
                          p.ref === i + 1
                            ? 0
                            : p.ref > i + 1
                              ? p.ref - 1
                              : p.ref,
                      })),
                    })
                  }
                >
                  ×
                </button>
              </div>
            ))}
            {scene.refs.some(
              (r) => r.role === "person" || r.guess === "person",
            ) && (
              <small className="ph-notice">
                Приоритет сходства лица включён
              </small>
            )}
            <div className="ph-generate">
              <Btn
                className="primary"
                icon="play"
                disabled={!!busy}
                onClick={() => task(() => generate())}
              >
                {busy || "Сгенерировать"}
              </Btn>
              <small>Codex · лимиты подписки</small>
            </div>
          </aside>
          <nav className="ph-mobile-tools" aria-label="Панель холста">
            {tools
              .filter(([k]) => k !== "eraseMask")
              .map(([k, v]) => {
                const on = tool === k || (k === "mask" && tool === "eraseMask");
                return (
                  <Btn
                    key={k}
                    icon={k}
                    aria-pressed={on && sheet !== "request"}
                    onClick={() => {
                      selectTool(k);
                      setSheet(on && sheet === "tool" ? "" : "tool");
                    }}
                  >
                    {k === "mask" ? "Области" : v}
                  </Btn>
                );
              })}
            <Btn
              icon="play"
              aria-expanded={sheet === "request"}
              onClick={() => setSheet(sheet === "request" ? "" : "request")}
            >
              Задание
            </Btn>
          </nav>
        </main>
      )}
      {stage !== "running" && versions.length > 0 && (
        <div className="ph-film" aria-label="Версии">
          {versions.map((v, i) => (
            <button
              key={v.id}
              className={v.id === job?.id ? "sel" : ""}
              aria-label={"Версия " + (versions.length - i)}
              onClick={() =>
                task(async () => adopt(await request("/job?id=" + v.id)))
              }
            >
              <img src={imageUrl(v.result)} alt="" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "studio",
    path: "studio",
    title: "Фотохолст",
    icon: "Palette",
    component: ({ subPath }: any) => {
      const match = /^v\/([a-f0-9-]{36})$/.exec(subPath || "");
      return (
        <Studio
          key={match?.[1] || "studio"}
          origin={match ? { job: match[1] } : null}
        />
      );
    },
  });
  app.slots.messageDirective({ id: "photo-canvas", component: Card });
  app.slots.experimental_appOverlay({ id: "photo-viewer", component: Overlay });
});
