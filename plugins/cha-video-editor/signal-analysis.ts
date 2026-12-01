import type { SignalSamples } from "./scope-pixels.ts";
/** All input samples are normalized display-referred sRGB with Rec.709 primaries. */
export type Region = { x: number; y: number; width: number; height: number };
export type Scale = { range: "video" | "full"; bits: 8 | 10 | 12 };
export const normalizedScale: Scale = { range: "video", bits: 8 };
export function codeValue(v: number, scale: Scale, chroma = false) {
  return Math.round(
    scale.range === "full"
      ? v * (2 ** scale.bits - 1)
      : (16 + v * (chroma ? 224 : 219)) * 2 ** (scale.bits - 8),
  );
}
const clamp = (v: number, hi: number) => Math.min(hi, Math.max(0, v));
const y709 = (r: number, g: number, b: number) =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;
const toLinear = (v: number) =>
  v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
const linear8 = Float64Array.from({ length: 256 }, (_, i) => toLinear(i / 255));
let linear16: Float64Array | undefined;
function packGrid(data: Uint32Array) {
  let peak = 0;
  for (const n of data) peak = Math.max(peak, n);
  const k = 219 / Math.log1p(peak || 1);
  return btoa(
    String.fromCharCode(
      ...Uint8Array.from(data, (n) =>
        n ? Math.round(36 + k * Math.log1p(n)) : 0,
      ),
    ),
  );
}
export function scopeAnalysis(
  data: SignalSamples,
  w: number,
  h: number,
  stride: 3 | 4 = 3,
  roi?: Region,
  point?: { x: number; y: number },
  scale = normalizedScale,
) {
  if (data.length !== w * h * stride || w < 1 || h < 1)
    throw Error("Неверные размеры кадра прибора");
  const master = data instanceof Uint16Array,
    sampleMax = master ? 65535 : 255;
  const quantizationBits = master ? 10 : 8,
    histMax = (1 << quantizationBits) - 1;
  const linear = master
    ? (linear16 ??= Float64Array.from({ length: 65536 }, (_, i) =>
        toLinear(i / 65535),
      ))
    : linear8;
  const cols = 96,
    rows = 64,
    vs = 96,
    bins = cols * rows;
  const parade = new Uint32Array(bins * 3),
    ycc = new Uint32Array(bins * 3),
    wave = new Uint32Array(bins),
    vectors = new Uint32Array(vs * vs),
    cie = new Uint32Array(vs * vs);
  const hist = Array.from({ length: 4 }, () =>
    Array<number>(histMax + 1).fill(0),
  );
  const min = [sampleMax, sampleMax, sampleMax],
    max = [0, 0, 0],
    sum = [0, 0, 0],
    clippedR = [0, 0, 0],
    crushedR = [0, 0, 0];
  const cmin = [0.5, 0.5],
    cmax = [-0.5, -0.5],
    csum = [0, 0];
  let n = 0,
    yl = 1,
    yh = 0,
    ysum = 0,
    high = 0,
    low = 0;
  const firstX = clamp(Math.floor((roi?.x ?? 0) * w), w - 1),
    firstY = clamp(Math.floor((roi?.y ?? 0) * h), h - 1);
  const endX = roi
    ? clamp(Math.max(firstX + 1, Math.ceil((roi.x + roi.width) * w)), w)
    : w;
  const endY = roi
    ? clamp(Math.max(firstY + 1, Math.ceil((roi.y + roi.height) * h)), h)
    : h;
  const row = (v: number) => clamp(Math.round((1 - v) * (rows - 1)), rows - 1);
  const vec = (u: number, v: number) =>
    clamp(Math.round(v * (vs - 1)), vs - 1) * vs +
    clamp(Math.round(u * (vs - 1)), vs - 1);
  for (let y = firstY; y < endY; y++)
    for (let x = firstX; x < endX; x++) {
      const i = (y * w + x) * stride,
        r = data[i],
        g = data[i + 1],
        b = data[i + 2],
        l = y709(r, g, b) / sampleMax;
      const cb = (b / sampleMax - l) / 1.8556,
        cr = (r / sampleMax - l) / 1.5748,
        col = Math.floor((x / w) * cols);
      n++;
      yl = Math.min(yl, l);
      yh = Math.max(yh, l);
      ysum += l;
      if (l >= 1 - 1e-9) high++;
      if (l <= 1e-9) low++;
      wave[row(l) * cols + col]++;
      hist[0][Math.min(histMax, Math.round(l * histMax))]++;
      for (let ch = 0; ch < 3; ch++) {
        const v = data[i + ch];
        min[ch] = Math.min(min[ch], v);
        max[ch] = Math.max(max[ch], v);
        sum[ch] += v;
        if (v === sampleMax) clippedR[ch]++;
        if (v === 0) crushedR[ch]++;
        parade[ch * bins + row(v / sampleMax) * cols + col]++;
        hist[ch + 1][Math.round((v / sampleMax) * histMax)]++;
        ycc[
          ch * bins +
            row(ch === 0 ? l : ch === 1 ? cb + 0.5 : cr + 0.5) * cols +
            col
        ]++;
      }
      cmin[0] = Math.min(cmin[0], cb);
      cmin[1] = Math.min(cmin[1], cr);
      cmax[0] = Math.max(cmax[0], cb);
      cmax[1] = Math.max(cmax[1], cr);
      csum[0] += cb;
      csum[1] += cr;
      vectors[vec(0.5 + cb, 0.5 - cr)]++;
      const lr = linear[r],
        lg = linear[g],
        lb = linear[b];
      const X = 0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb,
        Y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb,
        Z = 0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb,
        D = X + Y + Z;
      if (D > 0) cie[vec(X / D / 0.8, 1 - Y / D / 0.9)]++;
    }
  const pixel = (x: number, y: number) => {
    const ix = clamp(Math.floor(x * w), w - 1),
      iy = clamp(Math.floor(y * h), h - 1),
      i = (iy * w + ix) * stride;
    const rgb = Array.from(data.slice(i, i + 3)),
      l = y709(rgb[0], rgb[1], rgb[2]) / sampleMax;
    return {
      x,
      y,
      samplePixel: [ix, iy],
      rgb8: rgb.map((v) => Math.round((v * 255) / sampleMax)),
      rgbCode: rgb.map((v) => codeValue(v / sampleMax, scale)),
      yIRE: l * 100,
      yCode: codeValue(l, scale),
    };
  };
  return {
    cols,
    rows,
    vectorSize: vs,
    width: w,
    height: h,
    samples: n,
    region: roi ?? { x: 0, y: 0, width: 1, height: 1 },
    point: point ? pixel(point.x, point.y) : null,
    scale,
    quantizationBits,
    storageBits: master ? 16 : 8,
    histogramBins: histMax + 1,
    rgbCode: {
      min: min.map((v) => codeValue(v / sampleMax, scale)),
      max: max.map((v) => codeValue(v / sampleMax, scale)),
      mean: sum.map((v) => codeValue(v / n / sampleMax, scale)),
    },
    rgb: {
      unit: master
        ? "full-range RGB on 0..255 scale (fractional from master sample)"
        : "8-bit full-range RGB",
      min: min.map((v) => (255 * v) / sampleMax),
      max: max.map((v) => (255 * v) / sampleMax),
      mean: sum.map((v) => (255 * v) / n / sampleMax),
    },
    chroma: {
      unit: "normalized Rec.709 Cb/Cr",
      min: cmin,
      max: cmax,
      centroid: csum.map((v) => v / n),
    },
    clipping: {
      unit: "fraction of sampled pixels at normalized limits",
      yHigh: high / n,
      yLow: low / n,
      rgbHigh: clippedR.map((v) => v / n),
      rgbLow: crushedR.map((v) => v / n),
    },
    histogram: { y: hist[0], r: hist[1], g: hist[2], b: hist[3] },
    lumaUnit: "% Rec.709",
    lumaMin: 100 * yl,
    lumaMax: 100 * yh,
    lumaMean: (100 * ysum) / n,
    parade: packGrid(parade),
    ycc: packGrid(ycc),
    wave: packGrid(wave),
    vectors: packGrid(vectors),
    cie: packGrid(cie),
  };
}
export type ScopePicture = ReturnType<typeof scopeAnalysis>;
