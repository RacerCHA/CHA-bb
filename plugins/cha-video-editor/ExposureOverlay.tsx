import { useEffect, useRef, useState } from "react";
import { captureSignal } from "./signal-capture";
export type Exposure = {
  mode: "off" | "zebra" | "false-color";
  threshold: number;
};
const defaults: Exposure = { mode: "off", threshold: 95 };
const previews = new Map<string, Exposure>();
export function getExposure(id: string): Exposure {
  return previews.get(id) ?? defaults;
}
export function setExposure(id: string, options: Exposure) {
  if (options.mode === "off") previews.delete(id);
  else previews.set(id, options);
  window.dispatchEvent(new Event("cha-exposure"));
}
const bands = [
  { min: 95, color: [255, 62, 71], label: "95–100" },
  { min: 80, color: [255, 194, 53], label: "80–95" },
  { min: 60, color: [237, 155, 185], label: "60–80" },
  { min: 40, color: [87, 183, 140], label: "40–60" },
  { min: 15, color: [97, 108, 131], label: "15–40" },
  { min: 5, color: [61, 113, 219], label: "5–15" },
  { min: 0, color: [101, 67, 149], label: "0–5" },
];
export function ExposureOverlay({
  project,
  saved,
}: {
  project: string;
  saved?: Exposure;
}) {
  const ref = useRef<HTMLCanvasElement>(null),
    [opt, setOpt] = useState(() => getExposure(project));
  useEffect(() => {
    const sync = () => setOpt(getExposure(project));
    sync();
    window.addEventListener("cha-exposure", sync);
    return () => window.removeEventListener("cha-exposure", sync);
  }, [project]);
  useEffect(() => {
    setExposure(project, saved ?? defaults);
    setOpt(saved ?? defaults);
  }, [project, saved?.mode, saved?.threshold]);
  useEffect(() => {
    if (opt.mode === "off") return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    function paint() {
      const c = ref.current;
      try {
        const p = captureSignal({ stage: "program" }, 384);
        if (c && p) {
          c.width = p.width;
          c.height = p.height;
          for (let i = 0; i < p.data.length; i += 4) {
            const a = p.data,
              y =
                (0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2]) / 2.55;
            if (opt.mode === "zebra") {
              const stripe =
                (Math.floor(i / 4 / p.width) + ((i / 4) % p.width)) % 8 < 4;
              a[i] = 255;
              a[i + 1] = 220;
              a[i + 2] = 25;
              a[i + 3] = y >= opt.threshold && stripe ? 218 : 0;
            } else {
              const rgb = bands.find((v) => y + 1e-9 >= v.min)!.color;
              a[i] = rgb[0];
              a[i + 1] = rgb[1];
              a[i + 2] = rgb[2];
            }
          }
          c.getContext("2d")!.putImageData(p, 0, 0);
        }
      } finally {
        if (!disposed) timer = setTimeout(paint, 130);
      }
    }
    paint();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [opt]);
  if (opt.mode === "off") return null;
  return (
    <>
      <canvas
        ref={ref}
        aria-label="Экспозиционная индикация Viewer"
        className="cha-exposure-layer"
      />
      {opt.mode === "false-color" && (
        <div className="cha-exposure-legend">
          <b>IRE</b>
          {bands.map((b) => (
            <span
              style={{ borderColor: "rgb(" + b.color.join(",") + ")" }}
              key={b.min}
            >
              {b.label}
            </span>
          ))}
        </div>
      )}
    </>
  );
}
