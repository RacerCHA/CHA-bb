import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { contentRect, inverse, matrixAt, transformPoint } from "./geometry";
import { useInspectorGesture } from "./InspectorControl";
import type { Clip, Media } from "./model";
import type { GradeNode, GradeWindow } from "./grade-graph";
type Handle = "center" | "width" | "height" | "rotation" | "feather";
type XY = { x: number; y: number };
export function GradeWindowOverlay({
  clip,
  node,
  media,
  width,
  height,
}: {
  clip: Clip;
  node: GradeNode;
  media: Media;
  width: number;
  height: number;
}) {
  const svg = useRef<SVGSVGElement>(null),
    drag = useRef<{
      handle: Handle;
      window: GradeWindow;
      at: XY;
      last: GradeWindow | null;
    } | null>(null),
    gesture = useInspectorGesture();
  const [radius, size] = useState(5);
  useLayoutEffect(() => {
    if (!svg.current) return;
    const el = svg.current;
    const update = () => {
      size((4.5 * width) / Math.max(1, el.getBoundingClientRect().width));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  const preview = useRef(gesture.preview);
  preview.current = gesture.preview;
  useEffect(
    () => () => {
      if (drag.current) preview.current(null);
    },
    [node.id, clip.id],
  );
  const win = node.correction?.window;
  if (!win) return null;
  const rect = contentRect(clip, width, height, media),
    matrix = matrixAt(clip, width, height),
    inv = inverse(matrix),
    aspect = media.width / media.height;
  function chart(x: number, y: number, w = win!) {
    const a = (w.rotation * Math.PI) / 180,
      c = Math.cos(a),
      s = Math.sin(a),
      nx = (x * w.width * aspect) / 2,
      ny = (y * w.height) / 2;
    return transformPoint(matrix, {
      x: rect.x + (w.x + (nx * c - ny * s) / aspect) * rect.width,
      y: rect.y + (w.y + nx * s + ny * c) * rect.height,
    });
  }
  function source(e: PointerEvent) {
    const r = svg.current!.getBoundingClientRect(),
      q = transformPoint(inv, {
        x: ((e.clientX - r.left) * width) / r.width,
        y: ((e.clientY - r.top) * height) / r.height,
      });
    return { x: (q.x - rect.x) / rect.width, y: (q.y - rect.y) / rect.height };
  }
  function begin(e: PointerEvent<SVGElement>, handle: Handle) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    svg.current!.setPointerCapture(e.pointerId);
    drag.current = { handle, at: source(e), window: { ...win! }, last: null };
  }
  const limit = (n: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, n));
  function move(e: PointerEvent<SVGSVGElement>) {
    const d = drag.current;
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const q = source(e),
      w = d.window,
      next = { ...w },
      angle = (w.rotation * Math.PI) / 180,
      c = Math.cos(angle),
      s = Math.sin(angle),
      x = (q.x - w.x) * aspect,
      y = q.y - w.y;
    const px = (x * c + y * s) / aspect,
      py = y * c - x * s;
    if (d.handle === "center") {
      next.x = limit(w.x + q.x - d.at.x, -1, 2);
      next.y = limit(w.y + q.y - d.at.y, -1, 2);
    }
    if (d.handle === "width") next.width = limit(Math.abs(2 * px), 0.005, 3);
    if (d.handle === "height") next.height = limit(Math.abs(2 * py), 0.005, 3);
    if (d.handle === "rotation")
      next.rotation =
        (((Math.atan2(y, x) * 180) / Math.PI + 90 + 540) % 360) - 180;
    if (d.handle === "feather")
      next.feather = limit(1 - Math.abs(2 * px) / w.width, 0, 1);
    d.last = next;
    gesture.preview([
      {
        op: "grade",
        clip: clip.id,
        edit: {
          action: "set",
          id: node.id,
          patch: { correction: { window: next } },
        },
      },
    ]);
  }
  function finish(e: PointerEvent) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    e.stopPropagation();
    if (d.last)
      gesture.commit([
        {
          op: "grade",
          clip: clip.id,
          edit: {
            action: "set",
            id: node.id,
            patch: { correction: { window: d.last } },
          },
        },
      ]);
    else gesture.preview(null);
  }
  function contour(scale: number) {
    const points: XY[] =
      win!.shape === "rect"
        ? [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ].map(([x, y]) => chart(x * scale, y * scale))
        : Array.from({ length: 64 }, (_, i) =>
            chart(
              scale * Math.cos((i * Math.PI) / 32),
              scale * Math.sin((i * Math.PI) / 32),
            ),
          );
    return points.map((p) => p.x + "," + p.y).join(" ");
  }
  const handles: [Handle, XY, string][] = [
    ["center", chart(0, 0), "Центр окна"],
    ["width", chart(1, 0), "Ширина окна"],
    ["height", chart(0, 1), "Высота окна"],
    ["rotation", chart(0, -1.2), "Поворот окна"],
    ["feather", chart(-(1 - win.feather), 0), "Растушёвка окна"],
  ];
  return (
    <svg
      ref={svg}
      className="grade-window-overlay"
      viewBox={`0 0 ${width} ${height}`}
      aria-label="Окно выборочной коррекции"
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={() => {
        drag.current = null;
        gesture.preview(null);
      }}
    >
      <polygon points={contour(1)} vectorEffect="non-scaling-stroke" />
      <polygon
        className="inner"
        points={contour(1 - win.feather)}
        vectorEffect="non-scaling-stroke"
      />
      {handles.map(([h, p, label]) => (
        <circle
          key={h}
          aria-label={label + " в Viewer"}
          cx={p.x}
          cy={p.y}
          r={radius}
          onPointerDown={(e) => begin(e, h)}
        >
          <title>{label}</title>
        </circle>
      ))}
    </svg>
  );
}
