import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointer } from "react";
import type { Clip, Project, Operation } from "./model";
import { clamp, evaluateClip, type AnimParam } from "./finishing";
import {
  contentRect,
  cropRect,
  intersect,
  inverse,
  keyPatch,
  matrixAt,
  transformPoint,
  type Point,
  type Rect,
} from "./geometry";
import { useInspectorGesture } from "./InspectorControl";

export type ViewerTool = "transform" | "crop" | "text" | "off";
type Handle =
  | "move"
  | "rotate"
  | "anchor"
  | "nw"
  | "n"
  | "ne"
  | "e"
  | "se"
  | "s"
  | "sw"
  | "w";
const directions = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
const coord = (r: Rect, n: string): Point => ({
  x: r.x + r.width * (n.includes("w") ? 0 : n.includes("e") ? 1 : 0.5),
  y: r.y + r.height * (n.includes("n") ? 0 : n.includes("s") ? 1 : 0.5),
});
type Drag = {
  clip: Clip;
  pose: Clip;
  handle: Handle;
  start: Point;
  box: Rect;
  ops: Operation[];
  mode: ViewerTool;
  revision: number;
  frame: number;
};
export function visibleObjects(p: Project, f: number) {
  const t = p.timeline;
  return t.tracks
    .flatMap((tr) =>
      tr.muted || tr.kind === "audio"
        ? []
        : t.clips.filter(
            (c) =>
              c.track === tr.id && f >= c.start && f < c.start + c.duration,
          ),
    )
    .reverse();
}
export function TransformOverlay({
  project,
  frame,
  selected,
  select,
  tool,
  magnification,
  disabled,
}: {
  project: Project;
  frame: number;
  selected?: string | null;
  select?: (id: string, track: string) => void;
  tool: ViewerTool;
  magnification: number;
  disabled?: boolean;
}) {
  const svg = useRef<SVGSVGElement>(null),
    drag = useRef<Drag | null>(null);
  const [scale, setScale] = useState(1),
    [boundsVersion, setBoundsVersion] = useState(0);
  const gesture = useInspectorGesture(),
    preview = useRef(gesture.preview);
  preview.current = gesture.preview;
  const { width: w, height: h } = project.timeline,
    objects = visibleObjects(project, frame).filter(
      (c) => tool !== "text" || !c.media,
    );
  const raw = objects.find((c) => c.id === selected),
    pose = raw && evaluateClip(raw, frame - raw.start);
  const locked = (c: Clip) =>
    !!project.timeline.tracks.find((t) => t.id === c.track)?.locked;
  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      if (box.width) setScale(w / box.width);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const mo = new MutationObserver(() => setBoundsVersion((v) => v + 1));
    if (el.parentElement)
      mo.observe(el.parentElement, {
        attributes: true,
        subtree: true,
        attributeFilter: ["data-content-bounds"],
        childList: false,
      });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [w, h, tool, magnification]);
  function box(c: Clip): Rect {
    if (!c.media) {
      const el = svg.current?.parentElement?.querySelector<HTMLElement>(
        `[data-signal-clip="${CSS.escape(c.id)}"][data-content-bounds]`,
      );
      const parts = el?.dataset.contentBounds?.split(",").map(Number);
      if (parts?.length === 4 && parts.every(Number.isFinite))
        return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
    }
    return contentRect(
      c,
      w,
      h,
      project.media.find((m) => m.id === c.media),
    );
  }
  function point(
    e: ReactPointer<SVGSVGElement> | ReactPointer<SVGElement>,
  ): Point {
    const b = svg.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - b.left) * w) / b.width,
      y: ((e.clientY - b.top) * h) / b.height,
    };
  }
  const rect =
    pose &&
    (tool === "crop"
      ? cropRect(pose, w, h)
      : intersect(box(pose), cropRect(pose, w, h)));
  const matrix = pose && matrixAt(pose, w, h);
  function begin(e: ReactPointer<SVGElement>, handle: Handle, c: Clip) {
    if (disabled || locked(c) || e.button !== 0 || !svg.current) return;
    const p = evaluateClip(c, frame - c.start);
    drag.current = {
      clip: c,
      pose: p,
      handle,
      start: point(e),
      box:
        tool === "crop"
          ? cropRect(p, w, h)
          : intersect(box(p), cropRect(p, w, h)),
      ops: [],
      mode: tool,
      revision: project.revision,
      frame,
    };
    svg.current.setPointerCapture(e.pointerId);
    e.preventDefault();
    e.stopPropagation();
  }
  function pixelVisible(c: Clip, local: Point) {
    const media = project.media.find((m) => m.id === c.media);
    if (media && media.kind !== "image" && !media.alpha) return true;
    const layer = svg.current?.parentElement?.querySelector<
      HTMLImageElement | HTMLVideoElement | HTMLCanvasElement
    >(`[data-signal-clip="${CSS.escape(c.id)}"]`);
    if (!layer) return true;
    if (
      layer instanceof HTMLCanvasElement &&
      layer.dataset.titleReady !== "true"
    )
      return true;
    const size =
      layer instanceof HTMLImageElement
        ? [layer.naturalWidth, layer.naturalHeight]
        : layer instanceof HTMLVideoElement
          ? [layer.videoWidth, layer.videoHeight]
          : [layer.width, layer.height];
    if (!size[0] || !size[1]) return true;
    const r = contentRect(c, w, h, media),
      x = ((local.x - r.x) * size[0]) / r.width,
      y = ((local.y - r.y) * size[1]) / r.height;
    try {
      const probe = document.createElement("canvas");
      probe.width = probe.height = 1;
      const ctx = probe.getContext("2d", { willReadFrequently: true });
      if (!ctx) return true;
      ctx.drawImage(layer, x, y, 1, 1, 0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data[3] > 0;
    } catch {
      return true;
    }
  }
  function pick(e: ReactPointer<SVGSVGElement>) {
    if (e.button !== 0) return;
    const at = point(e);
    const hits = objects.filter((c) => {
      const p = evaluateClip(c, frame - c.start);
      if ((p.opacity ?? 1) <= 0) return false;
      const local = transformPoint(inverse(matrixAt(p, w, h)), at),
        r = intersect(box(p), cropRect(p, w, h));
      return (
        r.width > 0 &&
        r.height > 0 &&
        local.x >= r.x &&
        local.x <= r.x + r.width &&
        local.y >= r.y &&
        local.y <= r.y + r.height &&
        (tool === "text" || (c.id === selected && !c.media && !c.motion && !!c.text && !e.altKey) || pixelVisible(p, local))
      );
    });
    if (!hits.length) return;
    const i = hits.findIndex((c) => c.id === selected),
      c = e.altKey
        ? hits[(i + 1) % hits.length]
        : (e.metaKey || e.ctrlKey) && i >= 0
          ? hits[i]
          : hits[0];
    select?.(c.id, c.track);
    if (tool === "transform" || tool === "text") begin(e, "move", c);
  }
  function move(e: ReactPointer<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    if (d.revision !== project.revision || d.frame !== frame) {
      cancel();
      return;
    }
    const dst = point(e),
      p = d.pose,
      m = matrixAt(p, w, h),
      inv = inverse(m);
    const orig = transformPoint(inv, d.start),
      local = transformPoint(inv, dst),
      dx = dst.x - d.start.x,
      dy = dst.y - d.start.y;
    if (!d.ops.length && Math.hypot(dx, dy) < scale * 1.5) return;
    const values: Partial<Record<AnimParam, number>> = {};
    if (d.handle === "move") {
      values.translateX = (p.translateX ?? 0) + dx / w;
      values.translateY = (p.translateY ?? 0) + dy / h;
    } else if (d.handle === "rotate") {
      const center = transformPoint(m, {
        x: (0.5 + (p.anchorX ?? 0)) * w,
        y: (0.5 + (p.anchorY ?? 0)) * h,
      });
      const a =
        Math.atan2(dst.y - center.y, dst.x - center.x) -
        Math.atan2(d.start.y - center.y, d.start.x - center.x);
      const deg =
        (p.rotation ?? 0) +
        (Math.atan2(Math.sin(a), Math.cos(a)) * 180) / Math.PI;
      values.rotation = e.shiftKey ? Math.round(deg / 15) * 15 : deg;
    } else if (d.handle === "anchor") {
      values.anchorX = clamp((p.anchorX ?? 0) + (local.x - orig.x) / w, -2, 2);
      values.anchorY = clamp((p.anchorY ?? 0) + (local.y - orig.y) / h, -2, 2);
      const adjusted = matrixAt({ ...p, ...values }, w, h);
      values.translateX = (p.translateX ?? 0) + (m.e - adjusted.e) / w;
      values.translateY = (p.translateY ?? 0) + (m.f - adjusted.f) / h;
    } else if (d.mode === "crop") {
      const l = p.cropLeft ?? 0,
        r = p.cropRight ?? 0,
        t = p.cropTop ?? 0,
        b = p.cropBottom ?? 0;
      if (d.handle.includes("w"))
        values.cropLeft = clamp(
          l + (local.x - orig.x) / w,
          0,
          Math.max(0, 1 - r - 1 / w),
        );
      if (d.handle.includes("e"))
        values.cropRight = clamp(
          r - (local.x - orig.x) / w,
          0,
          Math.max(0, 1 - l - 1 / w),
        );
      if (d.handle.includes("n"))
        values.cropTop = clamp(
          t + (local.y - orig.y) / h,
          0,
          Math.max(0, 1 - b - 1 / h),
        );
      if (d.handle.includes("s"))
        values.cropBottom = clamp(
          b - (local.y - orig.y) / h,
          0,
          Math.max(0, 1 - t - 1 / h),
        );
    } else {
      const pin = {
        x: 2 * d.box.x + d.box.width - coord(d.box, d.handle).x,
        y: 2 * d.box.y + d.box.height - coord(d.box, d.handle).y,
      };
      const sx = p.zoomX ?? p.zoom ?? 1,
        sy = p.zoomY ?? p.zoom ?? 1,
        ux = orig.x - pin.x,
        uy = orig.y - pin.y;
      const x = d.handle.includes("e") || d.handle.includes("w"),
        y = d.handle.includes("n") || d.handle.includes("s");
      if ((p.zoomLinked !== false) !== e.shiftKey) {
        const k =
          ((x ? (local.x - pin.x) * ux : 0) +
            (y ? (local.y - pin.y) * uy : 0)) /
          Math.max(0.0001, (x ? ux * ux : 0) + (y ? uy * uy : 0));
        const ratio = clamp(
          k,
          Math.max(0.1 / sx, 0.1 / sy),
          Math.min(4 / sx, 4 / sy),
        );
        values.zoomX = sx * ratio;
        values.zoomY = sy * ratio;
      } else {
        if (x && Math.abs(ux) > 1e-6)
          values.zoomX = clamp((sx * (local.x - pin.x)) / ux, 0.1, 4);
        if (y && Math.abs(uy) > 1e-6)
          values.zoomY = clamp((sy * (local.y - pin.y)) / uy, 0.1, 4);
      }
      const a = transformPoint(m, pin),
        b = transformPoint(matrixAt({ ...p, ...values }, w, h), pin);
      values.translateX = (p.translateX ?? 0) + (a.x - b.x) / w;
      values.translateY = (p.translateY ?? 0) + (a.y - b.y) / h;
    }
    d.ops = [
      { op: "change", id: d.clip.id, patch: keyPatch(d.clip, frame, values) },
    ];
    gesture.preview(d.ops);
  }
  function cancel() {
    if (!drag.current) return;
    drag.current = null;
    preview.current(null);
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && drag.current) {
        e.stopPropagation();
        e.preventDefault();
        cancel();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  useEffect(() => {
    const d = drag.current;
    if (
      d &&
      (d.frame !== frame ||
        d.revision !== project.revision ||
        d.clip.id !== selected ||
        d.mode !== tool)
    )
      cancel();
  }, [frame, project.revision, selected, tool]);
  useEffect(() => () => cancel(), []);
  const position = (h: Handle) => transformPoint(matrix!, coord(rect!, h));
  const center =
    pose &&
    matrix &&
    transformPoint(matrix, {
      x: (0.5 + (pose.anchorX ?? 0)) * w,
      y: (0.5 + (pose.anchorY ?? 0)) * h,
    });
  const north = rect && matrix && position("n"),
    middle = rect && matrix && transformPoint(matrix, coord(rect, ""));
  const normal =
    north && middle
      ? { x: north.x - middle.x, y: north.y - middle.y }
      : { x: 0, y: -1 };
  const factor = (24 * scale) / Math.max(0.001, Math.hypot(normal.x, normal.y));
  let rot = north && {
    x: north.x + normal.x * factor,
    y: north.y + normal.y * factor,
  };
  if (
    rot &&
    north &&
    (rot.x < 6 * scale ||
      rot.x > w - 6 * scale ||
      rot.y < 6 * scale ||
      rot.y > h - 6 * scale)
  )
    rot = { x: north.x - normal.x * factor, y: north.y - normal.y * factor };
  const can = raw && !locked(raw) && !disabled,
    unit = scale * 4;
  if (tool === "off") return null;
  return (
    <svg
      ref={svg}
      className={
        "cha-transform-overlay " +
        (tool === "crop" ? "is-crop" : tool === "text" ? "is-text" : "")
      }
      viewBox={`0 0 ${w} ${h}`}
      data-bounds-version={boundsVersion}
      aria-label="Рамка объекта"
      onPointerDown={pick}
      onPointerMove={move}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (
          d?.ops.length &&
          d.revision === project.revision &&
          d.frame === frame
        )
          gesture.commit(d.ops);
        if (svg.current?.hasPointerCapture(e.pointerId))
          svg.current.releasePointerCapture(e.pointerId);
      }}
      onLostPointerCapture={cancel}
      onPointerCancel={cancel}
    >
      {raw && rect && matrix && center && north && rot && (
        <g className={can ? "" : "is-locked"}>
          <polygon
            points={["nw", "ne", "se", "sw"]
              .map((n) => {
                const p = position(n as Handle);
                return [p.x, p.y].join(",");
              })
              .join(" ")}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
          {can &&
            tool !== "text" &&
            directions.map((n) => {
              const p = position(n);
              return (
                <rect
                  key={n}
                  data-handle={n}
                  x={clamp(p.x, unit, w - unit) - unit}
                  y={clamp(p.y, unit, h - unit) - unit}
                  width={2 * unit}
                  height={2 * unit}
                  vectorEffect="non-scaling-stroke"
                  style={{
                    cursor: n + "-resize",
                    opacity:
                      p.x < -unit ||
                      p.x > w + unit ||
                      p.y < -unit ||
                      p.y > h + unit
                        ? 0
                        : 1,
                    pointerEvents:
                      p.x < -unit ||
                      p.x > w + unit ||
                      p.y < -unit ||
                      p.y > h + unit
                        ? "none"
                        : "auto",
                  }}
                  onPointerDown={(e) => {
                    if (!e.altKey) begin(e, n, raw);
                  }}
                />
              );
            })}
          {can && tool === "transform" && (
            <>
              <line
                x1={north.x}
                y1={north.y}
                x2={rot.x}
                y2={rot.y}
                vectorEffect="non-scaling-stroke"
              />
              <circle
                data-handle="rotate"
                cx={rot.x}
                cy={rot.y}
                r={unit * 1.15}
                vectorEffect="non-scaling-stroke"
                style={{ cursor: "grab" }}
                onPointerDown={(e) => begin(e, "rotate", raw)}
              />
              <g
                data-handle="anchor"
                style={{ cursor: "crosshair" }}
                onPointerDown={(e) => {
                  if (!e.altKey) begin(e, "anchor", raw);
                }}
              >
                <circle
                  cx={center.x}
                  cy={center.y}
                  r={unit * 1.6}
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={`M${center.x - unit} ${center.y}h${2 * unit}M${center.x} ${center.y - unit}v${2 * unit}`}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            </>
          )}
        </g>
      )}
    </svg>
  );
}
