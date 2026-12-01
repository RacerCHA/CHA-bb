import {ScrubField} from "./InspectorControl";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Media, Operation, Project } from "./model";
import { timecode } from "./model";
import { previewUrl } from "./urls";
import { cameraFrame } from "./camera-time";
import { post } from "./client";
import type { SyncMatch } from "./editorial-model";
import "./editorial.css";

type Commit = (ops: Operation[]) => Promise<void>;
export function useCameraRecorder(
  edit: Commit,
  busy: boolean,
  report: (v: string) => void,
) {
  const queue = useRef<Operation[]>([]),
    writing = useRef(false);
  const [tick, signal] = useState(0);
  useEffect(() => {
    if (writing.current || busy || !queue.current.length) return;
    writing.current = true;
    const batch = queue.current.splice(0);
    void edit(batch)
      .catch((e) => {
        report(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        writing.current = false;
        signal((n) => n + 1);
      });
  }, [edit, busy, report, tick]);
  return useCallback((frame: number, media: string) => {
    const last = queue.current.at(-1);
    if (last?.op === "multicamCut" && last.frame === frame) last.media = media;
    else queue.current.push({ op: "multicamCut", frame, media });
    signal((n) => n + 1);
  }, []);
}

function Angle({
  m,
  project,
  frame,
  playing,
  active,
  index,
  onClick,
}: {
  m: Media;
  project: Project;
  frame: number;
  playing: boolean;
  active: boolean;
  index: number;
  onClick: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null),
    fps = project.timeline.fps;
  const t = cameraFrame(project.timeline, m.id, frame) / fps,
    available = t >= 0 && t < m.seconds;
  const sync = () => {
    const el = video.current;
    if (!el) return;
    if (!available) {
      el.pause();
      return;
    }
    if (!el.readyState) return;
    const drift = t - el.currentTime;
    if (Math.abs(drift) > (playing ? 0.12 : 0.0008)) el.currentTime = t;
    el.playbackRate = playing ? Math.max(0.95, Math.min(1.05, 1 + drift)) : 1;
    if (playing) {
      if (el.paused) void el.play().catch(() => {});
    } else el.pause();
  };
  useLayoutEffect(sync, [t, available, playing]);
  return (
    <button
      className={"mc-angle" + (active ? " mc-active" : "")}
      type="button"
      disabled={!available}
      aria-pressed={active}
      aria-label={"Камера " + (index + 1) + " · " + m.name}
      onClick={onClick}
    >
      <video
        ref={video}
        src={previewUrl(project.id, m)}
        muted
        playsInline
        preload="auto"
        onLoadedMetadata={sync}
        style={{ visibility: available ? "visible" : "hidden" }}
      />
      <span>
        {index + 1} · {m.name}
      </span>
    </button>
  );
}
export function MulticamPanel({
  project,
  frame,
  playing,
  source,
  sourceFrame,
  busy,
  edit,
  cut,
  openFiles,
  onProgram,
  onPlayback,
}: {
  project: Project;
  frame: number;
  playing: boolean;
  source?: Media;
  sourceFrame?: number;
  busy: boolean;
  edit: Commit;
  cut: (frame: number, media: string) => void;
  openFiles: () => void;
  onProgram: () => void;
  onPlayback: () => void;
}) {
  const t = project.timeline,
    cfg = t.multicam,
    cameras = project.media.filter((m) => m.kind === "video"),
    audio = project.media.filter((m) => m.hasAudio);
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState(""),
    [first, setFirst] = useState(""),
    [selected, setSelected] = useState(""),
    [offset, setOffset] = useState("0"),
    [error, setError] = useState(""),
    [syncing, setSyncing] = useState(false),
    [matches, setMatches] = useState<SyncMatch[]>([]);
  const master = cfg?.master || choice || audio[0]?.id,
    initial = first || cameras[0]?.id;
  const target =
    cameras.find((m) => m.id === selected) ??
    cameras.find((m) => m.id === source?.id) ??
    cameras[0];
  const anchor = target ? t.cameras?.[target.id] : undefined;
  const signed = anchor ? anchor.timeline - anchor.source : 0;
  useEffect(() => {
    setOffset(String(signed));
  }, [target?.id, signed]);
  const current = t.clips.find(
    (c) =>
      c.track === cfg?.videoTrack &&
      c.start <= frame &&
      frame < c.start + c.duration,
  );
  const active = cfg ? current?.media : initial;
  const playCut = (i: number) => {
    const m = cameras[i];
    if (!m) return;
    setSelected(m.id);
    if (!cfg) {
      setFirst(m.id);
      return;
    }
    const src = cameraFrame(t, m.id, frame);
    if (src < 0 || src >= Math.ceil(m.seconds * t.fps)) return;
    setError("");
    onProgram();
    if (current?.media !== m.id || playing) cut(frame, m.id);
  };
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef(playCut);
  latest.current = playCut;
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const workspace = panel.current?.closest(".cha-editor");
      if (
        e.target instanceof Node &&
        workspace &&
        !workspace.contains(e.target)
      )
        return;
      if (e.key === "Escape") {
        setExpanded(false);
        return;
      }
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.repeat ||
        (e.target instanceof Element &&
          (e.target.closest(
            "input,textarea,select,[contenteditable=true],.cha-chat",
          ) ||
            (e.target.closest("[role=dialog]") &&
              !e.target.closest(".mc-stage"))))
      )
        return;
      const key = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
      if (!key) return;
      e.preventDefault();
      latest.current(Number(key[1]) - 1);
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, []);
  const commit = async (ops: Operation[]) => {
    setError("");
    try {
      await edit(ops);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  async function align() {
    if (!master) return;
    setSyncing(true);
    setMatches([]);
    setError("");
    try {
      const angles = cameras
        .filter((m) => m.hasAudio && m.id !== master)
        .map((m) => m.id);
      const result = await post<{ matches: SyncMatch[] }>("/multicam/sync", {
        id: project.id,
        master,
        angles,
      });
      setMatches(result.matches);
      const good = result.matches.filter((s) => s.matched);
      if (good.length)
        await edit(
          good.map((s) => ({
            op: "sync",
            media: s.media,
            source: s.source,
            timeline: s.timeline,
            confidence: s.confidence,
            method: "audio",
          })),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncing(false);
    }
  }
  const before = t.clips.find(
    (c) =>
      c.track === cfg?.videoTrack &&
      current &&
      c.start + c.duration === current.start,
  );
  return (
    <div className="ve-multicam" ref={panel}>
      {!cameras.length ? (
        <button onClick={openFiles}>Импортировать камеры</button>
      ) : (
        <>
          <label>
            Мастер звука
            <select
              disabled={!!cfg || busy}
              value={master ?? ""}
              onChange={(e) => {
                setChoice(e.target.value);
                setMatches([]);
              }}
            >
              {audio.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <button type="button" onClick={() => setExpanded(true)}>
            Развернуть камеры
          </button>
          <div
            className={expanded ? "mc-stage mc-expanded" : "mc-stage"}
            role={expanded ? "dialog" : undefined}
            aria-modal={expanded ? true : undefined}
            aria-label="Сетка камер"
          >
            {expanded && (
              <div className="mc-stage-controls">
                <b>Ракурсы</b>
                <small>{timecode(frame, t)}</small>
                <button disabled={!cfg} onClick={onPlayback}>
                  {playing ? "Пауза" : "Воспроизвести"}
                </button>
                <button onClick={() => setExpanded(false)}>
                  Свернуть камеры
                </button>
              </div>
            )}
            <div className="mc-camera-grid">
              {cameras.map((m, i) => (
                <Angle
                  key={m.id}
                  m={m}
                  project={project}
                  frame={frame}
                  playing={playing}
                  active={active === m.id}
                  index={i}
                  onClick={() => playCut(i)}
                />
              ))}
            </div>
          </div>
          {!cfg && (
            <button
              disabled={!master || !initial || busy}
              onClick={() => {
                onProgram();
                void commit([
                  {
                    op: "multicamStart",
                    master,
                    first: initial,
                    start: frame,
                    videoTrack: crypto.randomUUID(),
                    audioTrack: crypto.randomUUID(),
                  },
                ]);
              }}
            >
              Создать группу с текущего кадра
            </button>
          )}
          {cfg && (
            <small>Смена ракурса · клавиши 1–9 или щелчок по камере</small>
          )}
          <button
            disabled={
              syncing ||
              busy ||
              !master ||
              !cameras.some((m) => m.hasAudio && m.id !== master)
            }
            onClick={() => void align()}
          >
            {syncing ? "Сопоставление звука…" : "Синхронизировать по звуку"}
          </button>
          {matches.map((s) => (
            <small key={s.media}>
              {cameras.find((m) => m.id === s.media)?.name} ·{" "}
              {s.matched ? "совпадение" : "проверьте вручную"}{" "}
              {Math.round(s.confidence * 100)}% · {s.offset} кадр.
            </small>
          ))}
          {target && (
            <details>
              <summary>Ручная синхронизация</summary>
              <label>
                Камера
                <select
                  value={target.id}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {cameras.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <ScrubField label="Начало на таймлайне" unit="кадр" value={Number(offset)} min={-5184000} max={5184000} defaultValue={0} disabled={busy} onPreview={()=>{}} onCommit={v=>setOffset(String(v))}/>
              <button
                disabled={
                  busy || !offset.trim() || !Number.isInteger(Number(offset))
                }
                onClick={() =>
                  void commit([
                    {
                      op: "sync",
                      media: target.id,
                      source: Math.max(0, -Number(offset)),
                      timeline: Math.max(0, Number(offset)),
                      method: "manual",
                    },
                  ])
                }
              >
                Применить смещение
              </button>
              {source?.id === target.id && sourceFrame !== undefined && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void commit([
                      {
                        op: "sync",
                        media: target.id,
                        source: sourceFrame,
                        timeline: frame,
                        method: "manual",
                      },
                    ])
                  }
                >
                  Совместить кадр исходника с курсором
                </button>
              )}
              {anchor && (
                <small>
                  {anchor.method === "audio"
                    ? "По звуку · " +
                      Math.round(100 * (anchor.confidence ?? 0)) +
                      "%"
                    : "Вручную"}{" "}
                  · {signed} кадр.
                </small>
              )}
            </details>
          )}
          {cfg && current && before && (
            <label>
              Стык {timecode(current.start, t)}
              <button
                disabled={busy || playing || frame === current.start}
                onClick={() =>
                  void commit([{ op: "multicamRetime", id: current.id, frame }])
                }
              >
                Сдвинуть начало плана к курсору
              </button>
            </label>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
