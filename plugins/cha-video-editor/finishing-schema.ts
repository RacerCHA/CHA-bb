import { z } from "zod";
import {
  parameters,
  parseCube,
  type AnimParam,
  type FinishingOp,
} from "./finishing.ts";
import type { Media, Timeline } from "./model.ts";
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const handle = z.tuple([
  z.number().min(0).max(1),
  z.number().min(-2).max(3),
  z.number().min(0).max(1),
  z.number().min(-2).max(3),
]);
const key = z.strictObject({
  frame: z.number().int().min(0).max(5184000),
  value: z.number(),
  mode: z.enum(["linear", "hold", "bezier"]),
  handles: handle.optional(),
  controlValues: z
    .tuple([z.number().min(-500).max(500), z.number().min(-500).max(500)])
    .optional(),
});
const param = z.enum(Object.keys(parameters) as [AnimParam, ...AnimParam[]]);
const curves = z
  .partialRecord(param, z.array(key).max(300))
  .superRefine((curves, ctx) => {
    for (const [name, keys] of Object.entries(curves)) {
      const prop = parameters[name as AnimParam];
      keys.forEach((k, i) => {
        if (
          k.value < prop.min ||
          k.value > prop.max ||
          (i > 0 && keys[i - 1].frame >= k.frame)
        )
          ctx.addIssue({
            code: "custom",
            message:
              "Ключи должны идти по времени и содержать допустимые значения",
            path: [name, i],
          });
      });
    }
  });
export const finishingFields = {
  curves: curves.optional(),
  lut: id.nullable().optional(),
  zoomX: z.number().min(parameters.zoomX.min).max(parameters.zoomX.max).optional(),
  zoomY: z.number().min(parameters.zoomY.min).max(parameters.zoomY.max).optional(),
  rotation: z.number().min(parameters.rotation.min).max(parameters.rotation.max).optional(),
  anchorX: z.number().min(parameters.anchorX.min).max(parameters.anchorX.max).optional(),
  anchorY: z.number().min(parameters.anchorY.min).max(parameters.anchorY.max).optional(),
  cropLeft: z.number().min(parameters.cropLeft.min).max(parameters.cropLeft.max).optional(),
  cropRight: z.number().min(parameters.cropRight.min).max(parameters.cropRight.max).optional(),
  cropTop: z.number().min(parameters.cropTop.min).max(parameters.cropTop.max).optional(),
  cropBottom: z.number().min(parameters.cropBottom.min).max(parameters.cropBottom.max).optional(),
  zoomLinked: z.boolean().optional(),
  flipX: z.boolean().optional(),
  flipY: z.boolean().optional(),
  zoom: z.number().min(0.1).max(4).optional(),
  opacity: z.number().min(0).max(1).optional(),
  translateX: z.number().min(-2).max(2).optional(),
  translateY: z.number().min(-2).max(2).optional(),
};
export const finishingOps = [
  z.strictObject({
    op: z.literal("importLut"),
    id,
    name: z.string().trim().min(1).max(120),
    cube: z.string().max(16_000_000),
  }),
  z.strictObject({ op: z.literal("removeLut"), id }),
  z.strictObject({ op: z.literal("inheritLut"), id }),
  z.strictObject({ op: z.literal("cameraLut"), media: id, lut: id.nullable() }),
] as const;
export function applyFinishing(t: Timeline, media: Media[], op: FinishingOp) {
  if (op.op === "inheritLut") {
    const clip = t.clips.find((c) => c.id === op.id);
    if (!clip || t.tracks.find((tr) => tr.id === clip.track)?.locked)
      throw Error("Клип отсутствует или заблокирован");
    delete clip.lut;
    return;
  }
  if (op.op === "importLut") {
    if (t.luts?.some((l) => l.id === op.id))
      throw Error("LUT с этим ID уже существует");
    parseCube(op.cube);
    (t.luts ??= []).push({ id: op.id, name: op.name, cube: op.cube });
    return;
  }
  if (op.op === "removeLut") {
    if (!t.luts?.some((l) => l.id === op.id))
      throw Error("LUT отсутствует в проекте");
    if (
      t.clips.some(
        (c) =>
          t.tracks.find((track) => track.id === c.track)?.locked &&
          (c.gradeGraph?.nodes.some(n=>n.correction?.lut===op.id) || c.lut === op.id ||
            (c.lut === undefined && t.cameraLuts?.[c.media ?? ""] === op.id)),
      )
    )
      throw Error("LUT используется заблокированной дорожкой");
    if(t.looks?.some(s=>s.look.lut===op.id||s.look.graph?.nodes.some(n=>n.correction?.lut===op.id)))throw Error("LUT сохранён в версии грейда");
    t.luts = t.luts.filter((l) => l.id !== op.id);
    for (const c of t.clips){
      if (c.lut === op.id) delete c.lut;
      for(const n of c.gradeGraph?.nodes??[])if(n.correction?.lut===op.id)delete n.correction.lut;
    }
    for (const [m, id] of Object.entries(t.cameraLuts ?? {}))
      if (id === op.id) delete t.cameraLuts![m];
    return;
  }
  if (!media.some((m) => m.id === op.media && m.kind !== "audio"))
    throw Error("Визуальный исходник отсутствует");
  if (
    t.clips.some(
      (c) =>
        c.media === op.media &&
        c.lut === undefined &&
        t.tracks.find((tr) => tr.id === c.track)?.locked,
    )
  )
    throw Error("Назначение затрагивает заблокированную дорожку");
  if (op.lut) {
    if (!t.luts?.some((l) => l.id === op.lut))
      throw Error("LUT отсутствует в проекте");
    (t.cameraLuts ??= {})[op.media] = op.lut;
  } else if (t.cameraLuts) delete t.cameraLuts[op.media];
}
