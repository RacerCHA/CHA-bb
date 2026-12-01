import {sourceTimecode} from "./timebase";
import {
  unpackBase64RGB,
  displayImage,
  type SignalPipeline,
  type SignalSamples,
} from "./scope-pixels";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { timecode, type Clip, type Project, type Operation } from "./model";
import { request, post } from "./client";
import type { Measurement, MeasureInput } from "./finishing-service";
import { readGradeView, watchGradeView } from "./grade-preview";
import { captureSignal } from "./signal-capture";
import {
  scopeAnalysis,
  normalizedScale,
  type Scale,
  type ScopePicture,
} from "./signal-analysis";
import { ScopeProbe, type ProbeSelection } from "./ScopeProbe";
import { previewUrl } from "./urls";
import { ScopePlot, plotNames, type PlotMode } from "./ScopePlot";
import { setExposure, getExposure } from "./ExposureOverlay";
import type { ScopeSettings } from "./scope-settings";
import { ScrubField } from "./InspectorControl";
import type { ScopeReference } from "./scope-reference";
import "./scopes.css";

const defaults: PlotMode[] = ["wave", "vectors", "parade", "cie"];
const db = (v: number | null) => (v === null ? "−∞" : v.toFixed(1));
function referenceRGB(reference: ScopeReference) {
  return unpackBase64RGB(reference.rgb, reference.pipeline);
}
function ReferenceImage({ reference }: { reference: ScopeReference }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current,
      ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    c.width = reference.width;
    c.height = reference.height;
    ctx.putImageData(
      displayImage(referenceRGB(reference), c.width, c.height),
      0,
      0,
    );
  }, [reference]);
  return <canvas ref={ref} aria-label="Зафиксированный кадр" />;
}
type ViewState = {
  pipeline: SignalPipeline;
  layout: 1 | 2 | 4;
  modes: PlotMode[];
  unit: "IRE" | "code";
  scale: Scale;
  targets: 75 | 100;
  zoom: 1 | 2 | 4;
  skin: boolean;
};
function loadView(id?: string): ViewState {
  const fallback: ViewState = {
    pipeline: "delivery8",
    layout: 1,
    modes: defaults,
    unit: "IRE",
    scale: normalizedScale,
    targets: 75,
    zoom: 1,
    skin: true,
  };
  if (!id) return fallback;
  try {
    const saved = JSON.parse(
      localStorage.getItem("cha-scopes-" + id) || "null",
    );
    return saved ? { ...fallback, ...saved } : fallback;
  } catch {
    return fallback;
  }
}
export function SignalScopes({
  project,
  clip,
  frame,
  docked = false,
  submit,
}: {
  project: Project;
  clip?: Clip;
  frame: number;
  docked?: boolean;
  submit?: (ops: Operation[]) => void;
}) {
  const [stage, setStage] = useState<"program" | "media" | "node">("program"),
    [mediaId, setMedia] = useState(""),
    [nodeId, setNode] = useState("");
  const gradeSelection = useSyncExternalStore(watchGradeView, () =>
    readGradeView(clip?.id ?? ""),
  ).selected;
  const [view, setView] = useState(() => ({
      ...loadView(submit ? undefined : project.id),
      ...project.timeline.scopeDisplay,
    })),
    [live, setLive] = useState(true),
    [seconds, setSeconds] = useState(3);
  const [exp, setExp] = useState(() => getExposure(project.id)),
    [advanced, setAdvanced] = useState(false),
    [compare, setCompare] = useState(false);
  const [data, setData] = useState<Measurement | null>(null),
    [picture, setPicture] = useState<ScopePicture | null>(null),
    [stamp, setStamp] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    job = useRef<AbortController | null>(null);
  const media =
    project.media.find((m) => m.id === (mediaId || clip?.media)) ??
    project.media.find((m) => m.kind !== "audio");
  const bound =
    stage === "node"
      ? clip
      : project.timeline.clips.find(
          (c) =>
            c.media === media?.id &&
            project.timeline.tracks.find((t) => t.id === c.track)?.kind ===
              "video" &&
            frame >= c.start &&
            frame < c.start + c.duration,
        );
  const measuredFrame =
      stage === "media"
        ? bound
          ? bound.source + frame - bound.start
          : frame
        : frame,
    fps = project.timeline.fps;
  const nodes = clip?.gradeGraph?.nodes ?? [];
  const requestedNode = nodeId || gradeSelection || "input";
  const actualNode = nodes.some((n) => n.id === requestedNode)
    ? requestedNode
    : "input";
  const [probe, setProbe] = useState(false),
    [selection, setSelection] = useState<ProbeSelection>({
      point: { x: 0.5, y: 0.5 },
    });
  const sampleImage = useRef<ImageData | null>(null),
    sourceEl = useRef<HTMLImageElement | HTMLVideoElement | null>(null);
  const originalSamples = useRef<SignalSamples | null>(null);
  useEffect(() => {
    const img = sampleImage.current;
    if (!live && img) {
      const original = originalSamples.current;
      setPicture(
        scopeAnalysis(
          original ?? img.data,
          img.width,
          img.height,
          original ? 3 : 4,
          selection.region,
          selection.point,
          view.scale,
        ),
      );
    }
  }, [selection, view.scale, live]);
  const q: MeasureInput = {
    pipeline: view.pipeline,
    point: selection.point,
    region: selection.region,
    source: stage,
    frame: Math.max(0, measuredFrame),
    seconds,
    media: stage === "media" ? media?.id : undefined,
    clip: stage === "node" ? clip?.id : undefined,
    node: stage === "node" ? actualNode : undefined,
    scale: view.scale,
  };
  const latest = useRef({
    project,
    clip,
    frame,
    stage,
    media,
    bound,
    measuredFrame,
    actualNode,
    view,
    selection,
  });
  latest.current = {
    project,
    clip,
    frame,
    stage,
    media,
    bound,
    measuredFrame,
    actualNode,
    view,
    selection,
  };
  const saveSettings = (patch: ScopeSettings) =>
    submit?.([{ op: "scopeDisplay", patch }]);
  const stored = JSON.stringify(project.timeline.scopeDisplay ?? {});
  useEffect(() => {
    const settings: ScopeSettings = JSON.parse(stored);
    setView({ ...loadView(submit ? undefined : project.id), ...settings });
    setExp(settings.exposure ?? { mode: "off", threshold: 95 });
  }, [stored, project.id]);
  const update = <K extends keyof ViewState>(k: K, v: ViewState[K]) => {
    setView((s) => ({ ...s, [k]: v }));
    saveSettings({ [k]: v });
  };
  useEffect(() => {
    if (!submit)
      localStorage.setItem("cha-scopes-" + project.id, JSON.stringify(view));
  }, [project.id, view]);
  useEffect(() => () => job.current?.abort(), []);
  useEffect(() => {
    originalSamples.current = null;
    sampleImage.current = null;
    setPicture(null);
    setData(null);
    setStamp("");
    job.current?.abort();
    job.current = null;
    setBusy(false);
    setError("");
  }, [stage, media?.id, clip?.id, actualNode, project.id]);
  const ref = project.timeline.scopeReference;
  const old = useMemo(
    () =>
      ref && compare
        ? scopeAnalysis(
            referenceRGB(ref),
            ref.width,
            ref.height,
            3,
            selection.region,
            selection.point,
            view.scale,
          )
        : null,
    [ref, compare, view.scale, selection],
  );
  useEffect(() => {
    if (!live) return;
    let stop = false,
      timer: ReturnType<typeof setTimeout>;
    function tick() {
      if (stop) return;
      const a = latest.current;
      try {
        let img =
          a.stage === "node" &&
          (!a.clip ||
            a.frame < a.clip.start ||
            a.frame >= a.clip.start + a.clip.duration)
            ? null
            : captureSignal({
                stage: a.stage,
                clipId: a.bound?.id,
                nodeId: a.actualNode,
                project: a.project,
              });
        if (!img && a.stage === "media" && sourceEl.current) {
          const el = sourceEl.current;
          const video = el instanceof HTMLVideoElement ? el : null;
          if (video && Number.isFinite(video.duration)) {
            const time = Math.min(
              Math.max(0, a.measuredFrame / a.project.timeline.fps),
              Math.max(0, video.duration - 0.001),
            );
            if (
              Math.abs(video.currentTime - time) >
              0.5 / a.project.timeline.fps
            )
              video.currentTime = time;
          }
          const [sw, sh] = video
            ? [video.videoWidth, video.videoHeight]
            : [
                (el as HTMLImageElement).naturalWidth,
                (el as HTMLImageElement).naturalHeight,
              ];
          if (
            sw &&
            sh &&
            (!video || (video.readyState >= 2 && !video.seeking))
          ) {
            const c = document.createElement("canvas"),
              s = Math.min(1, 192 / Math.max(sw, sh));
            c.width = Math.max(1, Math.round(sw * s));
            c.height = Math.max(1, Math.round(sh * s));
            const ctx = c.getContext("2d", { willReadFrequently: true })!;
            ctx.drawImage(el, 0, 0, c.width, c.height);
            img = ctx.getImageData(0, 0, c.width, c.height);
          }
        }
        if (img) {
          sampleImage.current = img;
          originalSamples.current = null;
          const m = scopeAnalysis(
            img.data,
            img.width,
            img.height,
            4,
            a.selection.region,
            a.selection.point,
            a.view.scale,
          );
          setPicture(m);
          setStamp(
            "Прокси Viewer · 8 бит · " +
              (a.stage==="media"?sourceTimecode(a.measuredFrame,a.media,a.project.timeline):timecode(a.measuredFrame,a.project.timeline)),
          );
        } else {
          setPicture(null);
          setStamp("Для live-сигнала поместите курсор на клип");
        }
      } catch (e) {
        setError((e as Error).message);
      }
      timer = setTimeout(tick, 150);
    }
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [live, stage, media?.id, actualNode]);
  const measure = async (action: "read" | "freeze" | "clear") => {
    if (job.current) return;
    const ctl = new AbortController();
    job.current = ctl;
    setBusy(true);
    setError("");
    try {
      if (action === "read") {
        const result = await request<Measurement>("/measure", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: ctl.signal,
          body: JSON.stringify({ ...q, id: project.id, referencePixels: true }),
        });
        if (ctl.signal.aborted) return;
        if (result.pixels && result.picture) {
          const { width, height } = result.picture;
          const raw = unpackBase64RGB(result.pixels, result.pipeline);
          originalSamples.current = raw;
          sampleImage.current = displayImage(raw, width, height);
        } else {
          originalSamples.current = null;
          sampleImage.current = null;
        }
        setLive(false);
        setData(result);
        setPicture(result.picture);
        setStamp(
          (result.pipeline === "master10"
            ? "Оригиналы · мастер 10 бит · RGB48LE · "
            : "Оригиналы · доставка 8 бит · RGB24 · ") +
            result.timecode +
            " · r" +
            result.revision,
        );
      } else {
        await post("/scope/reference", {
          ...q,
          id: project.id,
          revision: project.revision,
          action,
        });
        setCompare(action === "freeze");
      }
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message);
    } finally {
      if (job.current === ctl) {
        job.current = null;
        setBusy(false);
      }
    }
  };
  const exposure = (
    mode: typeof exp.mode,
    threshold = exp.threshold,
    save = true,
  ) => {
    const x = { mode, threshold };
    setExp(x);
    setExposure(project.id, x);
    if (save) saveSettings({ exposure: x });
  };
  const opts = useMemo(
    () => ({
      unit: view.unit,
      scale: view.scale,
      targets: view.targets,
      zoom: view.zoom,
      skin: view.skin,
    }),
    [view.unit, view.scale, view.targets, view.zoom, view.skin],
  );
  const setMode = (i: number, m: PlotMode) =>
    update(
      "modes",
      view.modes.map((old, k) => (k === i ? m : old)),
    );
  return (
    <section
      className={"cha-scope-panel" + (docked ? " cha-scopes-docked" : "")}
      aria-label="Видеоприборы SDR"
    >
      {stage === "media" &&
        !bound &&
        media &&
        media.kind !== "audio" &&
        (media.kind === "image" ? (
          <img
            hidden
            alt=""
            ref={(el) => {
              sourceEl.current = el;
            }}
            src={previewUrl(project.id, media)}
          />
        ) : (
          <video
            hidden
            muted
            preload="auto"
            ref={(el) => {
              sourceEl.current = el;
            }}
            src={previewUrl(project.id, media)}
          />
        ))}
      <div className="cha-scope-bar">
        <select
          aria-label="Источник приборов"
          value={stage}
          onChange={(e) => setStage(e.target.value as typeof stage)}
        >
          <option value="program">Program</option>
          <option value="media">Исходник</option>
          <option value="node" disabled={!clip?.media}>
            Выход ноды
          </option>
        </select>
        {stage === "media" && (
          <select
            aria-label="Измеряемый исходник"
            value={media?.id ?? ""}
            onChange={(e) => setMedia(e.target.value)}
          >
            {project.media.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
        {stage === "node" && (
          <select
            aria-label="Измеряемая нода"
            value={actualNode}
            onChange={(e) => setNode(e.target.value)}
          >
            <option value="input">Вход графа</option>
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        )}
        <select
          aria-label="Раскладка приборов"
          value={view.layout}
          onChange={(e) =>
            update("layout", Number(e.target.value) as 1 | 2 | 4)
          }
        >
          {[1, 2, 4].map((k) => (
            <option key={k} value={k}>
              {k} {k === 1 ? "прибор" : "прибора"}
            </option>
          ))}
        </select>
        <button
          aria-label="Живое измерение"
          aria-pressed={live}
          onClick={() => setLive(!live)}
        >
          Live · прокси 8 бит
        </button>
        <button aria-expanded={probe} onClick={() => setProbe(!probe)}>
          Проба
        </button>
        <button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
          Настройки
        </button>
      </div>
      {advanced && (
        <div className="cha-scope-options">
          <label>
            Шкала
            <select
              value={view.unit}
              onChange={(e) =>
                update("unit", e.target.value as typeof view.unit)
              }
            >
              <option>IRE</option>
              <option value="code">Code</option>
            </select>
          </label>
          <label>
            Диапазон
            <select
              value={view.scale.range}
              onChange={(e) =>
                update("scale", {
                  ...view.scale,
                  range: e.target.value as Scale["range"],
                })
              }
            >
              <option value="video">Video</option>
              <option value="full">Full</option>
            </select>
          </label>
          <label>
            Разрядность шкалы
            <select
              value={view.scale.bits}
              onChange={(e) =>
                update("scale", {
                  ...view.scale,
                  bits: Number(e.target.value) as Scale["bits"],
                })
              }
            >
              {[8, 10, 12].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Мишени
            <select
              value={view.targets}
              onChange={(e) =>
                update("targets", Number(e.target.value) as 75 | 100)
              }
            >
              {[75, 100].map((x) => (
                <option key={x} value={x}>
                  {x}%
                </option>
              ))}
            </select>
          </label>
          <label>
            Вектороскоп
            <select
              value={view.zoom}
              onChange={(e) =>
                update("zoom", Number(e.target.value) as 1 | 2 | 4)
              }
            >
              {[1, 2, 4].map((x) => (
                <option key={x} value={x}>
                  ×{x}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={view.skin}
              onChange={(e) => update("skin", e.target.checked)}
            />
            Линия тона кожи
          </label>
          <label>
            Viewer
            <select
              aria-label="Индикация экспозиции"
              value={exp.mode}
              onChange={(e) => exposure(e.target.value as typeof exp.mode)}
            >
              <option value="off">Без индикации</option>
              <option value="zebra">Zebra</option>
              <option value="false-color">False Color</option>
            </select>
          </label>
          {exp.mode === "zebra" && (
            <ScrubField
              label="Порог Zebra"
              min={0}
              max={100}
              unit="IRE"
              value={exp.threshold}
              defaultValue={95}
              onPreview={(v) =>
                exposure(
                  "zebra",
                  v ?? project.timeline.scopeDisplay?.exposure?.threshold ?? 95,
                  false,
                )
              }
              onCommit={(v) => exposure("zebra", v)}
            />
          )}
          <label>
            Окно звука
            <select
              value={seconds}
              onChange={(e) => setSeconds(Number(e.target.value))}
            >
              {[1, 3, 10, 30].map((x) => (
                <option key={x} value={x}>
                  {x} с
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {view.layout === 1 && (
        <div className="cha-scope-fast">
          {(["wave", "parade", "vectors"] as const).map((m) => (
            <button
              key={m}
              aria-pressed={view.modes[0] === m}
              onClick={() => setMode(0, m)}
            >
              {plotNames[m]}
            </button>
          ))}
        </div>
      )}
      {picture && (
        <div className={"cha-scope-grid scope-layout-" + view.layout}>
          {view.modes.slice(0, view.layout).map((m, i) => (
            <div key={i} className="cha-scope-cell">
              <select
                aria-label={"Вид прибора " + (i + 1)}
                value={m}
                onChange={(e) => setMode(i, e.target.value as PlotMode)}
              >
                {Object.entries(plotNames).map(([v, n]) => (
                  <option value={v} key={v}>
                    {n}
                  </option>
                ))}
              </select>
              <ScopePlot picture={picture} mode={m} opts={opts} />
              {old && <ScopePlot picture={old} mode={m} opts={opts} />}
            </div>
          ))}
        </div>
      )}
      {probe && picture && (
        <ScopeProbe
          picture={picture}
          image={sampleImage}
          selection={selection}
          change={setSelection}
        />
      )}
      <small className="cha-scope-caption">
        {stamp} ·{" "}
        {stage === "node"
          ? actualNode
          : stage === "media"
            ? media?.name
            : "Program"}{" "}
        · SDR Rec.709 · {view.unit} · шкала {view.scale.range} {view.scale.bits}{" "}
        бит
        {old ? " · верх текущий / низ референс" : ""}
      </small>
      {picture && (
        <small>
          Y′ {picture.lumaMin.toFixed(1)}–{picture.lumaMax.toFixed(1)} IRE ·
          белый предел {(picture.clipping.yHigh * 100).toFixed(2)}%
        </small>
      )}
      <div className="cha-scope-bar">
        <select
          aria-label="Тракт измерения оригиналов"
          title="Тракт измерения и фиксации референса"
          disabled={busy}
          value={view.pipeline}
          onChange={(e) => update("pipeline", e.target.value as SignalPipeline)}
        >
          <option value="delivery8">Оригиналы · доставка 8 бит</option>
          <option value="master10">Оригиналы · мастер 10 бит</option>
        </select>
        <button disabled={busy} onClick={() => void measure("read")}>
          {busy ? "Измерение…" : "Измерить"}
        </button>
        <button disabled={busy} onClick={() => void measure("freeze")}>
          В референс
        </button>
        {ref && (
          <>
            <button aria-pressed={compare} onClick={() => setCompare(!compare)}>
              Сравнить
            </button>
            <button
              aria-label="Очистить референс"
              disabled={busy}
              onClick={() => void measure("clear")}
            >
              ×
            </button>
          </>
        )}
      </div>
      {ref && compare && (
        <div className="cha-reference">
          <ReferenceImage reference={ref} />
          <small>
            {ref.name} · {ref.timecode??timecode(ref.frame, fps)} · r{ref.revision} ·{" "}
            {ref.pipeline === "master10" ? "мастер 10 бит" : "доставка 8 бит"}
          </small>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
      {data?.sound && (
        <div className="cha-levels">
          <small>
            EBU R128 · {data.spanSeconds.toFixed(2)} с · {data.timecode}
          </small>
          {data.sound.channels.map((v, i) => (
            <div className="cha-meter" key={i}>
              <span>{"LR"[i]}</span>
              <meter min={-60} max={0} value={Math.max(-60, v ?? -60)} />
              <output>{db(v)} dBFS</output>
            </div>
          ))}
          <small>
            I {db(data.sound.integrated)} LUFS · M {db(data.sound.momentary)} ·
            S {db(data.sound.shortTerm)} · TP {db(data.sound.truePeak)} dBTP
          </small>
        </div>
      )}
    </section>
  );
}
