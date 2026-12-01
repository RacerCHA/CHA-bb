import { ScrubField } from "./InspectorControl";
import { useEffect, useRef, useState } from "react";
import type { Clip, Media, Operation, Project } from "./model";
import { Fold } from "./EditorControls";
import { api, previewUrl } from "./urls";
import { post } from "./client";
import {
  compNode,
  attributeGroups,
  fullQuad,
  nodeInputs,
  type CompNode,
  type Composition,
} from "./composition";
import { trackedPoints, type TrackPoint } from "./motion-track";
import { mediaFrameCount } from "./timebase";
import "./composition.css";

type Props = {
  project: Project;
  clip?: Clip;
  frame: number;
  submit: (ops: Operation[], after?: () => void) => void;
  select: (id: string, track: string) => void;
  refresh: () => void;
  busy: boolean;
};
const names = {
    source: "Источник",
    merge: "Merge",
    transform: "Transform",
    mask: "Полигон",
    blur: "Blur",
    key: "Хромакей",
  },
  groups = {
    transform: "Трансформация",
    crop: "Обрезка",
    grade: "Цвет и LUT",
    opacity: "Альфа",
    audio: "Звук",
    fades: "Фейды",
    composition: "Узлы композиции",
  };
const uid = () => crypto.randomUUID(),
  defaultShape = () =>
    fullQuad.map(([x, y]): TrackPoint => [0.15 + x * 0.7, 0.15 + y * 0.7]);
function interpolateMask(
  n: Extract<CompNode, { type: "mask" }>,
  frame: number,
) {
  if (!n.keys.length) return n.points;
  const keys =
    n.keys[0].frame === 0
      ? n.keys
      : [{ frame: 0, points: n.points }, ...n.keys];
  return trackedPoints(
    {
      kind: "planar",
      id: "mask",
      media: "",
      reference: 0,
      keys: keys.map((k) => ({ ...k, confidence: 1 })),
    },
    frame,
  );
}
function Shape({
  points,
  src,
  video,
  time,
  aspect,
  onChange,
  onFinish,
  label,
}: {
  points: TrackPoint[];
  src?: string;
  video?: boolean;
  time?: number;
  aspect: number;
  onChange: (p: TrackPoint[]) => void;
  onFinish: (p: TrackPoint[]) => void;
  label: string;
}) {
  const svg = useRef<SVGSVGElement>(null),
    v = useRef<HTMLVideoElement>(null),
    drag = useRef(-1),
    working = useRef(points),
    [local, setLocal] = useState(points);
  useEffect(() => {
    if (drag.current < 0) {
      setLocal(points);
      working.current = points;
    }
  }, [points]);
  useEffect(() => {
    if (
      v.current &&
      time !== undefined &&
      Math.abs(v.current.currentTime - time) > 0.001
    )
      v.current.currentTime = time;
  }, [time, src]);
  function update(e: React.PointerEvent) {
    if (drag.current < 0 || !svg.current) return;
    const box = svg.current.getBoundingClientRect(),
      p: TrackPoint = [
        Math.max(0, Math.min(1, (e.clientX - box.x) / box.width)),
        Math.max(0, Math.min(1, (e.clientY - box.y) / box.height)),
      ],
      l = working.current.map((v, i) => (i === drag.current ? p : v));
    working.current = l;
    setLocal(l);
    onChange(l);
  }
  return (
    <div className="cha-comp-shape" style={{ aspectRatio: aspect }}>
      {src &&
        (video ? (
          <video
            ref={v}
            src={src}
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={() => {
              if (v.current && time !== undefined) v.current.currentTime = time;
            }}
          />
        ) : (
          <img src={src} alt="Вход узла" />
        ))}
      <svg
        ref={svg}
        viewBox="0 0 1000 1000"
        preserveAspectRatio="none"
        aria-label={label}
        onPointerMove={update}
        onPointerUp={(e) => {
          if (drag.current < 0) return;
          update(e);
          drag.current = -1;
          onFinish(working.current);
        }}
        onPointerCancel={() => {
          drag.current = -1;
          setLocal(points);
        }}
      >
        {local.length > 2 && (
          <polygon
            points={local.map(([x, y]) => x * 1000 + "," + y * 1000).join(" ")}
            fill="var(--ws-active)" fillOpacity={0.1}
            stroke="var(--ws-active)"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
        {local.map(([x, y], i) => (
          <g key={i}>
            <ellipse
              aria-label={"Точка " + (i + 1)}
              cx={x * 1000}
              cy={y * 1000}
              rx={15 / Math.max(1, aspect)}
              ry={15}
              fill="#fff"
              stroke="var(--ws-active)"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = i;
                working.current = local;
                e.preventDefault();
              }}
            />
            <text x={x * 1000 + 10} y={y * 1000 - 15}>
              {i + 1}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
function Num({
  label,
  value,
  min,
  max,
  step = 1,
  set,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  set: (n: number) => void;
}) {
  return (
    <ScrubField draftOnly label={label} value={value} min={min} max={max} step={step} onCommit={set}/>
  );
}
export function CompositionPanel({
  project: p,
  clip: c,
  frame,
  submit,
  select,
  refresh,
  busy,
}: Props) {
  const t = p.timeline,
    assets = p.media.filter((m) => m.kind !== "audio"),
    [media, setMedia] = useState(""),
    [second, setSecond] = useState(""),
    [selected, setSelected] = useState(""),
    [addType, setAddType] = useState<CompNode["type"]>("transform"),
    [duration, setDuration] = useState(Math.max(1, Math.round(t.fps * 2))),
    [feedback, setFeedback] = useState(""),
    [working, setWorking] = useState(false),
    [original, setOriginal] = useState(""),
    [copyGroups, setGroups] = useState<string[]>(["transform"]),
    [watch, setWatch] = useState(false);
  const g = c?.composition,
    n =
      g?.nodes.find((v) => v.id === selected) ??
      g?.nodes.find((v) => v.id === g.output),
    m =
      assets.find((m) => m.id === media) ??
      assets.find((m) => m.id === c?.media) ??
      assets[0],
    fg =
      assets.find((v) => v.id === second) ?? assets.find((v) => v !== m) ?? m,
    at = c
      ? Math.max(
          c.source,
          Math.min(c.source + c.duration - 1, c.source + frame - c.start),
        )
      : 0;
  const [mode, setMode] = useState<"point" | "planar">("planar"),
    [seed, setSeed] = useState<TrackPoint[]>(defaultShape),
    [reference, setReference] = useState(0),
    [first, setFirst] = useState(0),
    [last, setLast] = useState(24),
    [trackId, setTrackId] = useState(""),
    [inspect, setInspect] = useState(0);
  const tracks = t.motionTracks ?? [],
    tr = tracks.find((v) => v.id === trackId),
    [uri, setUri] = useState(""),
    cloned = useRef<string | undefined>(undefined);
  const nodeImage =
    g && n && n.type !== "source" && n.type !== "merge" ? n.input : n?.id;
  const output = watch ? g?.output : nodeImage;
  useEffect(() => {
    if (!g || !output) {
      setUri("");
      return;
    }
    const abort = new AbortController();
    let url = "";
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(api + "/composition-frame", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: p.id,
            revision: p.revision,
            graph: { ...g, output },
            frame: at,
          }),
          signal: abort.signal,
        });
        if (!res.ok) throw Error((await res.json()).error);
        const blob = await res.blob();
        if (abort.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setUri(url);
        if (cloned.current) URL.revokeObjectURL(cloned.current);
        cloned.current = url;
      } catch (e) {
        if (!abort.signal.aborted) setFeedback(String((e as Error).message));
      }
    }, 90);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [p.id, p.revision, g, output, at]);
  useEffect(
    () => () => {
      if (cloned.current) URL.revokeObjectURL(cloned.current);
    },
    [],
  );
  const write = (graph: Composition) => {
    if (c) submit([{ op: "composition", id: c.id, graph }]);
  };
  const patch = (data: Partial<CompNode>) => {
    if (g && n)
      write({
        ...g,
        nodes: g.nodes.map((v) =>
          v.id === n.id ? compNode.parse({ ...n, ...data }) : v,
        ),
      });
  };
  function create(adjust: boolean) {
    if (!m && !adjust) return;
    const id = uid(),
      track = uid(),
      length = Math.max(1, Math.round(duration)),
      bg = uid(),
      front = uid(),
      merge = uid();
    const graph: Composition = {
      nodes: [{ id: bg, type: "source", media: m?.id ?? "", source: 0 }],
      output: bg,
    };
    if (fg && fg.id !== m?.id) {
      graph.nodes.push(
        { id: front, type: "source", media: fg.id, source: 0, fit: "stretch" },
        {
          id: merge,
          type: "merge",
          background: bg,
          foreground: front,
          opacity: 1,
          mode: "over",
        },
      );
      graph.output = merge;
    }
    submit(
      [
        {
          op: "addTrack",
          id: track,
          kind: "video",
          name: adjust ? "Коррекция" : "Композитинг",
        },
        {
          op: "add",
          clip: {
            id,
            track,
            start: frame,
            duration: length,
            text: adjust ? "Корректирующий клип" : "Композиция",
            ...(adjust ? { adjustment: true } : { composition: graph }),
          },
        },
      ],
      () => {
        select(id, track);
        setSelected(graph.output);
      },
    );
  }
  function add() {
    if (!g || !n || !m) return;
    const id = uid(),
      type = addType,
      input = n.id;
    let node: CompNode;
    switch (type) {
      case "source":
        node = { id, type, media: fg?.id ?? m.id, source: 0 };
        break;
      case "merge":
        node = {
          id,
          type,
          background: g.output,
          foreground: input,
          opacity: 1,
          mode: "over",
        };
        break;
      case "transform":
        node = {
          id,
          type,
          input,
          mode: "attach",
          zoom: 1,
          strength: 1,
          offset: 0,
        };
        break;
      case "mask":
        node = {
          id,
          type,
          input,
          points: defaultShape(),
          keys: [],
          feather: 2,
          invert: false,
          offset: 0,
        };
        break;
      case "key":
        node = {
          id,
          type,
          input,
          color: "#00ff00",
          tolerance: 0.2,
          softness: 0.12,
          spill: 0.5,
        };
        break;
      case "blur":
        node = { id, type, input, radius: 4 };
        break;
    }
    // Inserting an effect keeps the existing outgoing connections in the graph.
    const insert = type !== "source" && type !== "merge",
      nodes = g.nodes.map((v) => {
        if (!insert || !nodeInputs(v).includes(input)) return v;
        if (v.type === "merge")
          return {
            ...v,
            background: v.background === input ? id : v.background,
            foreground: v.foreground === input ? id : v.foreground,
          };
        if ("input" in v) return { ...v, input: id };
        return v;
      });
    write({
      nodes: [...nodes, node],
      output:
        type === "merge" || (insert && g.output === input) ? id : g.output,
    });
    setSelected(id);
  }
  const mediaSelect = (
    v: Media | undefined,
    set: (id: string) => void,
    label: string,
  ) => (
    <label>
      {label}
      <select
        aria-label={label}
        value={v?.id ?? ""}
        onChange={(e) => set(e.target.value)}
      >
        {assets.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
    </label>
  );
  const ports = (value: string, label: string, set: (id: string) => void) => (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => set(e.target.value)}
      >
        {g!.nodes
          .filter((v) => v.id !== n?.id)
          .map((v) => (
            <option key={v.id} value={v.id}>
              {v.name ?? names[v.type]} · {v.id.slice(0, 6)}
            </option>
          ))}
      </select>
    </label>
  );
  const draw =
    n?.type === "mask"
      ? interpolateMask(n, at)
      : n?.type === "transform"
        ? (n.corners ?? fullQuad)
        : [];
  const limit = m ? Math.max(0, mediaFrameCount(m, t) - 1) : 0;
  async function analyze() {
    if (!m) return;
    setWorking(true);
    setFeedback("");
    try {
      const id = trackId || uid(),
        r = await post<{ keys: number; low: number }>("/motion-track", {
          id: p.id,
          revision: p.revision,
          request: {
            id,
            media: m.id,
            name: m.name,
            kind: mode,
            first,
            last: Math.min(last, limit),
            reference,
            points: seed,
          },
        });
      setTrackId(id);
      setFeedback(r.keys + " кадров · низкая уверенность на " + r.low);
      refresh();
    } catch (e) {
      setFeedback(String((e as Error).message));
    } finally {
      setWorking(false);
    }
  }
  return (
    <section className="cha-editdesk cha-comp" aria-label="Композитинг">
      <Fold label="Слои">
        {mediaSelect(m, setMedia, "Фон / исходник трекера")}
        {mediaSelect(fg, setSecond, "Передний план")}
        <Num
          label="Длительность, кадров"
          value={duration}
          min={1}
          max={5184000}
          set={setDuration}
        />
        <div className="cha-ed-buttons">
          <button onClick={() => create(false)} disabled={!m || busy}>
            Новая композиция
          </button>
          <button disabled={busy} onClick={() => create(true)}>
            Корректирующий клип
          </button>
        </div>
      </Fold>
      {g && n && (
        <Fold label="Узлы композиции">
          <select
            aria-label="Выбранный узел"
            value={n.id}
            onChange={(e) => setSelected(e.target.value)}
          >
            {g.nodes.map((v, i) => (
              <option key={v.id} value={v.id}>
                {i + 1}. {v.name ?? names[v.type]}
                {v.id === g.output ? " → выход" : ""}
              </option>
            ))}
          </select>
          <label>
            Название узла
            <input
              key={n.id + n.name}
              defaultValue={n.name ?? ""}
              placeholder={names[n.type]}
              maxLength={160}
              onBlur={(e) => {
                const name = e.target.value.trim() || undefined;
                if (name !== n.name) patch({ name });
              }}
            />
          </label>
          <div className="cha-ed-buttons">
            <select
              aria-label="Тип нового узла"
              value={addType}
              onChange={(e) => setAddType(e.target.value as typeof addType)}
            >
              {Object.entries(names).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <button onClick={add}>Добавить узел</button>
          </div>
          {n.type === "source" && (
            <>
              {mediaSelect(
                assets.find((m) => m.id === n.media),
                (v) => patch({ media: v }),
                "Медиа узла",
              )}
              <Num
                label="Начало исходника"
                value={n.source}
                min={0}
                max={5184000}
                set={(source) => patch({ source })}
              />
              <label>
                Масштабировать
                <select
                  value={n.fit ?? "contain"}
                  onChange={(e) =>
                    patch({ fit: e.target.value as "contain" | "stretch" })
                  }
                >
                  <option value="contain">С пропорциями</option>
                  <option value="stretch">На весь кадр</option>
                </select>
              </label>
            </>
          )}
          {n.type === "merge" ? (
            <>
              {ports(n.background, "Фоновый вход", (v) =>
                patch({ background: v }),
              )}
              {ports(n.foreground, "Передний вход", (v) =>
                patch({ foreground: v }),
              )}
              <label>
                Смешивание
                <select
                  value={n.mode}
                  onChange={(e) =>
                    patch({ mode: e.target.value as typeof n.mode })
                  }
                >
                  {["over", "screen", "multiply", "add"].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <Num
                label="Непрозрачность"
                value={n.opacity}
                min={0}
                max={1}
                step={0.01}
                set={(opacity) => patch({ opacity })}
              />
            </>
          ) : (
            n.type !== "source" &&
            ports(n.input, "Вход изображения", (v) => patch({ input: v }))
          )}
          {n.type === "key" && (
            <>
              <label>
                Ключевой цвет
                <input
                  type="color"
                  defaultValue={n.color}
                  onBlur={(e) => patch({ color: e.target.value })}
                />
              </label>
              {(["tolerance", "softness", "spill"] as const).map((v, i) => (
                <Num
                  key={v}
                  label={
                    ["Допуск хромакея", "Мягкость ключа", "Подавление пролива"][
                      i
                    ]
                  }
                  value={n[v]}
                  min={0}
                  max={1}
                  step={0.01}
                  set={(val) => patch({ [v]: val })}
                />
              ))}
            </>
          )}
          {n.type === "blur" && (
            <Num
              label="Радиус размытия, px"
              value={n.radius}
              min={0}
              max={200}
              step={0.5}
              set={(radius) => patch({ radius })}
            />
          )}
          {(n.type === "mask" || n.type === "transform") && (
            <>
              <label>
                Трек движения
                <select
                  aria-label="Привязать трек"
                  value={n.track ?? ""}
                  onChange={(e) =>
                    patch({ track: e.target.value || undefined })
                  }
                >
                  <option value="">Свободно</option>
                  {tracks.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name ?? v.id} · {v.kind}
                    </option>
                  ))}
                </select>
              </label>
              {n.track && (
                <Num
                  label="Смещение кадров трека"
                  min={-5184000}
                  max={5184000}
                  value={n.offset}
                  set={(offset) => patch({ offset })}
                />
              )}
              {n.type === "transform" && (
                <>
                  <label>
                    Применить трек
                    <select
                      value={n.mode}
                      onChange={(e) =>
                        patch({ mode: e.target.value as typeof n.mode })
                      }
                    >
                      <option value="attach">Привязать графику</option>
                      <option value="cornerPin">Замена по четырём углам</option>
                      <option value="stabilize">Стабилизация</option>
                    </select>
                  </label>
                  <Num
                    label="Сила привязки"
                    value={n.strength}
                    min={0}
                    max={1}
                    step={0.01}
                    set={(strength) => patch({ strength })}
                  />
                  <Num
                    label="Масштаб кадрирования"
                    value={n.zoom}
                    min={0.1}
                    max={8}
                    step={0.01}
                    set={(zoom) => patch({ zoom })}
                  />
                </>
              )}
              {n.type === "mask" && (
                <>
                  <Num
                    label="Мягкость маски, px"
                    value={n.feather}
                    min={0}
                    max={200}
                    step={0.5}
                    set={(feather) => patch({ feather })}
                  />
                  <label>
                    <input
                      type="checkbox"
                      checked={n.invert}
                      onChange={(e) => patch({ invert: e.target.checked })}
                    />{" "}
                    Инверсия
                  </label>
                  <small>
                    На текущем кадре {at} перемещение вершины сохраняет ключ.
                  </small>
                </>
              )}
              <Shape
                src={uri}
                aspect={t.width / t.height}
                points={draw}
                label="Форма узла"
                onChange={() => {}}
                onFinish={(points) => {
                  if (n.type === "transform") patch({ corners: points });
                  else if (at === 0 && !n.keys.some((k) => k.frame === 0))
                    patch({ points });
                  else
                    patch({
                      keys: [
                        ...n.keys.filter((k) => k.frame !== at),
                        { frame: at, points },
                      ].sort((a, b) => a.frame - b.frame),
                    });
                }}
              />
              {n.type === "mask" && (
                <div className="cha-ed-buttons">
                  <button
                    disabled={n.points.length >= 128}
                    onClick={() => {
                      const addPoint = (p: TrackPoint[]) => {
                        const a = p[0],
                          b = p[1];
                        return [
                          a,
                          [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as TrackPoint,
                          ...p.slice(1),
                        ];
                      };
                      patch({
                        points: addPoint(n.points),
                        keys: n.keys.map((k) => ({
                          ...k,
                          points: addPoint(k.points),
                        })),
                      });
                    }}
                  >
                    + Вершина 1–2
                  </button>
                  <button
                    disabled={n.points.length <= 3}
                    onClick={() =>
                      patch({
                        points: n.points.slice(0, -1),
                        keys: n.keys.map((k) => ({
                          ...k,
                          points: k.points.slice(0, -1),
                        })),
                      })
                    }
                  >
                    − Вершина
                  </button>
                  <button
                    disabled={!n.keys.some((k) => k.frame === at)}
                    onClick={() =>
                      patch({ keys: n.keys.filter((k) => k.frame !== at) })
                    }
                  >
                    Удалить ключ
                  </button>
                </div>
              )}
            </>
          )}
          {draw.length === 0 && uri && (
            <img className="cha-comp-image" src={uri} alt="Предпросмотр узла" />
          )}
          <label>
            <input
              type="checkbox"
              checked={watch}
              onChange={(e) => setWatch(e.target.checked)}
            />{" "}
            Показывать выход композиции
          </label>
          <div className="cha-ed-buttons">
            <button
              disabled={n.id === g.output}
              onClick={() => write({ ...g, output: n.id })}
            >
              Назначить выходом
            </button>
            <button
              disabled={
                g.output === n.id ||
                g.nodes.some((v) => nodeInputs(v).includes(n.id))
              }
              onClick={() =>
                write({ ...g, nodes: g.nodes.filter((v) => v.id !== n.id) })
              }
            >
              Удалить узел
            </button>
          </div>
        </Fold>
      )}
      <Fold label="Трекинг движения">
        <label>
          Сохранённый трек
          <select
            aria-label="Сохранённый трек"
            value={tr?.id ?? ""}
            onChange={(e) => {
              const tr = tracks.find((v) => v.id === e.target.value);
              setTrackId(e.target.value);
              if (tr) {
                setMedia(tr.media);
                setMode(tr.kind);
                setReference(tr.reference);
                setFirst(tr.keys[0].frame);
                setLast(tr.keys.at(-1)!.frame);
                setSeed(trackedPoints(tr, tr.reference));
                setInspect(tr.reference);
              }
            }}
          >
            <option value="">Новый трек</option>
            {tracks.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name ?? v.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          Метод
          <select
            value={mode}
            onChange={(e) => {
              const v = e.target.value as typeof mode;
              setMode(v);
              setSeed(v === "point" ? [[0.5, 0.5]] : defaultShape());
            }}
          >
            <option value="planar">Плоскость · четыре угла</option>
            <option value="point">Точка · перенос</option>
          </select>
        </label>
        {m?.kind === "video" && (
          <>
            <Num
              label="Первый кадр анализа"
              min={0}
              max={limit}
              value={first}
              set={setFirst}
            />
            <Num
              label="Опорный кадр"
              min={0}
              max={limit}
              value={reference}
              set={setReference}
            />
            <Num
              label="Последний кадр анализа"
              min={0}
              max={limit}
              value={Math.min(last, limit)}
              set={setLast}
            />
            <Shape
              points={seed}
              label="Опорные точки трекера"
              aspect={(m.width ?? 1) / (m.height ?? 1)}
              src={previewUrl(p.id, m)}
              video
              time={reference / t.fps}
              onChange={() => {}}
              onFinish={setSeed}
            />
            <button disabled={working || busy} onClick={() => void analyze()}>
              {working ? "Идёт анализ…" : "Отследить движение"}
            </button>
          </>
        )}
        {tr && (
          <>
            <Num
              label="Проверяемый кадр трека"
              min={tr.keys[0].frame}
              max={tr.keys.at(-1)!.frame}
              value={inspect}
              set={setInspect}
            />
            <small>
              Уверенность{" "}
              {Math.round(
                100 *
                  (tr.keys.find((k) => k.frame === inspect)?.confidence ?? 0),
              )}
              % · перетащите точку для ручной поправки.
            </small>
            <Shape
              points={trackedPoints(tr, inspect)}
              label="Коррекция трека"
              aspect={(m?.width ?? 1) / (m?.height ?? 1)}
              src={m ? previewUrl(p.id, m) : undefined}
              video
              time={inspect / t.fps}
              onChange={() => {}}
              onFinish={(points) =>
                submit([
                  {
                    op: "motionTrack",
                    track: {
                      ...tr,
                      keys: [
                        ...tr.keys.filter((k) => k.frame !== inspect),
                        { frame: inspect, points, confidence: 1 },
                      ].sort((a, b) => a.frame - b.frame),
                    },
                  },
                ])
              }
            />
          </>
        )}
      </Fold>
      <Fold label="Копировать атрибуты" open={false}>
        <label>
          Клип-образец
          <select
            value={original}
            onChange={(e) => setOriginal(e.target.value)}
          >
            <option value="">Выберите клип</option>
            {t.clips
              .filter((v) => v.id !== c?.id)
              .map((v) => (
                <option key={v.id} value={v.id}>
                  {v.text ||
                    p.media.find((m) => m.id === v.media)?.name ||
                    v.id}{" "}
                  · {v.start}
                </option>
              ))}
          </select>
        </label>
        {attributeGroups.map((v) => (
          <label key={v}>
            <input
              type="checkbox"
              checked={copyGroups.includes(v)}
              onChange={(e) =>
                setGroups(
                  e.target.checked
                    ? [...copyGroups, v]
                    : copyGroups.filter((k) => k !== v),
                )
              }
            />
            {groups[v]}
          </label>
        ))}
        <button
          disabled={!c || !original || !copyGroups.length}
          onClick={() =>
            c &&
            submit([
              {
                op: "attributes",
                from: original,
                targets: [c.id],
                groups: copyGroups as (typeof attributeGroups)[number][],
              },
            ])
          }
        >
          Применить к выбранному клипу
        </button>
      </Fold>
      {feedback && <small role="status">{feedback}</small>}
    </section>
  );
}
