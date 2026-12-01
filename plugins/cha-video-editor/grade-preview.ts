import { evaluateClip, clipLookup, parseCube, type Cube } from "./finishing.ts";
import type { Clip, Timeline } from "./model.ts";
import { emptyGraph, clamp01, graphAtNode, type RGB } from "./grade-graph.ts";
import { applyCube, evaluatePlan, prepareGrade } from "./grade-pixels.ts";

export function legacyPixel(rgb: RGB, clip: Clip, lut?: Cube): RGB {
  let color = lut ? applyCube(lut, rgb) : rgb;
  color = color.map((c) =>
    clamp01((c - 0.5) * clip.contrast + 0.5 + clip.brightness),
  ) as RGB;
  const y = 0.213 * color[0] + 0.715 * color[1] + 0.072 * color[2];
  return color.map((c) => clamp01(y + (c - y) * clip.saturation)) as RGB;
}
export function renderGradeImage(
  data: ImageData,
  clip: Clip,
  timeline: Timeline,
  localFrame: number,
  nodeId?: string,
): ImageData {
  const g = clip.gradeGraph ?? emptyGraph(),
    graph = nodeId ? graphAtNode(g, nodeId) : g;
  const evaluated = evaluateClip(clip, localFrame),
    lookup = clipLookup(timeline, clip),
    lut = lookup ? parseCube(lookup.cube) : undefined;
  const plan = prepareGrade(graph, timeline.luts),
    out = new ImageData(data.width, data.height),
    a = data.data,
    b = out.data;
  for (let y = 0; y < data.height; y++)
    for (let x = 0; x < data.width; x++) {
      const i = 4 * (y * data.width + x),
        raw: RGB = [a[i] / 255, a[i + 1] / 255, a[i + 2] / 255];
      const v = graph.bypass
        ? raw
        : evaluatePlan(
            plan,
            legacyPixel(raw, evaluated, lut),
            (x + 0.5) / data.width,
            (y + 0.5) / data.height,
            data.width / data.height,
          );
      for (let c = 0; c < 3; c++) b[i + c] = 255 * v[c];
      b[i + 3] = a[i + 3];
    }
  return out;
}
export type GradeView = {
  selected?: string;
  windowEdit?: boolean;
  mode?: "after" | "before" | "split" | "matte";
};
const views = new Map<string, GradeView>(),
  listeners = new Set<() => void>(),
  none: GradeView = {};
export const readGradeView = (clip: string) => views.get(clip) ?? none;
export function setGradeView(clip: string, patch: GradeView) {
  views.set(clip, { ...readGradeView(clip), ...patch });
  for (const cb of listeners) cb();
}
export function watchGradeView(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const cleanFrames = new WeakMap<HTMLCanvasElement, HTMLCanvasElement>();
export function cleanGradeCanvas(display: HTMLCanvasElement) {
  return cleanFrames.get(display) ?? display;
}
export function saveCleanGradeCanvas(
  display: HTMLCanvasElement,
  save: boolean,
) {
  if (!save) {
    cleanFrames.delete(display);
    return;
  }
  let clean = cleanFrames.get(display);
  if (!clean) {
    clean = document.createElement("canvas");
    cleanFrames.set(display, clean);
  }
  if (clean.width !== display.width || clean.height !== display.height) {
    clean.width = display.width;
    clean.height = display.height;
  }
  const ctx = clean.getContext("2d", { colorSpace: "srgb" })!;
  ctx.clearRect(0, 0, clean.width, clean.height);
  ctx.drawImage(display, 0, 0);
}
