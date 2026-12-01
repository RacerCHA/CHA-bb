import { z } from "zod";
import type { Clip, Media, Timeline } from "./model.ts";
import { homography, type MotionTrack } from "./motion-track.ts";

const id = z.string().regex(/^[\w-]{1,96}$/),
  frame = z.number().int().min(0).max(5184000);
const name = z.string().trim().min(1).max(160),
  unit = z.number().min(0).max(1);
const point = z.tuple([z.number().min(-8).max(8), z.number().min(-8).max(8)]);
const polygon = z.array(point).min(3).max(128),
  quad = z.array(point).length(4);
export const trackInput = z.strictObject({
  media: id,
  id,
  name: name.optional(),
  kind: z.enum(["point", "planar"]),
  first: frame,
  last: frame,
  reference: frame,
  points: z.array(point).min(1).max(4),
});
const keyframe = z.strictObject({
  frame,
  points: z.array(point).min(1).max(4),
  confidence: unit,
});
export const motionSchema = z.strictObject({
  id,
  media: id,
  name: name.optional(),
  kind: z.enum(["point", "planar"]),
  reference: frame,
  keys: z.array(keyframe).min(1).max(20000),
});
const nodeBase = { id, name: name.optional() },
  one = { ...nodeBase, input: id };
export const compNode = z.discriminatedUnion("type", [
  z.strictObject({
    ...nodeBase,
    type: z.literal("source"),
    media: id,
    fit: z.enum(["contain", "stretch"]).optional(),
    source: frame.default(0),
  }),
  z.strictObject({
    ...nodeBase,
    type: z.literal("merge"),
    background: id,
    foreground: id,
    opacity: unit.default(1),
    mode: z.enum(["over", "screen", "multiply", "add"]).default("over"),
  }),
  z.strictObject({
    ...one,
    type: z.literal("transform"),
    corners: quad.optional(),
    track: id.optional(),
    mode: z.enum(["attach", "cornerPin", "stabilize"]).default("attach"),
    strength: unit.default(1),
    zoom: z.number().min(0.1).max(8).default(1),
    offset: z.number().int().min(-5184000).max(5184000).default(0),
  }),
  z.strictObject({
    ...one,
    type: z.literal("mask"),
    points: polygon,
    keys: z
      .array(z.strictObject({ frame, points: polygon }))
      .max(3000)
      .default([]),
    feather: z.number().min(0).max(200).default(0),
    invert: z.boolean().default(false),
    track: id.optional(),
    offset: z.number().int().min(-5184000).max(5184000).default(0),
  }),
  z.strictObject({
    ...one,
    type: z.literal("blur"),
    radius: z.number().min(0).max(200),
  }),
  z.strictObject({
    ...one,
    type: z.literal("key"),
    color: z.string().regex(/^#[a-f\d]{6}$/i),
    tolerance: unit,
    softness: unit,
    spill: unit,
  }),
]);
export const compositionSchema = z.strictObject({
  nodes: z.array(compNode).min(1).max(96),
  output: id,
});
export type CompNode = z.output<typeof compNode>;
export type Composition = z.output<typeof compositionSchema>;
export const attributeGroups = [
  "transform",
  "crop",
  "grade",
  "opacity",
  "audio",
  "fades",
  "composition",
] as const;
export const compOperations = [
  z.strictObject({
    op: z.literal("composition"),
    id,
    graph: compositionSchema,
  }),
  z.strictObject({ op: z.literal("motionTrack"), track: motionSchema }),
  z.strictObject({
    op: z.literal("attributes"),
    from: id,
    targets: z.array(id).min(1).max(1000),
    groups: z.array(z.enum(attributeGroups)).min(1).max(7),
  }),
] as const;
export type CompOperation = z.output<(typeof compOperations)[number]>;
export const fullQuad: [number, number][] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];
export function nodeInputs(n: CompNode) {
  return n.type === "source"
    ? []
    : n.type === "merge"
      ? [n.background, n.foreground]
      : [n.input];
}
export function validateMotion(track: MotionTrack, media: Media[]) {
  const m = media.find((v) => v.id === track.media);
  if (m?.kind !== "video") throw Error("Трекеру нужен видеоисходник");
  if (!track.keys.some((k) => k.frame === track.reference))
    throw Error("Нет опорного кадра трека");
  let prev = -1;
  for (const k of track.keys) {
    if (
      k.frame <= prev ||
      k.points.length !== (track.kind === "planar" ? 4 : 1)
    )
      throw Error("Неверная последовательность ключей трекера");
    if (track.kind === "planar") homography(fullQuad, k.points);
    prev = k.frame;
  }
}
export function validateGraph(g: Composition, t: Timeline, media: Media[]) {
  const nodes = new Map(g.nodes.map((v) => [v.id, v])),
    path = new Set<string>(),
    done = new Set<string>();
  if (nodes.size !== g.nodes.length || !nodes.has(g.output))
    throw Error("Неуникальные узлы или отсутствующий выход");
  function visit(id: string) {
    if (done.has(id)) return;
    if (path.has(id)) throw Error("В композиции замкнутая связь");
    path.add(id);
    const n = nodes.get(id);
    if (!n) throw Error("Вход узла отсутствует");
    if (
      n.type === "source" &&
      !media.some((m) => m.id === n.media && m.kind !== "audio")
    )
      throw Error("Нет изображения узла-источника");
    if (n.type === "mask") {
      let prev = -1;
      for (const k of n.keys) {
        if (k.frame <= prev || k.points.length !== n.points.length)
          throw Error(
            "Ключи маски должны иметь одинаковое число вершин и возрастающее время",
          );
        prev = k.frame;
      }
    }
    if (n.type === "transform" && n.corners) homography(fullQuad, n.corners);
    if ((n.type === "mask" || n.type === "transform") && n.track) {
      const tr = t.motionTracks?.find((v) => v.id === n.track);
      if (
        !tr ||
        (n.type === "transform" &&
          n.mode === "cornerPin" &&
          tr.kind !== "planar")
      )
        throw Error("Трек движения не подходит для узла");
    }
    nodeInputs(n).forEach(visit);
    path.delete(id);
    done.add(id);
  }
  for (const n of g.nodes) visit(n.id);
}
const attrs = {
  transform: [
    "fit",
    "panX",
    "panY",
    "zoom",
    "zoomX",
    "zoomY",
    "zoomLinked",
    "translateX",
    "translateY",
    "rotation",
    "anchorX",
    "anchorY",
    "flipX",
    "flipY",
  ],
  crop: ["cropLeft", "cropRight", "cropTop", "cropBottom"],
  grade: ["gradeGraph", "brightness", "contrast", "saturation", "lut"],
  opacity: ["opacity"],
  audio: ["gain", "audioMuted", "audioMap"],
  fades: ["fadeIn", "fadeOut"],
  composition: ["composition"],
} as const;
export function applyComp(t: Timeline, media: Media[], op: CompOperation) {
  if (op.op === "motionTrack") {
    validateMotion(op.track, media);
    t.motionTracks = [
      ...(t.motionTracks ?? []).filter((v) => v.id !== op.track.id),
      op.track,
    ];
    return;
  }
  const editable = (id: string) => {
    const c = t.clips.find((c) => c.id === id);
    if (!c || t.tracks.find((tr) => tr.id === c.track)?.locked)
      throw Error("Клип отсутствует или заблокирован");
    return c;
  };
  if (op.op === "composition") {
    const c = editable(op.id);
    validateGraph(op.graph, t, media);
    c.composition = op.graph;
    return;
  }
  const src = t.clips.find((c) => c.id === op.from);
  if (!src) throw Error("Клип-образец отсутствует");
  for (const id of new Set(op.targets)) {
    if (id === src.id) continue;
    const dest = editable(id);
    for (const group of new Set(op.groups))
      for (const field of attrs[group]) {
        const val = src[field];
        if (val === undefined) delete dest[field];
        else Reflect.set(dest, field, structuredClone(val));
        const curve = src.curves?.[field as keyof typeof src.curves],
          param = field as keyof NonNullable<Clip["curves"]>;
        if (curve) {
          dest.curves ??= {};
          dest.curves[param] = curve
            .map((k) => ({ ...k, frame: k.frame + dest.source - src.source }))
            .filter((k) => k.frame >= 0);
        } else if (dest.curves) delete dest.curves[param];
      }
  }
}
