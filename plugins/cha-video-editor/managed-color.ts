import { z } from "zod";
import type { Media, Timeline } from "./model.ts";
export const inputSpace = z.enum([
  "auto",
  "srgb",
  "rec709",
  "slog3cine",
  "hlg",
  "pq",
]);
export const outputSpace = z.enum(["sdr709", "hlg", "pq"]);
export type OutputSpace = z.infer<typeof outputSpace>;
export type InputSpace = z.infer<typeof inputSpace>;
export const colorInput = z.strictObject({
  space: inputSpace,
  levels: z.enum(["auto", "full", "video"]).default("auto"),
});
export type Input = z.infer<typeof colorInput>;
const staticHdr = z
  .strictObject({
    maxNits: z.number().min(100).max(10000),
    minNits: z.number().min(0).max(1),
    maxCLL: z.number().int().min(1).max(65535).nullable(),
    maxFALL: z.number().int().min(1).max(65535).nullable(),
  })
  .refine(
    (h) => !h.maxFALL || !h.maxCLL || h.maxFALL <= h.maxCLL,
    "MaxFALL выше MaxCLL",
  )
  .refine((h) => !!h.maxCLL === !!h.maxFALL, "Задайте обе границы CLL/FALL");
export type HdrMetadata = z.infer<typeof staticHdr>;
export const defaultHdr: HdrMetadata = {
  maxNits: 1000,
  minNits: 0.005,
  maxCLL: null,
  maxFALL: null,
};
export type ColorManagement = {
  enabled: boolean;
  working: "bt2020-pq";
  output: OutputSpace;
  inputs: Record<string, Input>;
  toneMap: "shoulder" | "clip";
  hdr: HdrMetadata;
};
export const colorDefaults = (): ColorManagement => ({
  enabled: false,
  working: "bt2020-pq",
  output: "sdr709",
  inputs: {},
  toneMap: "shoulder",
  hdr: { ...defaultHdr },
});
export const colorOp = z.strictObject({
  op: z.literal("colorManagement"),
  edit: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("settings"),
      patch: z
        .strictObject({
          enabled: z.boolean(),
          working: z.literal("bt2020-pq"),
          output: outputSpace,
          toneMap: z.enum(["shoulder", "clip"]),
          hdr: staticHdr,
        })
        .partial(),
    }),
    z.strictObject({
      action: z.literal("input"),
      media: z.string().max(96),
      input: colorInput.nullable(),
    }),
  ]),
});
export type ColorOperation = z.infer<typeof colorOp>;
export function applyColor(t: Timeline, media: Media[], op: ColorOperation) {
  const m = (t.colorManagement ??= colorDefaults()),
    a = op.edit;
  if (a.action === "settings") {
    Object.assign(m, a.patch);
    return;
  }
  if (!media.some((v) => v.id === a.media && v.kind !== "audio"))
    throw Error("Выберите визуальный исходник");
  if (a.input) m.inputs[a.media] = a.input;
  else delete m.inputs[a.media];
}
export const namedOutputs = {
  sdr709: "SDR · Rec.709 / BT.1886",
  hlg: "HDR HLG · BT.2020",
  pq: "HDR PQ · BT.2020",
};
export const namedInputs = {
  auto: "По метаданным",
  srgb: "sRGB / Rec.709",
  rec709: "Rec.709 / BT.1886",
  slog3cine: "Sony S-Log3 / S-Gamut3.Cine",
  hlg: "Rec.2100 HLG",
  pq: "Rec.2100 PQ",
};
export type V3 = [number, number, number];
type M3 = [V3, V3, V3];
const rec709: M3 = [
  [0.4123908, 0.3575843, 0.1804808],
  [0.212639, 0.7151687, 0.0721923],
  [0.0193308, 0.1191948, 0.9505322],
];
const rec2020: M3 = [
  [0.63695805, 0.1446169, 0.16888098],
  [0.26270021, 0.67799807, 0.05930172],
  [0, 0.02807269, 1.06098506],
];
const cine: M3 = [
  [0.59908392, 0.24892552, 0.10244649],
  [0.21507582, 0.8850685, -0.10014432],
  [-0.03206585, -0.02765839, 1.14878199],
];
const inv2020: M3 = [
  [1.71665119, -0.35567078, -0.25336628],
  [-0.66668435, 1.61648124, 0.01576855],
  [0.01763986, -0.04277061, 0.94210312],
];
const inv709: M3 = [
  [3.24096994, -1.53738318, -0.49861076],
  [-0.96924364, 1.8759675, 0.04155506],
  [0.05563008, -0.20397696, 1.05697151],
];
const mul = (m: M3, v: V3): V3 =>
  m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as V3;
const each = (v: V3, f: (n: number) => number) => v.map(f) as V3;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const m1 = 2610 / 16384,
  m2 = 2523 / 32,
  c1 = 3424 / 4096,
  c2 = 2413 / 128,
  c3 = 2392 / 128;
export const pqEncode = (n: number) => {
  const v = (Math.max(0, n) / 10000) ** m1;
  return ((c1 + c2 * v) / (1 + c3 * v)) ** m2;
};
export const pqDecode = (n: number) => {
  const v = clamp(n) ** (1 / m2);
  return 10000 * (Math.max(0, v - c1) / (c2 - c3 * v)) ** (1 / m1);
};
const a = 0.17883277,
  b = 1 - 4 * a,
  c = 0.5 - a * Math.log(4 * a);
const hlgLinear = (x: number) =>
  x <= 0.5 ? (x * x) / 3 : (Math.exp((x - c) / a) + b) / 12;
const hlgCode = (x: number) =>
  x <= 1 / 12 ? Math.sqrt(3 * Math.max(0, x)) : a * Math.log(12 * x - b) + c;
const luma = (x: V3) =>
  rec2020[1][0] * x[0] + rec2020[1][1] * x[1] + rec2020[1][2] * x[2];
export function nativeSpace(
  input: InputSpace,
  media?: Media,
): Exclude<InputSpace, "auto"> {
  if (input !== "auto") return input;
  return media?.color?.transfer === 16
    ? "pq"
    : media?.color?.transfer === 18
      ? "hlg"
      : media?.color?.transfer === 1
        ? "rec709"
        : "srgb";
}
export function intoWorking(
  rgb: V3,
  space: Exclude<InputSpace, "auto">,
  full: boolean,
): V3 {
  if (space === "pq") return rgb;
  if (space === "hlg") {
    const scene = each(rgb, hlgLinear),
      gamma = 1000 * Math.max(0, luma(scene)) ** 0.2;
    return each(scene, (v) => pqEncode(v * gamma));
  }
  const linear = each(rgb, (x) => {
    if (space === "srgb")
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    if (space === "rec709") return x ** 2.4;
    const code = x * 1023;
    return code >= 171.2102946929
      ? 10 ** ((code - 420) / 261.5) * 0.19 - 0.01
      : ((code - 95) * 0.01125) / (171.2102946929 - 95);
  });
  return each(
    mul(inv2020, mul(space === "slog3cine" ? cine : rec709, linear)),
    (x) => pqEncode(100 * x),
  );
}
export function outputRgb(
  work: V3,
  space: OutputSpace | "screen",
  tone: ColorManagement["toneMap"],
): V3 {
  if (space === "pq") return work;
  const cd = each(work, pqDecode);
  if (space === "hlg") {
    const y = luma(cd) / 1000,
      k = y > 0 ? Math.pow(y, 1 / 1.2 - 1) / 1000 : 0;
    return each(cd, (v) => clamp(hlgCode(v * k)));
  }
  const y = Math.max(0, luma(cd)) / 100;
  const white =
    tone === "shoulder" && y > 0.75
      ? 0.75 + (y - 0.75) / (1 + 4 * (y - 0.75))
      : Math.min(1, y);
  const rgb = mul(inv709, mul(rec2020, cd));
  return each(rgb, (v) => {
    const signal = clamp((v * (y > 0 ? white / y : 0)) / 100);
    return space === "screen"
      ? signal <= 0.0031308
        ? 12.92 * signal
        : 1.055 * signal ** (1 / 2.4) - 0.055
      : signal ** (1 / 2.4);
  });
}

export function logShaper(x: number) {
  const code = x * 1023;
  const physical =
    code >= 171.2102946929
      ? 10 ** ((code - 420) / 261.5) * 0.19 - 0.01
      : ((code - 95) * 0.01125) / (171.2102946929 - 95);
  return pqEncode(100 * physical);
}
export function cineTo2020pq(pq: V3): V3 {
  return each(mul(inv2020, mul(cine, each(pq, pqDecode))), pqEncode);
}
