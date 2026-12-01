import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import type { Region, ScopePicture } from "./signal-analysis";
export type ProbePoint = { x: number; y: number };
export type ProbeSelection = { point: ProbePoint; region?: Region };
export function ScopeProbe({
  image,
  picture,
  selection,
  change,
}: {
  image: RefObject<ImageData | null>;
  picture: ScopePicture;
  selection: ProbeSelection;
  change: (v: ProbeSelection) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    start = useRef<ProbePoint | null>(null);
  const [drag, setDrag] = useState<Region | null>(null);
  const coordinate = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };
  const rect = (a: ProbePoint, b: ProbePoint) => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  });
  useEffect(() => {
    const c = canvas.current,
      d = image.current;
    if (!c || !d) return;
    c.width = d.width;
    c.height = d.height;
    const ctx = c.getContext("2d")!;
    ctx.putImageData(d, 0, 0);
    const box = drag ?? selection.region;
    if (box) {
      ctx.strokeStyle = "#85efcf";
      ctx.strokeRect(
        box.x * d.width + 0.5,
        box.y * d.height + 0.5,
        box.width * d.width,
        box.height * d.height,
      );
    }
    const x = selection.point.x * d.width,
      y = selection.point.y * d.height;
    ctx.strokeStyle = "#fff";
    ctx.beginPath();
    ctx.moveTo(x - 4, y);
    ctx.lineTo(x + 4, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.stroke();
  }, [image, picture, selection, drag]);
  return (
    <div className="cha-scope-probe">
      <canvas
        ref={canvas}
        aria-label="Щелчок — проба, перетаскивание — область"
        title="Щелчок — проба, перетаскивание — область"
        onPointerDown={(e) => {
          start.current = coordinate(e);
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (start.current) setDrag(rect(start.current, coordinate(e)));
        }}
        onPointerCancel={() => {
          start.current = null;
          setDrag(null);
        }}
        onPointerUp={(e) => {
          const a = start.current,
            b = coordinate(e);
          if (!a) return;
          start.current = null;
          setDrag(null);
          const box = rect(a, b);
          change(
            box.width > 0.015 && box.height > 0.015
              ? {
                  point: {
                    x: box.x + box.width / 2,
                    y: box.y + box.height / 2,
                  },
                  region: box,
                }
              : { ...selection, point: b },
          );
        }}
      />
      <small>
        {picture.point &&
          `RGB code ${picture.point.rgbCode.join(" / ")} · Y′ ${picture.point.yIRE.toFixed(picture.quantizationBits === 10 ? 2 : 1)} IRE · код ${picture.point.yCode}`}
      </small>
      <small>
        Область · среднее RGB code {picture.rgbCode.mean.join(" / ")} ·{" "}
        {picture.samples} проб
      </small>
      {selection.region && (
        <button onClick={() => change({ point: selection.point })}>
          Весь кадр
        </button>
      )}
    </div>
  );
}
