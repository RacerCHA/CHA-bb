import type { CSSProperties } from "react";
import type { Clip, Media } from "./model.ts";
import {
  atFrame,
  parameters,
  type AnimParam,
  type Curves,
} from "./finishing.ts";

export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };
export type Matrix = {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
};
export const geometryParameters = [
  "translateX",
  "translateY",
  "zoomX",
  "zoomY",
  "rotation",
  "anchorX",
  "anchorY",
] as const;
export const cropParameters = [
  "cropLeft",
  "cropTop",
  "cropRight",
  "cropBottom",
] as const;

// All coordinates are project pixels, before viewer fit or magnification.
// Position and pivot offsets use the project center as origin; +X right, +Y down.
export function matrixAt(c: Clip, width: number, height: number): Matrix {
  const angle = ((c.rotation ?? 0) * Math.PI) / 180;
  const sx = (c.zoomX ?? c.zoom ?? 1) * (c.flipX ? -1 : 1);
  const sy = (c.zoomY ?? c.zoom ?? 1) * (c.flipY ? -1 : 1);
  const a = Math.cos(angle) * sx,
    b = Math.sin(angle) * sx,
    m = -Math.sin(angle) * sy,
    d = Math.cos(angle) * sy;
  const x = (0.5 + (c.anchorX ?? 0)) * width,
    y = (0.5 + (c.anchorY ?? 0)) * height;
  return {
    a,
    b,
    c: m,
    d,
    e: (c.translateX ?? 0) * width + x - a * x - m * y,
    f: (c.translateY ?? 0) * height + y - b * x - d * y,
  };
}
export function transformPoint(m: Matrix, p: Point): Point {
  return { x: m.a * p.x + m.c * p.y + m.e, y: m.b * p.x + m.d * p.y + m.f };
}
export function inverse(m: Matrix): Matrix {
  const det = m.a * m.d - m.b * m.c;
  return {
    a: m.d / det,
    b: -m.b / det,
    c: -m.c / det,
    d: m.a / det,
    e: (m.c * m.f - m.d * m.e) / det,
    f: (m.b * m.e - m.a * m.f) / det,
  };
}
export function geometryCSS(
  c: Clip,
  width: number,
  height: number,
): CSSProperties {
  const m = matrixAt(c, width, height);
  return {
    transformOrigin: "0 0",
    transform: `translate(${(100 * m.e) / width}%,${(100 * m.f) / height}%) matrix(${m.a},${m.b},${m.c},${m.d},0,0)`,
    clipPath: cropParameters.some((p) => c[p])
      ? `inset(${(c.cropTop ?? 0) * 100}% ${(c.cropRight ?? 0) * 100}% ${(c.cropBottom ?? 0) * 100}% ${(c.cropLeft ?? 0) * 100}%)`
      : undefined,
  };
}
export function cropRect(c: Clip, width: number, height: number): Rect {
  return {
    x: (c.cropLeft ?? 0) * width,
    y: (c.cropTop ?? 0) * height,
    width: Math.max(0, 1 - (c.cropLeft ?? 0) - (c.cropRight ?? 0)) * width,
    height: Math.max(0, 1 - (c.cropTop ?? 0) - (c.cropBottom ?? 0)) * height,
  };
}
export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  };
}
export function contentRect(
  c: Clip,
  w: number,
  h: number,
  asset?: Media,
): Rect {
  if (!asset || !asset.width || !asset.height)
    return { x: 0, y: 0, width: w, height: h };
  const scale = (c.fit === "cover" ? Math.max : Math.min)(
      w / asset.width,
      h / asset.height,
    ),
    width = asset.width * scale,
    height = asset.height * scale;
  return {
    x: ((w - width) * (1 + c.panX)) / 2,
    y: ((h - height) * (1 + c.panY)) / 2,
    width,
    height,
  };
}
export function effectiveKeys(clip: Clip, param: AnimParam) {
  return (
    clip.curves?.[param] ??
    ((param === "zoomX" || param === "zoomY") && clip[param] === undefined
      ? clip.curves?.zoom
      : undefined) ??
    []
  );
}
export function keyPatch(
  clip: Clip,
  frame: number,
  values: Partial<Record<AnimParam, number>>,
  force = false,
): Partial<Clip> {
  const patch: Partial<Clip> = {},
    source =
      clip.source +
      Math.max(0, Math.min(clip.duration - 1, frame - clip.start));
  const curves: Curves = { ...clip.curves };
  for (const [name, value] of Object.entries(values)) {
    const p = name as AnimParam,
      v = Math.max(parameters[p].min, Math.min(parameters[p].max, value));
    const inherited =
      (p === "zoomX" || p === "zoomY") && clip[p] === undefined
        ? curves.zoom
        : undefined;
    const keys = curves[p] ?? inherited;
    if (!force && !keys?.length) {
      patch[p] = v;
      continue;
    }
    const previous = keys?.find((k) => k.frame === source);
    curves[p] = [
      ...(keys ?? []).filter((k) => k.frame !== source),
      { mode: "linear" as const, ...previous, frame: source, value: v },
    ].sort((a, b) => a.frame - b.frame);
    patch.curves = curves;
  }
  return patch;
}
export function keyToggle(
  clip: Clip,
  param: AnimParam,
  frame: number,
): Partial<Clip> {
  const local = frame - clip.start,
    source = clip.source + local,
    keys = effectiveKeys(clip, param);
  if (!keys.some((k) => k.frame === source))
    return keyPatch(
      clip,
      frame,
      { [param]: atFrame(clip, param, local) },
      true,
    );
  const rest = keys.filter((k) => k.frame !== source);
  return {
    curves: { ...clip.curves, [param]: rest },
    ...(!rest.length ? { [param]: atFrame(clip, param, local) } : {}),
  };
}
