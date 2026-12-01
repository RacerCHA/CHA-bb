import { ClipActions, type ClipAction } from "./ClipActions";
import {durationTimecode} from "./timebase";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, DragEvent, PointerEvent } from "react";
import { endFrame, timecode } from "./model";
import type { Clip, Media, Operation, Project, Track } from "./model";
import { Action, Glyph, clamp, mediaFrames } from "./EditorControls";
import {
  trimLimits,
  trimOperation,
  type TrimMode,
  type Edge,
} from "./precision";
import {
  transitionWindow,
  transitionNames,
  validateTransitions,
  type TimelineTransition,
} from "./transitions";
import { thumbUrl } from "./urls";
export const dragType = "application/x-cha-edit-item";
type Payload = { kind: "media" | "clip"; id: string; offset?: number };
export function startDrag(e: DragEvent, payload: Payload) {
  e.dataTransfer.setData(dragType, JSON.stringify(payload));
  e.dataTransfer.effectAllowed = payload.kind === "clip" ? "move" : "copy";
}
export function fits(track: Track, media?: Media) {
  return media
    ? (track.kind === "video" && media.kind !== "audio") ||
        (track.kind === "audio" && media.hasAudio)
    : track.kind === "title";
}
export function emptyAt(
  clips: Clip[],
  track: string,
  start: number,
  duration: number,
  except?: string,
) {
  return !clips.some(
    (c) =>
      c.track === track &&
      c.id !== except &&
      start < c.start + c.duration &&
      start + duration > c.start,
  );
}
type Props = {
  staged: Project["timeline"];
  tool: TrimMode | null;
  chooseTool: (m: TrimMode | null) => void;
  inspect: ()=>void;
  onDraft: (delta: number, edge: Edge) => void;
  selectTransition: (id: string | null) => void;
  transitionId: string | null;
  project: Project;
  frame: number;
  playing: boolean;
  setFrame: (v: number) => void;
  clipId: string | null;
  trackId: string;
  group:string[];
  select: (clip: string | null, track: string, multi?:boolean) => void;
  busy: boolean;
  submit: (ops: Operation[]) => void;
  insert: (mediaId: string, track: string, frame: number) => void;
  message: (s: string) => void;
  split: () => void;
  remove: (ripple: boolean) => void;
  addTrack: (kind: Track["kind"]) => void;
  addTitle: () => void;
  mark: () => void;
  undo: () => void;
  redo: () => void;
};
type Trim = {
  separate:boolean;
  id: string;
  side: "left" | "right";
  x: number;
  delta: number;
  revision: number;
};
const ticks = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
const trackIcon = { video: "Video", audio: "AudioLines", title: "Type" };
export function EditorTimeline({
  group,
  staged,
  tool,
  chooseTool,inspect,
  onDraft,
  selectTransition,
  transitionId,
  project,
  frame,
  playing,
  setFrame,
  clipId,
  trackId,
  select,
  busy,
  submit,
  insert,
  message,
  split,
  remove,
  addTrack,
  addTitle,
  mark,
  undo,
  redo,
}: Props) {
  const t = project.timeline,
    total = useMemo(() => endFrame(t), [t]),
    selected = t.clips.find((c) => c.id === clipId);
  const mediaById = useMemo(
    () => new Map(project.media.map((m) => [m.id, m])),
    [project.media],
  );
  const scroll = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 900, left: 0 });
  const [rowHeight,setRowHeight]=useState(()=>{try{return clamp(Number(localStorage.getItem("cha-ve-track-height"))||48,36,84);}catch{return 48;}});
  const [context,setContext]=useState<{id:string;point:{x:number;y:number};edge:Edge}|null>(null);
  const contextClip=context && t.clips.find(c=>c.id===context.id);
  function clipAction(action:ClipAction){
    if(!contextClip||!context)return;
    if(action==="inspect")inspect();
    else if(action==="cut")split();
    else if(action==="remove")remove(false);
    else {chooseTool(action);onDraft(0,context.edge);}
  }
  const [scale,setScale]=useState(48);
  const initialScale=useRef(false);
  useLayoutEffect(()=>{
    const el=scroll.current;
    if(!el||initialScale.current||!total)return;
    initialScale.current=true;
    const available=el.clientWidth-(el.clientWidth<520?86:137);
    if(available>0)setScale(clamp(available/Math.max(5,total/t.fps+1),.05,256));
  },[total,t.fps]);
  const [snapping, setSnapping] = useState(true);
  const rulerOrigin = useRef<number | null>(null);
  const [trim, setTrim] = useState<Trim | null>(null);
  const [hover, setHover] = useState<{ track: string; frame: number } | null>(
    null,
  );
  const [menu, setMenu] = useState<"tracks" | "markers" | "delete" | null>(
    null,
  );
  const menuRoot = useRef<HTMLDivElement>(null);
  const precisionDrag = useRef<{
    id: string;
    mode: TrimMode;
    edge: Edge;
    x: number;
    revision: number;
    min: number;
    max: number;
  } | null>(null);
  const transitionDrag = useRef<{
    transition: TimelineTransition;
    side: Edge;
    x: number;
    revision: number;
  } | null>(null);
  const [stretch, setStretch] = useState<{
    id: string;
    duration: number;
  } | null>(null);
  const windows = useMemo(
    () =>
      (staged.transitions ?? []).map((tr) => ({
        tr,
        ...transitionWindow(staged, tr),
      })),
    [staged],
  );
  function startPrecision(e: PointerEvent<HTMLElement>, c: Clip) {
    if (!tool || busy || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.focus();
    select(c.id, c.track);
    const rect = e.currentTarget.getBoundingClientRect(),
      side = e.clientX < rect.left + rect.width / 2 ? "in" : "out";
    onDraft(0, side);
    try {
      const limits = trimLimits(
        t,
        project.media,
        trimOperation(tool, c.id, side, 0),
      );
      precisionDrag.current = {
        id: c.id,
        mode: tool,
        edge: side,
        x: e.clientX,
        revision: project.revision,
        ...limits,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (e) {
      message(e instanceof Error ? e.message : String(e));
    }
  }
  function movePrecision(e: PointerEvent<HTMLElement>, end: boolean) {
    const d = precisionDrag.current;
    if (!d) return;
    e.stopPropagation();
    const amount = clamp(Math.round((e.clientX - d.x) / px), d.min, d.max);
    if (end) {
      precisionDrag.current = null;
      if (d.revision === project.revision && amount && !busy)
        submit([trimOperation(d.mode, d.id, d.edge, amount)]);
      onDraft(0, d.edge);
    } else onDraft(amount, d.edge);
  }
  function resizeTransition(e: PointerEvent<HTMLElement>, end: boolean) {
    const d = transitionDrag.current;
    if (!d) return;
    e.stopPropagation();
    const tr = d.transition;
    const change =
      Math.round((e.clientX - d.x) / px) *
      (d.side === "in" ? -1 : 1) *
      (tr.alignment === "center" ? 2 : 1);
    const desired = Math.max(1, tr.duration + change);
    let valid = tr.duration,
      lo = 0,
      hi = Math.abs(desired - tr.duration);
    const sign = Math.sign(desired - tr.duration);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2),
        duration = tr.duration + sign * mid;
      try {
        validateTransitions(
          {
            ...t,
            transitions: (t.transitions ?? []).map((x) =>
              x.id === tr.id ? { ...tr, duration } : x,
            ),
          },
          project.media,
        );
        lo = mid;
      } catch {
        hi = mid - 1;
      }
    }
    valid += sign * lo;
    if (end) {
      transitionDrag.current = null;
      setStretch(null);
      if (valid !== tr.duration && d.revision === project.revision && !busy)
        submit([{ op: "transition", transition: { ...tr, duration: valid } }]);
    } else setStretch({ id: tr.id, duration: valid });
  }
  useEffect(() => {
    const click = (e: globalThis.PointerEvent) => {
      if (!menuRoot.current?.contains(e.target as Node)) setMenu(null);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", click);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", click);
      document.removeEventListener("keydown", esc);
    };
  }, []);
  useLayoutEffect(() => {
    if (!scroll.current) return;
    const ro = new ResizeObserver(([e]) =>
      setSize((v) => ({ ...v, width: e.contentRect.width })),
    );
    ro.observe(scroll.current);
    return () => ro.disconnect();
  }, []);
  const gutter = size.width < 520 ? 86 : 137;
  const px = scale / t.fps;
  const viewport = Math.max(180, size.width - gutter);
  const farPoint = Math.max(total, frame, ...t.markers.map((m) => m.frame));
  const bodyWidth = Math.max(
    viewport,
    Math.ceil(Math.max(10 * t.fps, farPoint + t.fps * 4) * px),
  );
  const visible = useMemo(() => {
    const byTrack = new Map<string, Clip[]>();
    const start = Math.max(0, (size.left - 100) / px),
      end = (size.left + viewport + 100) / px;
    for (const clip of staged.clips) {
      if (clip.start > end || clip.start + clip.duration < start) continue;
      const clips = byTrack.get(clip.track);
      if (clips) clips.push(clip);
      else byTrack.set(clip.track, [clip]);
    }
    return byTrack;
  }, [staged.clips, size.left, viewport, px]);
  const tick = ticks.find((v) => v * scale >= 82) ?? 3600;
  const first = Math.max(0, Math.floor(size.left / (scale * tick)) - 1);
  const labels = Array.from(
    { length: Math.ceil(viewport / (scale * tick)) + 4 },
    (_, i) => (i + first) * tick,
  );
  useEffect(() => {
    const el = scroll.current;
    if (!el || !playing) return;
    if (
      frame * px > el.scrollLeft + viewport - 12 ||
      frame * px < el.scrollLeft
    )
      el.scrollLeft = Math.max(0, frame * px - viewport * 0.15);
  }, [frame, px, viewport, playing]);
  function at(element: HTMLElement, clientX: number) {
    return Math.max(
      0,
      Math.round((clientX - element.getBoundingClientRect().left) / px),
    );
  }
  function snap(n: number, ignore?: string) {
    if (!snapping) return n;
    const points = [0,frame,...t.markers.flatMap(m=>m.end?[m.frame,m.end]:[m.frame]),...Object.values(t.sequenceRange??{})];
    for (const c of t.clips)
      if (c.id !== ignore) points.push(c.start, c.start + c.duration);
    let near = n,
      d = 6 / px;
    for (const point of points)
      if (Math.abs(n - point) < d) {
        near = point;
        d = Math.abs(n - point);
      }
    return near;
  }
  function drop(e: DragEvent<HTMLDivElement>, lane: Track) {
    e.preventDefault();
    setHover(null);
    let item: Payload;
    try {
      item = JSON.parse(e.dataTransfer.getData(dragType));
    } catch {
      return;
    }
    if (busy) return;
    if (lane.locked) {
      message("Дорожка заблокирована. Снимите замок для монтажа.");
      return;
    }
    const pos = snap(
      Math.max(0, at(e.currentTarget, e.clientX) - (item.offset || 0)),
      item.kind === "clip" ? item.id : undefined,
    );
    if (item.kind === "media") {
      insert(item.id, lane.id, pos);
      return;
    }
    const c = t.clips.find((x) => x.id === item.id);
    if (!c) return;
    if(group.length>1&&group.includes(c.id)){
      if(lane.id!==c.track){message("Группа перемещается по времени на своих дорожках.");return;}
      submit([{op:"groupEdit",ids:group,change:{kind:"move",delta:pos-c.start}}]);return;
    }
    if (
      !fits(
        lane,
        project.media.find((m) => m.id === c.media),
      )
    ) {
      message("Выберите дорожку соответствующего типа.");
      return;
    }
    if (!emptyAt(t.clips, lane.id, pos, c.duration, c.id)) {
      message(
        "Этот участок дорожки занят. Переместите клип на свободное место.",
      );
      return;
    }
    select(c.id, lane.id);
    setFrame(pos);
    if (c.track !== lane.id || c.start !== pos)
      submit([
        { op: "change", id: c.id, patch: { track: lane.id, start: pos } },
      ]);
  }
  function deltaFor(c: Clip, side: Trim["side"], delta: number) {
    const media = project.media.find((m) => m.id === c.media),
      bounded = media && media.kind !== "image";
    if (side === "left") {
      const previous = Math.max(
        0,
        ...t.clips
          .filter(
            (x) => x.id !== c.id && x.track === c.track && x.start < c.start,
          )
          .map((x) => x.start + x.duration),
      );
      return clamp(
        delta,
        Math.max(previous - c.start, bounded ? -c.source : -c.start),
        c.duration - 1,
      );
    }
    const after = Math.min(
      86400 * t.fps,
      ...t.clips
        .filter(
          (x) => x.id !== c.id && x.track === c.track && x.start > c.start,
        )
        .map((x) => x.start),
    );
    return clamp(
      delta,
      1 - c.duration,
      Math.min(
        after - c.start - c.duration,
        bounded ? mediaFrames(media, t.fps) - c.source - c.duration : Infinity,
      ),
    );
  }
  function trimStart(e: PointerEvent, c: Clip, side: Trim["side"]) {
    if (busy) return;
    e.preventDefault();
    e.stopPropagation();
    select(c.id, c.track);
    e.currentTarget.setPointerCapture(e.pointerId);
    setTrim({
      id: c.id,
      separate:e.altKey,
      side,
      x: e.clientX,
      delta: 0,
      revision: project.revision,
    });
  }
  function trimMove(e: PointerEvent, c: Clip, finish: boolean) {
    if (!trim || c.id !== trim.id) return;
    e.stopPropagation();
    const delta = deltaFor(c, trim.side, Math.round((e.clientX - trim.x) / px));
    if (!finish) {
      setTrim({ ...trim, delta });
      return;
    }
    setTrim(null);
    if (!delta || busy || trim.revision !== project.revision) return;
    if(trim.separate||c.syncPair){submit([{op:"edgeTrim",id:c.id,edge:trim.side==="left"?"in":"out",delta,linked:!trim.separate}]);return;}
    const left = trim.side === "left";
    const duration = c.duration + (left ? -delta : delta);
    const fadeIn = Math.min(c.fadeIn, duration);
    const patch: Partial<Clip> = {
      duration,
      fadeIn,
      fadeOut: Math.min(c.fadeOut, duration - fadeIn),
    };
    if (left) {
      patch.start = c.start + delta;
      patch.source = Math.max(0, c.source + delta);
    }
    submit([{ op: "change", id: c.id, patch }]);
  }
  const selectedLocked = t.tracks.find((x) => x.id === selected?.track)?.locked;
  const toggle = (v: typeof menu) => setMenu(menu === v ? null : v);
  const cue = (f: number) => {
    setFrame(f);
    if (scroll.current && (f * px < size.left || f * px > size.left + viewport))
      scroll.current.scrollLeft = Math.max(0, f * px - viewport * 0.2);
  };
  return (
    <section className="cha-timeline" aria-label="Монтажный таймлайн" style={{"--track-height":rowHeight+"px"} as CSSProperties}>
      {context && contextClip && <ClipActions anchor={context.point} name={mediaById.get(contextClip.media??"")?.name || contextClip.text || "Вложенная секвенция"}
        locked={busy || !!t.tracks.find(tr=>tr.id===contextClip.track)?.locked} close={()=>setContext(null)} choose={clipAction}/>}
      <div className="cha-sequence-bar" ref={menuRoot}>
        <span className="cha-sequence-name">
          <Glyph name="Layers3" size={16} />
          Таймлайн
        </span>
        <div className="cha-tool-group">
          <Action
            icon="Undo2"
            label="Отменить (⌘/Ctrl Z)"
            disabled={!project.canUndo || busy}
            onClick={undo}
          />
          <Action
            icon="Redo2"
            label="Повторить (⌘/Ctrl Shift Z)"
            disabled={!project.canRedo || busy}
            onClick={redo}
          />
        </div>
        <select
          className="cha-ve-tool-select"
          aria-label="Монтажный инструмент"
          value={tool ?? "pointer"}
          onChange={(e) =>
            chooseTool(
              e.target.value === "pointer"
                ? null
                : (e.target.value as TrimMode),
            )
          }
        >
          <option value="pointer">Выбор</option>
          <option value="roll">Roll · R</option>
          <option value="slip">Slip · Y</option>
          <option value="slide">Slide · U</option>
        </select>
        <div className="cha-tool-group">
          <Action
            icon="Scissors"
            label="Разрезать под курсором (S)"
            disabled={busy || !t.clips.length}
            onClick={split}
          />
          <div className="cha-menu-wrap">
            <Action
              icon="Trash2"
              label="Удаление клипа"
              disabled={!selected || selectedLocked || busy}
              onClick={() => toggle("delete")}
            />
            {menu === "delete" && (
              <div className="cha-menu">
                <button
                  onClick={() => {
                    setMenu(null);
                    remove(false);
                  }}
                >
                  Удалить клип
                </button>
                <button
                  onClick={() => {
                    setMenu(null);
                    remove(true);
                  }}
                >
                  Удалить со сдвигом
                </button>
              </div>
            )}
          </div>
          <Action
            icon="Magnet"
            label="Привязка к монтажным точкам"
            active={snapping}
            aria-pressed={snapping}
            onClick={() => setSnapping(!snapping)}
          />
        </div>
        <div className="cha-tool-group">
          <div className="cha-menu-wrap">
            <Action
              icon="ListPlus"
              label="Добавить дорожку"
              onClick={() => toggle("tracks")}
            />
            {menu === "tracks" && (
              <div className="cha-menu">
                {(["video", "audio", "title"] as const).map((k, i) => (
                  <button
                    key={k}
                    disabled={busy}
                    onClick={() => {
                      setMenu(null);
                      addTrack(k);
                    }}
                  >
                    <Glyph name={trackIcon[k]} />
                    {["Видеодорожка", "Аудиодорожка", "Дорожка титров"][i]}
                  </button>
                ))}
              </div>
            )}
          </div>
          <Action
            icon="Type"
            label="Добавить титр у курсора"
            disabled={busy}
            onClick={() => addTitle()}
          />
          <div className="cha-menu-wrap">
            <Action
              icon="Bookmark"
              label="Маркеры таймлайна"
              onClick={() => toggle("markers")}
            />
            {menu === "markers" && (
              <div className="cha-menu cha-marker-menu">
                <button
                  disabled={busy}
                  onClick={() => {
                    setMenu(null);
                    mark();
                  }}
                >
                  <Glyph name="Plus" />
                  Маркер у курсора
                </button>
                {t.markers.map((m) => (
                  <div key={m.id}>
                    <button
                      onClick={() => {
                        cue(m.frame);
                        setMenu(null);
                      }}
                    >
                      <span>{m.label}</span>
                      <small>{timecode(m.frame, t)}</small>
                    </button>
                    <Action
                      label={"Удалить маркер " + m.label}
                      icon="X"
                      disabled={busy}
                      onClick={() => submit([{ op: "removeMarker", id: m.id }])}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="cha-zoom">
          <label className="cha-track-height" title="Высота дорожек"><Glyph name="Rows3"/><select aria-label="Высота дорожек" value={rowHeight} onChange={e=>{
            const n=Number(e.target.value);setRowHeight(n);try{localStorage.setItem("cha-ve-track-height",String(n));}catch{}
          }}>{[36,48,64,84].map(n=><option key={n} value={n}>{n} px</option>)}</select></label>
          <Action
            icon="ZoomOut"
            label="Уменьшить масштаб"
            onClick={() => setScale(Math.max(0.05, scale / 1.6))}
          />
          <input
            type="range"
            min={-4.32}
            max={9}
            step={0.05}
            aria-label="Масштаб таймлайна"
            value={Math.log2(scale)}
            onChange={(e) => setScale(2 ** Number(e.target.value))}
          />
          <Action
            icon="ZoomIn"
            label="Увеличить масштаб"
            onClick={() => setScale(Math.min(512, scale * 1.6))}
          />
          <Action
            icon="Scan"
            label="Вместить весь монтаж"
            onClick={() => {
              setScale(
                clamp(
                  (viewport * t.fps) / Math.max(total + t.fps, 10 * t.fps),
                  0.05,
                  512,
                ),
              );
              if (scroll.current) scroll.current.scrollLeft = 0;
            }}
          />
        </div>
      </div>
      <div
        className="cha-seq-scroll"
        ref={scroll}
        onScroll={(e) => {
          const left = e.currentTarget.scrollLeft;
          setSize((s) => (s.left === left ? s : { ...s, left }));
        }}
      >
        <div
          className="cha-seq-inner"
          style={
            {
              width: gutter + bodyWidth,
              "--gutter": gutter + "px",
              "--grid-step": scale * tick + "px",
            } as CSSProperties
          }
        >
          <div className="cha-seq-row cha-ruler-row">
            <div className="cha-lane-label cha-time-label">
              {timecode(frame, t)}
            </div>
            <div
              className="cha-ruler"
              aria-label="Шкала времени"
              onPointerCancel={() => {
                if (rulerOrigin.current !== null) setFrame(rulerOrigin.current);
                rulerOrigin.current = null;
              }}
              onPointerUp={() => { rulerOrigin.current = null; }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                rulerOrigin.current = frame;
                e.currentTarget.setPointerCapture(e.pointerId);
                setFrame(at(e.currentTarget, e.clientX));
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  setFrame(at(e.currentTarget, e.clientX));
              }}
            >
              {labels.map((s) => (
                <span
                  className="cha-ruler-tick"
                  key={s}
                  style={{ left: s * scale }}
                >
                  {timecode(Math.round(s * t.fps), t).slice(t.timebase?.startFrame || s >= 3600 ? 0 : 3, -3)}
                </span>
              ))}
              {t.sequenceRange&&<span className="cha-seq-range" style={{left:(t.sequenceRange.in??0)*px,width:Math.max(2,((t.sequenceRange.out??total)-(t.sequenceRange.in??0))*px)}}/>}
              {t.markers.map((m) => (
                <button
                  type="button"
                  key={m.id}
                  className={"cha-pin"+(m.end?" is-range":"")}
                  title={m.label}
                  style={{ left: m.frame * px,...(m.end?{width:Math.max(10,(m.end-m.frame)*px)}:{}) }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => cue(m.frame)}
                  aria-label={m.label}
                >
                  <Glyph name="Bookmark" size={12} />
                </button>
              ))}
              <i className="cha-needle-head" style={{ left: frame * px }} />
            </div>
          </div>
          {[...t.tracks].reverse().map((lane) => (
            <div
              className={
                "cha-seq-row cha-track-kind-" +
                lane.kind +
                (lane.muted ? " is-muted" : "") +
                (lane.id === trackId ? " is-target" : "")
              }
              key={lane.id}
            >
              <div className="cha-lane-label">
                <button
                  type="button"
                  className="cha-track-name"
                  onClick={() => select(null, lane.id)}
                  title={lane.name}
                >
                  <Glyph name={trackIcon[lane.kind]} size={13} />
                  <span>{lane.name}</span>
                </button>
                <div>
                  {(["targeted","syncLock"] as const).map((key,i)=><button type="button" className="cha-lane-switch" key={key} aria-label={(i?"Sync-lock · ":"Выбор · ")+lane.name} title={i?"Участвовать в синхронном сдвиге":"Участвовать в монтаже диапазона"} aria-pressed={lane[key]!==false} disabled={busy} onClick={()=>submit([{op:"track",id:lane.id,patch:{[key]:lane[key]===false}}])}>{i?"S":"T"}</button>)}
                  <Action
                    icon={
                      lane.muted
                        ? lane.kind === "audio"
                          ? "VolumeX"
                          : "EyeOff"
                        : lane.kind === "audio"
                          ? "Volume2"
                          : "Eye"
                    }
                    label={
                      (lane.muted ? "Включить " : "Отключить ") + lane.name
                    }
                    active={lane.muted}
                    disabled={busy}
                    onClick={() =>
                      submit([
                        {
                          op: "track",
                          id: lane.id,
                          patch: { muted: !lane.muted },
                        },
                      ])
                    }
                  />
                  <Action
                    icon={lane.locked ? "LockKeyhole" : "LockKeyholeOpen"}
                    label={
                      (lane.locked ? "Разблокировать " : "Заблокировать ") +
                      lane.name
                    }
                    active={lane.locked}
                    disabled={busy}
                    onClick={() =>
                      submit([
                        {
                          op: "track",
                          id: lane.id,
                          patch: { locked: !lane.locked },
                        },
                      ])
                    }
                  />
                </div>
              </div>
              <div
                className={
                  "cha-lane" + (hover?.track === lane.id ? " is-over" : "")
                }
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes(dragType)) {
                    e.preventDefault();
                    setHover({
                      track: lane.id,
                      frame: at(e.currentTarget, e.clientX),
                    });
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null))
                    setHover(null);
                }}
                onDrop={(e) => drop(e, lane)}
                onClick={(e) => {
                  if (e.currentTarget === e.target) {
                    select(null, lane.id);
                    setFrame(at(e.currentTarget, e.clientX));
                  }
                }}
              >
                {(visible.get(lane.id) ?? []).map((c) => {
                  const media = c.media ? mediaById.get(c.media) : undefined;
                  const left =
                    trim?.id === c.id && trim.side === "left" ? trim.delta : 0;
                  const right =
                    trim?.id === c.id && trim.side === "right" ? trim.delta : 0;
                  const w = (c.duration - left + right) * px;
                  return (
                    <div
                      key={c.id}
                      className={
                        "cha-cut" + (c.id === clipId ? " is-chosen" : "")+(group.length>1&&group.includes(c.id)?" is-multi":"")
                      }
                      data-clip-id={c.id}
                      aria-pressed={clipId===c.id}
                      onDoubleClick={()=>{select(c.id,lane.id);inspect();}}
                      onContextMenu={e=>{e.preventDefault();e.stopPropagation();select(c.id,lane.id);
                        const b=e.currentTarget.getBoundingClientRect(),x=e.clientX || b.left+b.width/2,y=e.clientY||b.top;
                        setContext({id:c.id,point:{x,y},edge:x<b.left+b.width/2?"in":"out"});
                      }}
                      draggable={!tool && !lane.locked && !busy && !trim}
                      onPointerDown={(e) => startPrecision(e, c)}
                      onPointerMove={(e) => movePrecision(e, false)}
                      onPointerUp={(e) => movePrecision(e, true)}
                      onPointerCancel={() => {
                        precisionDrag.current = null;
                        onDraft(0, "in");
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={c.sequence ? (t.sequences?.others[c.sequence]?.name ?? "Секвенция") : media?.name || c.text}
                      title={
                        (media?.name || c.text) +
                        " • " +
                        timecode(c.start, t) +
                        " – " +
                        timecode(c.start + c.duration, t)
                      }
                      style={{
                        left: (c.start + left) * px,
                        width: Math.max(2, w),
                      }}
                      onDragStart={(e) => {
                        if(!group.includes(c.id)||group.length<2)select(c.id, lane.id);
                        startDrag(e, {
                          kind: "clip",
                          id: c.id,
                          offset: clamp(
                            at(e.currentTarget, e.clientX),
                            0,
                            c.duration - 1,
                          ),
                        });
                      }}
                      onDragEnd={() => setHover(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (tool) return;
                        select(c.id, lane.id,e.shiftKey||e.ctrlKey||e.metaKey);
                        setFrame(
                          c.start +
                            clamp(
                              at(e.currentTarget, e.clientX),
                              0,
                              c.duration - 1,
                            ),
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                          e.preventDefault();
                          e.stopPropagation();
                          const bounds = e.currentTarget.getBoundingClientRect();
                          select(c.id,lane.id);
                          setContext({id:c.id,point:{x:bounds.left+8,y:bounds.top+8},edge:"in"});
                          return;
                        }
                        if (e.key === "Enter") {
                          select(c.id, lane.id);
                          cue(c.start);
                        }
                      }}
                    >
                      {media?.kind === "audio" && w > 25 && (
                        <img
                          className="cha-audio-wave"
                          src={thumbUrl(project.id, media.id)}
                          alt=""
                          draggable={false}
                          style={{
                            left: -(c.source + left) * px,
                            width: mediaFrames(media, t.fps) * px,
                          }}
                        />
                      )}
                      {lane.kind === "video" && media && w > 54 && (
                        <img
                          className="cha-cut-thumb"
                          src={thumbUrl(project.id, media.id)}
                          alt=""
                          loading="lazy"
                          draggable={false}
                        />
                      )}
                      <span className="cha-cut-name">
                        {(c.linkGroup||c.syncPair) && (
                          <span
                            title="Связанные клипы"
                            aria-label="Связанные клипы"
                          >
                            ↔
                          </span>
                        )}
                        {lane.kind !== "video" && (
                          <Glyph name={trackIcon[lane.kind]} size={12} />
                        )}{" "}
                        {c.sequence ? (t.sequences?.others[c.sequence]?.name ?? "Секвенция") : media?.name || c.text}
                      </span>
                      {c.fadeIn > 0 && (
                        <i
                          className="cha-fade-in"
                          style={{ width: c.fadeIn * px }}
                        />
                      )}
                      {c.fadeOut > 0 && (
                        <i
                          className="cha-fade-out"
                          style={{ width: c.fadeOut * px }}
                        />
                      )}
                      {!tool &&
                        !lane.locked &&
                        (["left", "right"] as const).map((side) => (
                          <span
                            key={side}
                            role="presentation"
                            className={"cha-trim " + side}
                            onPointerDown={(e) => trimStart(e, c, side)}
                            onPointerMove={(e) => trimMove(e, c, false)}
                            onPointerUp={(e) => trimMove(e, c, true)}
                            onPointerCancel={() => setTrim(null)}
                            onClick={(e) => e.stopPropagation()}
                            draggable={false}
                          />
                        ))}
                    </div>
                  );
                })}
                {windows
                  .filter((w) => w.track === lane.id)
                  .map((w) => {
                    const tr = w.tr,
                      geom =
                        stretch?.id === tr.id
                          ? transitionWindow(t, {
                              ...tr,
                              duration: stretch.duration,
                            })
                          : w;
                    return (
                      <div
                        key={tr.id}
                        className={
                          "cha-ve-cut-transition" +
                          (tr.id === transitionId ? " chosen" : "")
                        }
                        style={{
                          left: geom.start * px,
                          width: Math.max(10, (geom.end - geom.start) * px),
                        }}
                      >
                        <button
                          type="button"
                          title={
                            transitionNames[tr.kind] +
                            " · " +
                            tr.duration +
                            " кадр."
                          }
                          aria-label={"Переход: " + transitionNames[tr.kind]}
                          onClick={(e) => {
                            e.stopPropagation();
                            setFrame(w.cut);
                            selectTransition(tr.id);
                          }}
                        >
                          {transitionNames[tr.kind]}
                        </button>
                        {!lane.locked &&
                          !busy &&
                          (["in", "out"] as const)
                            .filter(
                              (edge) =>
                                tr.alignment === "center" ||
                                (edge === "in"
                                  ? tr.alignment === "end"
                                  : tr.alignment === "start"),
                            )
                            .map((side) => (
                              <i
                                key={side}
                                className={side}
                                title="Изменить длину перехода"
                                onPointerDown={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  e.currentTarget.setPointerCapture(
                                    e.pointerId,
                                  );
                                  selectTransition(tr.id);
                                  transitionDrag.current = {
                                    transition: tr,
                                    side,
                                    x: e.clientX,
                                    revision: project.revision,
                                  };
                                }}
                                onPointerMove={(e) =>
                                  resizeTransition(e, false)
                                }
                                onPointerUp={(e) => resizeTransition(e, true)}
                                onPointerCancel={() => {
                                  transitionDrag.current = null;
                                  setStretch(null);
                                }}
                              />
                            ))}
                      </div>
                    );
                  })}
                {hover?.track === lane.id && (
                  <i
                    className="cha-drop-line"
                    style={{ left: hover.frame * px }}
                  />
                )}
                <i className="cha-playline" style={{ left: frame * px }} />
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="cha-seq-status">
        <span>
          {t.tracks.length} дор. <i /> {t.clips.length} клип.
        </span>
        <span>
          {tool ? {roll:"Roll · перенос стыка",slip:"Slip · сдвиг исходника",slide:"Slide · сдвиг клипа"}[tool] : selected ? mediaById.get(selected.media??"")?.name || selected.text || "Вложенная секвенция" : "Выбор"}
        </span><span>
          Длительность <b>{durationTimecode(total,t)}</b>
        </span>
      </div>
    </section>
  );
}
