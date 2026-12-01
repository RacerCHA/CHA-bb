import type { Clip, Media } from "./model.ts";
import { evaluateClip } from "./finishing.ts";
import { matrixAt, inverse, cropRect } from "./geometry.ts";

const names = [
  "zoomX",
  "zoomY",
  "rotation",
  "anchorX",
  "anchorY",
  "cropLeft",
  "cropRight",
  "cropTop",
  "cropBottom",
] as const;
export function hasAffine(c: Clip) {
  return !!(
    c.flipX ||
    c.flipY ||
    names.some((k) => {
      if (c.curves?.[k]?.length) return true;
      if (k === "zoomX" || k === "zoomY")
        return (
          c[k] !== undefined &&
          (c[k] !== (c.zoom ?? 1) || !!c.curves?.zoom?.length)
        );
      return !!c[k];
    })
  );
}
// Keep uniform static resizes on the native scale/overlay path, including a
// reset made on an older clip that still carries a single-axis zoom curve.
export function uniformRenderPose(c: Clip): Clip {
  if (
    (c.zoomX === undefined && c.zoomY === undefined) ||
    c.curves?.zoomX?.length ||
    c.curves?.zoomY?.length
  )
    return c;
  if (
    c.curves?.zoom?.length &&
    (c.zoomX === undefined || c.zoomY === undefined)
  )
    return c;
  const x = c.zoomX ?? c.zoom ?? 1,
    y = c.zoomY ?? c.zoom ?? 1;
  if (x !== y) return c;
  const copy = { ...c, zoom: x };
  delete copy.zoomX;
  delete copy.zoomY;
  if (c.curves?.zoom?.length) {
    copy.curves = { ...c.curves };
    delete copy.curves.zoom;
  }
  return copy;
}
type Values = (values: number[], clock: string) => string;
// The canvas is sized once. A single inverse affine maps each output sample into
// the fitted source and its crop rectangle, retaining alpha and 16-bit precision.
export function affineFilters(
  c: Clip,
  asset: Media | undefined,
  local: number,
  count: number,
  width: number,
  height: number,
  high: boolean,
  piecewise: Values,
  titleSize?: { width: number; height: number },
) {
  const geom = [
    ...names,
    "zoom",
    "translateX",
    "translateY",
    "panX",
    "panY",
  ] as const;
  const first = c.source + local + (c.effectTimeOffset ?? 0);
  const varying = geom.some((k) => {
    const keys = c.curves?.[k];
    return (
      keys &&
      keys.length > 1 &&
      first < keys[keys.length - 1].frame &&
      first + count > keys[0].frame
    );
  });
  const poses = Array.from({ length: varying ? count : 1 }, (_, i) =>
    evaluateClip(c, local + i),
  );
  const traces = poses.map((p) => {
    const m = inverse(matrixAt(p, width, height));
    let w = titleSize?.width ?? width,
      h = titleSize?.height ?? height,
      x = 0,
      y = 0;
    if (asset) {
      const size = (c.fit === "cover" ? Math.max : Math.min)(
        width / asset.width,
        height / asset.height,
      );
      w = asset.width * size;
      h = asset.height * size;
      x = ((width - w) * (p.panX + 1)) / 2;
      y = ((height - h) * (p.panY + 1)) / 2;
    } else if (w !== width || h !== height) {
      x = 0.04 * width + ((0.92 * width - w) * (p.panX + 1)) / 2;
      y = 0.04 * height + ((0.92 * height - h) * (p.panY + 1)) / 2;
    }
    const crop = cropRect(p, width, height);
    // Sample coordinates are pixel centers. FFmpeg geq addresses them at integer indices.
    return {
      a: (m.a * width) / w,
      b: (m.b * height) / h,
      c: (m.c * width) / w,
      d: (m.d * height) / h,
      e: ((m.e - x + 0.5 * (m.a + m.c)) * width) / w - 0.5,
      f: ((m.f - y + 0.5 * (m.b + m.d)) * height) / h - 0.5,
      left: Math.max(0, ((crop.x - x) * width) / w) - 0.5,
      top: Math.max(0, ((crop.y - y) * height) / h) - 0.5,
      right: Math.min(width, ((crop.x + crop.width - x) * width) / w) - 0.5,
      bottom: Math.min(height, ((crop.y + crop.height - y) * height) / h) - 0.5,
    };
  });
  const expr = (k: keyof (typeof traces)[number]) =>
    piecewise(
      traces.map((row) => row[k]),
      "N",
    );
  const x = `X*(${expr("a")})+Y*(${expr("c")})+(${expr("e")})`,
    y = `X*(${expr("b")})+Y*(${expr("d")})+(${expr("f")})`;
  const channels = ["r", "g", "b", "a"].map((ch) => {
    const read = `${ch === "a" ? "alpha" : ch}(ld(0),ld(1))`;
    const mask = `gte(ld(0),${expr("left")})*lt(ld(0),${expr("right")})*gte(ld(1),${expr("top")})*lt(ld(1),${expr("bottom")})`;
    return `${ch}='st(0,${x});st(1,${y});${ch === "a" ? `if(${mask},${read},0)` : read}'`;
  });
  return [
    `scale=${width}:${height}`,
    "setsar=1",
    high ? "format=gbrap16le" : "format=gbrap",
    "geq=" + channels.join(":"),
  ];
}
