import { useState, type PointerEvent } from "react";
import type { MotionBox } from "./motion-capture";
import type { MotionKey } from "./motion-schema";

type Part = "point" | "in" | "out";
export function MotionPathOverlay({
  box,
  save,
}: {
  box: MotionBox;
  save: (key: MotionKey) => void;
}) {
  const [draft, setDraft] = useState<{
    index: number;
    part: Part;
    key: MotionKey;
  } | null>(null);
  if (!box.keys?.length) return null;
  const keys = box.keys.map((k, i) => (draft?.index === i ? draft.key : k));
  const x0 = box.x + box.w / 2 - box.offsetX,
    y0 = box.y + box.h / 2 - box.offsetY;
  const position = (k: MotionKey, p: Part) => ({
    x: x0 + k.x + (p === "in" ? (k.inX ?? 0) : p === "out" ? (k.outX ?? 0) : 0),
    y: y0 + k.y + (p === "in" ? (k.inY ?? 0) : p === "out" ? (k.outY ?? 0) : 0),
  });
  const coord = (k: MotionKey, p: Part) => {
    const v = position(k, p);
    return v.x + " " + v.y;
  };
  const path = keys
    .map((k, i) =>
      i
        ? "C " +
          coord(keys[i - 1], "out") +
          " " +
          coord(k, "in") +
          " " +
          coord(k, "point")
        : "M " + coord(k, "point"),
    )
    .join(" ");
  function move(e: PointerEvent<SVGCircleElement>) {
    if (!draft) return;
    const m = e.currentTarget.ownerSVGElement?.getScreenCTM();
    if (!m) return;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    const old = keys[draft.index],
      dx = Math.round(p.x - x0 - old.x),
      dy = Math.round(p.y - y0 - old.y);
    setDraft({
      ...draft,
      key:
        draft.part === "point"
          ? { ...old, x: Math.round(p.x - x0), y: Math.round(p.y - y0) }
          : draft.part === "in"
            ? { ...old, inX: dx, inY: dy }
            : { ...old, outX: dx, outY: dy },
    });
  }
  const handle = (k: MotionKey, i: number, part: Part) => {
    let p = position(k, part);
    const anchor = position(k, "point");
    if (part !== "point" && p.x === anchor.x && p.y === anchor.y) {
      const other = keys[part === "in" ? i - 1 : i + 1];
      if (!other) return null;
      const q = position(other, "point");
      p = {
        x: anchor.x + (q.x - anchor.x) / 3,
        y: anchor.y + (q.y - anchor.y) / 3,
      };
    }
    return (
      <g key={part}>
        {part !== "point" && (
          <line
            x1={anchor.x}
            y1={anchor.y}
            x2={p.x}
            y2={p.y}
            stroke="var(--ws-active)"
            strokeDasharray="2 2"
            vectorEffect="non-scaling-stroke"
          />
        )}
        <circle
          aria-label={part + " " + k.frame}
          data-motion-handle={part}
          cx={p.x}
          cy={p.y}
          r={part === "point" ? 5 : 3.5}
          fill={part === "point" ? "var(--ws-active)" : "#172438"}
          stroke={part === "point" ? "#172438" : "var(--ws-active)"}
          vectorEffect="non-scaling-stroke"
          style={{
            pointerEvents: box.locked ? "none" : "all",
            cursor: "crosshair",
          }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            setDraft({ index: i, part, key: { ...k } });
          }}
          onPointerMove={move}
          onPointerUp={() => {
            if (
              draft &&
              JSON.stringify(draft.key) !== JSON.stringify(box.keys[i])
            )
              save(draft.key);
            setDraft(null);
          }}
          onPointerCancel={() => setDraft(null)}
        />
      </g>
    );
  };
  return (
    <g>
      <path
        d={path}
        fill="none"
        stroke="var(--ws-active)"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
      {keys.map((k, i) => (
        <g key={k.frame}>
          {(["in", "out", "point"] as const).map((p) => handle(k, i, p))}
        </g>
      ))}
    </g>
  );
}
