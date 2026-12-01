import {evaluateLook} from "./look-model.ts";
import {titleParameters} from "./title-style.ts";
import type { Clip, Timeline } from "./model.ts";

export const parameters = {
  ...titleParameters,
  translateX: {
    label: "Положение X",
    min: -2,
    max: 2,
    neutral: 0,
    unit: "× ширины",
  },
  translateY: {
    label: "Положение Y",
    min: -2,
    max: 2,
    neutral: 0,
    unit: "× высоты",
  },
  zoomX: { label: "Масштаб X", min: 0.1, max: 4, neutral: 1, unit: "×" },
  zoomY: { label: "Масштаб Y", min: 0.1, max: 4, neutral: 1, unit: "×" },
  rotation: { label: "Поворот", min: -3600, max: 3600, neutral: 0, unit: "°" },
  anchorX: { label: "Опорная точка X", min: -2, max: 2, neutral: 0, unit: "× ширины" },
  anchorY: { label: "Опорная точка Y", min: -2, max: 2, neutral: 0, unit: "× высоты" },
  cropLeft: { label: "Обрезка слева", min: 0, max: 1, neutral: 0, unit: "× ширины" },
  cropRight: { label: "Обрезка справа", min: 0, max: 1, neutral: 0, unit: "× ширины" },
  cropTop: { label: "Обрезка сверху", min: 0, max: 1, neutral: 0, unit: "× высоты" },
  cropBottom: { label: "Обрезка снизу", min: 0, max: 1, neutral: 0, unit: "× высоты" },
  zoom: { label: "Масштаб", min: 0.1, max: 4, neutral: 1, unit: "×" },
  opacity: { label: "Непрозрачность", min: 0, max: 1, neutral: 1, unit: "" },
  panX: { label: "Кадрирование X", min: -1, max: 1, neutral: 0, unit: "" },
  panY: { label: "Кадрирование Y", min: -1, max: 1, neutral: 0, unit: "" },
  gain: { label: "Уровень звука", min: -60, max: 12, neutral: 0, unit: "дБ" },
  brightness: { label: "Яркость", min: -1, max: 1, neutral: 0, unit: "" },
  contrast: { label: "Контраст", min: 0, max: 3, neutral: 1, unit: "" },
  saturation: { label: "Насыщенность", min: 0, max: 3, neutral: 1, unit: "" },
} as const;
export type AnimParam = keyof typeof parameters;
export type Key = {
  frame: number;
  value: number;
  mode: "hold" | "linear" | "bezier";
  handles?: [number, number, number, number];
  controlValues?: [number, number];
};
export type Curves = Partial<Record<AnimParam, Key[]>>;
export type Lookup = { id: string; name: string; cube: string };
export type FinishingOp =
  | { op: "importLut"; id: string; name: string; cube: string }
  | { op: "removeLut"; id: string }
  | { op: "inheritLut"; id: string }
  | { op: "cameraLut"; media: string; lut: string | null };
export const linearHandles: [number, number, number, number] = [
  0.25, 0, 0.75, 1,
];
export const clamp = (v: number, a: number, b: number) =>
  Math.max(a, Math.min(b, v));
export function cubic(t: number, a: number, b: number) {
  const u = 1 - t;
  return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t;
}
export function ease(key: Key, t: number) {
  if (key.mode === "hold") return 0;
  if (key.mode === "linear") return t;
  const [x1, y1, x2, y2] = key.handles ?? linearHandles;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 22; i++) {
    const middle = (lo + hi) / 2;
    if (cubic(middle, x1, x2) < t) lo = middle;
    else hi = middle;
  }
  return cubic((lo + hi) / 2, y1, y2);
}
export function atFrame(clip: Clip, param: AnimParam, local: number): number {
  const keys = clip.curves?.[param],
    spec = parameters[param];
  if (!keys?.length) {
    if ((param === "zoomX" || param === "zoomY") && clip[param] === undefined) return atFrame(clip, "zoom", local);
    return clip[param] ?? spec.neutral;
  }
  const at = clip.source + local + (clip.effectTimeOffset ?? 0);
  let lo = 0,
    hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keys[mid].frame <= at) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return keys[0].value;
  const a = keys[lo - 1],
    b = keys[lo];
  if (!b || a.frame === at) return a.value;
  const t = (at - a.frame) / (b.frame - a.frame);
  if (a.mode === "bezier" && a.controlValues) {
    const [x1, , x2] = a.handles ?? linearHandles;
    let l = 0,
      r = 1;
    for (let i = 0; i < 22; i++) {
      const m = (l + r) / 2;
      if (cubic(m, x1, x2) < t) l = m;
      else r = m;
    }
    const q = (l + r) / 2,
      u = 1 - q,
      [p1, p2] = a.controlValues;
    return clamp(
      u ** 3 * a.value +
        3 * u * u * q * p1 +
        3 * u * q * q * p2 +
        q ** 3 * b.value,
      spec.min,
      spec.max,
    );
  }
  return clamp(a.value + (b.value - a.value) * ease(a, t), spec.min, spec.max);
}
export function evaluateClip(c: Clip, local: number): Clip {
  if(c.gradeGraph?.nodes.some(n=>n.motion)) c={...c,gradeGraph:evaluateLook(c.gradeGraph,c.source+local+(c.effectTimeOffset??0))};
  if (!c.curves) return c;
  const copy = { ...c };
  for (const key of Object.keys(c.curves) as AnimParam[])
    copy[key] = atFrame(c, key, local);
  return copy;
}

export type Cube = {
  size: number;
  values: Float32Array;
  min: number[];
  max: number[];
};
export function parseCube(source: string): Cube {
  if (source.length > 16_000_000) throw Error("Файл LUT больше 16 МБ");
  let size = 0,
    values: Float32Array | undefined,
    index = 0;
  let min = [0, 0, 0],
    max = [1, 1, 1];
  const vector = (s: string[]) => {
    if (s.length !== 3) throw Error("Ожидаются три числа RGB");
    const v = s.map(Number);
    if (v.some((x) => !Number.isFinite(x) || Math.abs(x) > 65536))
      throw Error("Недопустимое значение LUT");
    return v;
  };
  for (const line of source.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const raw = line.replace(/#.*/, "").trim();
    if (!raw) continue;
    const s = raw.split(/\s+/);
    if (s[0] === "TITLE") continue;
    if (s[0] === "LUT_3D_SIZE") {
      size = Number(s[1]);
      if (
        values ||
        s.length !== 2 ||
        !Number.isInteger(size) ||
        size < 2 ||
        size > 65
      )
        throw Error("Поддерживается одна 3D-таблица от 2³ до 65³");
      values = new Float32Array(3 * size ** 3);
    } else if (s[0] === "DOMAIN_MIN") min = vector(s.slice(1));
    else if (s[0] === "DOMAIN_MAX") max = vector(s.slice(1));
    else if (s[0] === "LUT_3D_INPUT_RANGE") {
      if (s.length !== 3) throw Error("Недопустимый диапазон LUT");
      min = vector(Array(3).fill(s[1]));
      max = vector(Array(3).fill(s[2]));
    } else {
      if (!values || index >= values.length)
        throw Error("Недопустимая структура 3D LUT");
      values.set(vector(s), index);
      index += 3;
    }
  }
  if (!values || index !== values.length || max.some((x, i) => x <= min[i]))
    throw Error("Неполная таблица или ошибочный DOMAIN 3D LUT");
  return { size, values, min, max };
}
export function clipLookup(t: Timeline, c: Clip) {
  const id =
    c.lut === undefined
      ? c.media
        ? t.cameraLuts?.[c.media]
        : undefined
      : c.lut;
  return t.luts?.find((x) => x.id === id);
}
export function lookupPixel(
  c: Cube,
  r: number,
  g: number,
  b: number,
  out: Uint8ClampedArray,
  offset: number,
) {
  const n = c.size,
    m = n - 1;
  const x = clamp((r / 255 - c.min[0]) / (c.max[0] - c.min[0]), 0, 1) * m;
  const y = clamp((g / 255 - c.min[1]) / (c.max[1] - c.min[1]), 0, 1) * m;
  const z = clamp((b / 255 - c.min[2]) / (c.max[2] - c.min[2]), 0, 1) * m;
  const i = Math.min(m - 1, Math.floor(x)),
    j = Math.min(m - 1, Math.floor(y)),
    k = Math.min(m - 1, Math.floor(z));
  const a = x - i,
    d = y - j,
    f = z - k,
    idx = (i + n * (j + n * k)) * 3,
    v = c.values;
  for (let h = 0; h < 3; h++) {
    const p = idx + h,
      pz = p + 3 * n * n;
    out[offset + h] =
      255 *
      ((1 - f) *
        ((1 - d) * ((1 - a) * v[p] + a * v[p + 3]) +
          d * ((1 - a) * v[p + 3 * n] + a * v[p + 3 * n + 3])) +
        f *
          ((1 - d) * ((1 - a) * v[pz] + a * v[pz + 3]) +
            d * ((1 - a) * v[pz + 3 * n] + a * v[pz + 3 * n + 3])));
  }
}
