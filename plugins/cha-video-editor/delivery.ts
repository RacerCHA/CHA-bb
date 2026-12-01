import { z } from "zod";
import { endFrame, type Project } from "./model.ts";
import { rateOf } from "./timebase.ts";
const frame = z.number().int().min(0).max(5184000),
  id = z.string().min(1).max(96);
export const presets = {
  web: { name: "H.264 · просмотр", format: "mp4", codec: "h264" },
  hevc: { name: "HEVC · доставка", format: "mp4", codec: "hevc" },
  master: { name: "ProRes 422 HQ", format: "mov", codec: "proresHQ" },
  alpha: { name: "ProRes 4444 · альфа", format: "mov", codec: "prores4444" },
  audio: { name: "PCM · звук", format: "wav", codec: "pcm" },
} as const;
export const deliverySpec = z.strictObject({
  preset: z.enum(["web", "hevc", "master", "alpha", "audio"]),
  range: z
    .discriminatedUnion("type", [
      z.strictObject({ type: z.literal("sequence") }),
      z.strictObject({ type: z.literal("inout"), first: frame, last: frame }),
      z.strictObject({ type: z.literal("marker"), id }),
      z.strictObject({ type: z.literal("clip"), id, handles: frame.max(9999) }),
    ])
    .default({ type: "sequence" }),
  layout: z.enum(["native", "horizontal", "vertical"]).default("native"),
  fps: z
    .enum([
      "source",
      "24",
      "25",
      "30",
      "50",
      "60",
      "24000/1001",
      "30000/1001",
      "60000/1001",
    ])
    .default("source"),
  audioRate: z
    .union([z.literal(44100), z.literal(48000), z.literal(96000)])
    .default(48000),
  channels: z.enum(["mono", "stereo"]).default("stereo"),
  pcm: z.enum(["16", "24"]).default("24"),
  bitrateKbps: z.number().int().min(64).max(100000).optional(),
  colorOutput: z.enum(["sequence", "sdr709", "pq", "hlg"]).optional(),
  stem: z.enum(["master", "DX", "MX", "FX"]).default("master"),
  captions: z
    .strictObject({
      mode: z.enum(["off", "burn", "sidecar", "embed"]),
      tracks: z.array(id).max(32),
      format: z.enum(["srt", "vtt"]).optional(),
    })
    .optional(),
});
export type DeliverySpec = z.infer<typeof deliverySpec>;
export const batchSchema = z.array(deliverySpec).min(1).max(96);
export const deliveryCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preflight"), items: batchSchema }),
  z.strictObject({
    action: z.literal("queue"),
    revision: z.number().int().positive(),
    items: batchSchema,
  }),
  z.strictObject({
    action: z.literal("wait"),
    jobs: z.array(z.uuid()).min(1).max(96),
    seconds: z.number().min(0).max(45).default(20),
  }),
  z.strictObject({ action: z.literal("cancel"), job: z.uuid() }),
  z.strictObject({ action: z.literal("retry"), job: z.uuid() }),
  z.strictObject({ action: z.literal("deleted") }),
  z.strictObject({action:z.enum(["delete","restore"]), job:z.uuid(), revision:z.number().int().positive()}),
  z.strictObject({ action: z.literal("inspect"), job: z.uuid() }),
  z.strictObject({ action: z.literal("qc"), job: z.uuid() }),
]);
export function planDeliver(p: Project, s: DeliverySpec) {
  const t = p.timeline,
    limit = endFrame(t),
    r = s.range;
  let first = 0,
    last = limit,
    needs = [...t.clips],
    project = p,
    handles: { before: number; after: number } | undefined;
  if (r.type === "marker") {
    const m = t.markers.find((m) => m.id === r.id);
    if (!m || m.end === undefined) throw Error("Нужен маркер диапазона");
    first = m.frame;
    last = m.end;
  }
  if (r.type === "inout") {
    first = r.first;
    last = r.last;
  }
  if (r.type === "clip") {
    const c = t.clips.find((c) => c.id === r.id);
    if (!c) throw Error("Клип отсутствует");
    const m = p.media.find((v) => v.id === c.media);
    const max = c.retime
      ? c.retime.origin + c.retime.points.at(-1)!.at + 1
      : m?.kind === "image"
        ? Infinity
        : m
          ? Math.ceil(m.seconds * t.fps - 1e-7)
          : c.source + c.duration;
    const before = Math.max(
        0,
        Math.min(r.handles, c.source - (c.retime?.origin ?? 0)),
      ),
      after = Math.max(0, Math.min(r.handles, max - c.source - c.duration));
    handles = { before, after };
    const clip = {
      ...c,
      start: 0,
      source: c.source - before,
      duration: before + c.duration + after,
    };
    first = 0;
    last = clip.duration;
    needs = [clip];
    project = {
      ...p,
      timeline: {
        ...t,
        timebase: {
          ...rateOf(t),
          dropFrame: t.timebase?.dropFrame ?? false,
          startFrame: Math.max(
            0,
            (t.timebase?.startFrame ?? 0) + c.start - before,
          ),
        },
        clips: [clip],
        transitions: [],
        markers: [],
      },
    };
  }
  if (last <= first || last > (r.type === "clip" ? last : limit))
    throw Error("Диапазон сдачи пуст или выходит за секвенцию");
  const colorOutput =
    s.colorOutput && s.colorOutput !== "sequence"
      ? s.colorOutput
      : t.colorManagement?.enabled
        ? t.colorManagement.output
        : undefined;
  if ((colorOutput === "hlg" || colorOutput === "pq") && s.preset === "web")
    throw Error("Для HDR выберите 10-битный HEVC или ProRes");
  if (s.stem !== "master" && s.preset !== "audio")
    throw Error("Для отдельной шины выберите WAV");
  if (s.captions?.mode === "embed" && s.preset === "audio")
    throw Error("Контейнер WAV не поддерживает выбираемые субтитры");
  const w = t.width,
    h = t.height,
    vertical = s.layout === "vertical",
    horizontal = s.layout === "horizontal";
  const width = vertical ? Math.min(w, h) : horizontal ? Math.max(w, h) : w,
    height = vertical ? Math.max(w, h) : horizontal ? Math.min(w, h) : h;
  if (width !== w || height !== h)
    project = { ...project, timeline: { ...project.timeline, width, height } };
  const rate =
    s.fps === "source"
      ? rateOf(t)
      : s.fps.includes("/")
        ? { num: Number(s.fps.split("/")[0]), den: 1001 }
        : { num: Number(s.fps), den: 1 };
  const count = Math.ceil(
    ((last - first) * rate.num * rateOf(t).den) / (rate.den * rateOf(t).num) -
      1e-8,
  );
  return {
    project,
    first,
    last,
    handles,
    width,
    height,
    rate,
    count,
    format: presets[s.preset].format,
    needs: needs.filter((c) => c.start < last && c.start + c.duration > first),
  };
}
