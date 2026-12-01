import { motionSnap, type SnapMode } from "./motion-spacing";
import type {
  SnapGuide,
  SpacingGuide,
} from "./vendor/openmotion/snapEngine.ts";
import { MotionPathOverlay } from "./MotionPathOverlay";
import { canvasBoxOperations } from "./vendor/openmotion/canvas-box.ts";
import { useEffect, useState, useRef, useSyncExternalStore } from "react";
import { useInspectorGesture } from "./InspectorControl";
import { geometryCSS, contentRect } from "./geometry.ts";
import { request } from "./client";
import { sequenceId } from "./sequences.ts";
import type { Project, Clip, Media, Operation } from "./model";
import type { MotionBox, MotionFrame } from "./motion-capture";
import type { MotionCommand } from "./motion-schema";
const selection = new Map<string, string>(),
  listeners = new Set<() => void>();
export function useMotionLayer(key: string) {
  const v = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => selection.get(key) ?? "",
  );
  return [
    v,
    (value: string) => {
      if (selection.get(key) !== value) {
        selection.set(key, value);
        listeners.forEach((fn) => fn());
      }
    },
  ] as const;
}
export const layerKey = (file: string, id: string) => file + "#" + id;
export function MotionOverlay({
  project,
  clip,
  frame,
}: {
  project: Project;
  clip: Clip;
  frame: number;
}) {
  const doc = clip.motion!,
    local = frame - clip.start + clip.source,
    [selected, select] = useMotionLayer(project.id + "/" + clip.id),
    gesture = useInspectorGesture();
  const [data, setData] = useState<MotionFrame>(),
    [offset, setOffset] = useState({ x: 0, y: 0 }),
    [error, setError] = useState(""),
    [snap, setSnap] = useState<SnapMode>("off"),
    [guides, setGuides] = useState<SnapGuide[]>([]),
    [spacing, setSpacing] = useState<SpacingGuide[]>([]);
  const drag = useRef<{
    x: number;
    y: number;
    dx: number;
    dy: number;
    scaleX: number;
    scaleY: number;
    box: MotionBox;
    version: number;
  } | null>(null);
  useEffect(() => {
    if (local < 0 || local >= doc.durationFrames) return;
    const abort = new AbortController();
    setData(undefined);
    setError("");
    const timer = setTimeout(
      () =>
        void request<MotionFrame>(
          "/motion-frame?" +
            new URLSearchParams({
              project: project.id,
              sequence: sequenceId(project.timeline),
              clip: clip.id,
              frame: String(local),
              revision: String(project.revision),
            }),
          { signal: abort.signal },
        ).then(
          (v) => {
            if (!abort.signal.aborted) setData(v);
          },
          (e) => {
            if (!abort.signal.aborted) setError(String(e.message ?? e));
          },
        ),
      100,
    );
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [project.id, project.revision, clip.id, local, doc.durationFrames]);
  if (local < clip.source || frame >= clip.start + clip.duration) return null;
  if (!data)
    return error ? (
      <small className="cha-motion-overlay-error">{error}</small>
    ) : null;
  const t = project.timeline,
    r = contentRect(clip, t.width, t.height, {
      width: doc.width,
      height: doc.height,
    } as Media);
  function stop(commit: boolean) {
    const d = drag.current;
    drag.current = null;
    setGuides([]);
    setSpacing([]);
    setOffset({ x: 0, y: 0 });
    if (!commit || !d || d.version !== doc.version || (!d.dx && !d.dy)) return;
    const cmds: MotionCommand[] = canvasBoxOperations({
      makeRelative: true,
      left: Math.round(d.box.left + d.dx),
      top: Math.round(d.box.top + d.dy),
    }).map((p) => ({
      kind: "style",
      file: d.box.file,
      layer: d.box.id,
      property: p.property,
      value: p.property === "position" ? "absolute" : p.value,
    }));

    gesture.commit(
      cmds.map(
        (command, i) =>
          ({
            op: "motion",
            action: "command",
            id: clip.id,
            baseVersion: doc.version + i,
            command,
          }) as Operation,
      ),
    );
  }
  return (
    <div
      className="cha-motion-overlay"
      style={geometryCSS(clip, t.width, t.height)}
    >
      <label className="cha-motion-snap">
        Привязка{" "}
        <select
          aria-label="Привязка слоёв Motion"
          value={snap}
          onChange={(e) => setSnap(e.target.value as SnapMode)}
        >
          <option value="off">Свободно</option>
          <option value="edges">Края и центры</option>
          <option value="grid">Сетка 32 px</option>
          <option value="both">Края и сетка</option>
        </select>
      </label>
      <svg
        viewBox={`0 0 ${doc.width} ${doc.height}`}
        preserveAspectRatio="none"
        aria-label="Слои Motion в Viewer"
        style={{
          position: "absolute",
          left: (r.x / t.width) * 100 + "%",
          top: (r.y / t.height) * 100 + "%",
          width: (r.width / t.width) * 100 + "%",
          height: (r.height / t.height) * 100 + "%",
        }}
      >
        {data.layers.map((b, i) => {
          const key = layerKey(b.file, b.id),
            active = key === selected;
          return (
            <rect
              data-motion-layer={key}
              key={key + i}
              x={b.x + (active ? offset.x : 0)}
              y={b.y + (active ? offset.y : 0)}
              width={b.w}
              height={b.h}
              fill="transparent"
              stroke={active ? "var(--ws-active)" : "transparent"}
              strokeWidth={1.8}
              vectorEffect="non-scaling-stroke"
              style={{
                pointerEvents: "all",
                cursor: b.locked ? "default" : "move",
              }}
              onPointerDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                select(key);
                gesture.focusEffect("motion:" + key);
                if (
                  b.locked ||
                  project.timeline.tracks.find((v) => v.id === clip.track)
                    ?.locked
                )
                  return;
                const svg = e.currentTarget.ownerSVGElement!,
                  m = svg.getScreenCTM();
                if (!m) return;
                const point = new DOMPoint(
                  e.clientX,
                  e.clientY,
                ).matrixTransform(m.inverse());
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = {
                  x: point.x,
                  y: point.y,
                  dx: 0,
                  dy: 0,
                  scaleX: 1,
                  scaleY: 1,
                  box: b,
                  version: doc.version,
                };
              }}
              onPointerMove={(e) => {
                const d = drag.current,
                  m = e.currentTarget.ownerSVGElement?.getScreenCTM();
                if (!d || !m) return;
                const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(
                  m.inverse(),
                );
                d.dx = p.x - d.x;
                d.dy = p.y - d.y;
                const result = motionSnap(
                  data,
                  d.box,
                  d.dx,
                  d.dy,
                  snap,
                  Math.hypot(m.a, m.b) || 1,
                  e.altKey,
                );
                d.dx = result.dx;
                d.dy = result.dy;
                setGuides(result.guides);
                setSpacing(result.spacingGuides);
                setOffset({ x: d.dx, y: d.dy });
              }}
              onPointerUp={() => stop(true)}
              onPointerCancel={() => stop(false)}
            />
          );
        })}
        {guides.map((g, i) => (
          <line
            key={i}
            pointerEvents="none"
            stroke="var(--ws-active)"
            vectorEffect="non-scaling-stroke"
            strokeDasharray="4 3"
            x1={g.axis === "x" ? g.position : 0}
            y1={g.axis === "y" ? g.position : 0}
            x2={g.axis === "x" ? g.position : doc.width}
            y2={g.axis === "y" ? g.position : doc.height}
          />
        ))}
        {spacing
          .filter((g) => g.size > 0)
          .slice(0, 12)
          .map((g, i) => {
            const horizontal = g.axis === "x",
              x = horizontal ? g.position : g.from,
              y = horizontal ? g.from : g.position;
            const w = horizontal ? g.size : g.to - g.from,
              h = horizontal ? g.to - g.from : g.size;
            return (
              <g
                key={i}
                pointerEvents="none"
                data-motion-gap={g.axis}
                aria-label={"Интервал " + Math.round(g.size) + " px"}
              >
                <rect
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  fill="var(--ws-active)" fillOpacity={0.12}
                  stroke="var(--ws-active)"
                  strokeDasharray="3 3"
                  vectorEffect="non-scaling-stroke"
                />
                <text
                  x={x + w / 2}
                  y={y + h / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fill="white"
                  stroke="#152426"
                  strokeWidth={3}
                  paintOrder="stroke"
                  fontSize={12}
                >
                  {Math.round(g.size)} px
                </text>
              </g>
            );
          })}
        {data.layers
          .filter((b) => layerKey(b.file, b.id) === selected)
          .map((b) => (
            <MotionPathOverlay
              key={b.file + "#" + b.id}
              box={b}
              save={(key) =>
                gesture.commit([
                  {
                    op: "motion",
                    action: "command",
                    id: clip.id,
                    baseVersion: doc.version,
                    command: { kind: "key", file: b.file, layer: b.id, key },
                  },
                ])
              }
            />
          ))}
      </svg>
    </div>
  );
}
