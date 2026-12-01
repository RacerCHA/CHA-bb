import {
  useRef,
  useState,
  useLayoutEffect,
  type RefObject,
  type CSSProperties,
} from "react";
import { gradeRenderer } from "./grade-shader";
import { emptyGraph } from "./grade-graph";
import { saveCleanGradeCanvas, type GradeView } from "./grade-preview";
import type { Lookup } from "./finishing";
import type { Clip } from "./model";
const empty = emptyGraph(),
  noLooks: Lookup[] = [];
export function GradePicture({
  source,
  clip,
  legacy,
  luts = noLooks,
  style,
  width,
  height,
  view,
}: {
  source: RefObject<HTMLImageElement | HTMLVideoElement | null>;
  clip: Clip;
  legacy?: Lookup;
  luts?: Lookup[];
  style: CSSProperties;
  width: number;
  height: number;
  view: GradeView;
}) {
  const ref = useRef<HTMLCanvasElement>(null),
    live = useRef({ clip, view }),
    redraw = useRef<() => void>(() => {});
  const graph = clip.gradeGraph ?? empty;
  const [cpu, forceCPU] = useState(false);
  live.current = { clip, view };
  useLayoutEffect(() => {
    const el = source.current,
      c = ref.current;
    if (!el || !c) return;
    let renderer: ReturnType<typeof gradeRenderer>;
    try {
      renderer = gradeRenderer(c, graph, luts, legacy, cpu);
    } catch (error) {
      // A context restricted by driver limits may not fit the combined LUT atlas.
      // Recreate the DOM canvas before requesting its 2D context.
      if (cpu) throw error;
      c.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      forceCPU(true);
      return;
    }
    const video = el instanceof HTMLVideoElement ? el : null;
    const lose = (e: Event) => {
      e.preventDefault();
      forceCPU(true);
    };
    c.addEventListener("webglcontextlost", lose);
    let callback = 0;
    const draw = () => {
      if (video ? video.readyState < 2 : !(el as HTMLImageElement).naturalWidth)
        return;
      const compare =
        !!live.current.view.mode && live.current.view.mode !== "after";
      if (compare) renderer.draw(el, live.current.clip, { mode: "after" });
      saveCleanGradeCanvas(c, compare);
      renderer.draw(el, live.current.clip, live.current.view);
      c.dataset.sourceTime = video ? String(video.currentTime) : "still";
    };
    redraw.current = draw;
    const advance = () => {
      draw();
      if (video) callback = video.requestVideoFrameCallback(advance);
    };
    advance();
    for (const event of ["load", "seeked", "loadeddata"])
      el.addEventListener(event, draw);
    return () => {
      c.removeEventListener("webglcontextlost", lose);
      if (video) video.cancelVideoFrameCallback(callback);
      for (const event of ["load", "seeked", "loadeddata"])
        el.removeEventListener(event, draw);
      renderer.dispose();
      redraw.current = () => {};
    };
  }, [graph, source, luts, legacy, width, height, cpu]);
  useLayoutEffect(() => {
    redraw.current();
  }, [clip, view]);
  const ratio = Math.min(1, 960 / Math.max(width, height));
  return (
    <canvas
      key={cpu ? "cpu" : "gpu"}
      ref={ref}
      className="cha-monitor-source"
      data-signal-clip={clip.id}
      aria-label="Граф цветокоррекции"
      width={Math.max(1, Math.round(width * ratio))}
      height={Math.max(1, Math.round(height * ratio))}
      style={style}
    />
  );
}
