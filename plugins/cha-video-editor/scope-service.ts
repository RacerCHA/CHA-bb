import { unpackRGB } from "./scope-pixels.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { measureProject, measureInput } from "./finishing-service.ts";
import { Conflict, type projectStore } from "./store.ts";
import type { ScopeReference } from "./scope-reference.ts";
import { scopeAnalysis, type ScopePicture } from "./signal-analysis.ts";
export const referenceInput = measureInput
  .omit({ referencePixels: true })
  .extend({
    revision: z.number().int().positive(),
    action: z.enum(["freeze", "clear"]),
  });
export function withoutPixels(r: ScopeReference | undefined) {
  if (!r) return null;
  const { rgb, ...meta } = r;
  return {
    ...meta,
    pipeline: r.pipeline ?? "delivery8",
    quantizationBits: r.pipeline === "master10" ? 10 : 8,
  };
}
export async function writeReference(
  store: ReturnType<typeof projectStore>,
  id: string,
  source: (id: string) => string,
  input: z.input<typeof referenceInput>,
  signal: AbortSignal,
) {
  const a = referenceInput.parse(input),
    p = store.get(id);
  if (p.revision !== a.revision) throw new Conflict();
  let ref: ScopeReference | null = null;
  if (a.action === "freeze") {
    const m = await measureProject(
      p,
      source,
      { ...a, audio: false, referencePixels: true },
      signal,
    );
    if (!m.picture || !m.pixels) throw Error("Референсу нужен видеокадр");
    ref = {
      id: randomUUID(),
      stage: a.source,
      pipeline: a.pipeline,
      frame: m.frame,
      timecode:m.timecode,
      name: m.name.slice(0, 180),
      revision: m.revision,
      clip: a.clip,
      node: a.node,
      media: m.media ?? undefined,
      width: m.picture.width,
      height: m.picture.height,
      rgb: m.pixels,
    };
  }
  const edited = store.edit(
    id,
    a.revision,
    ref ? "Зафиксировать кадр сравнения" : "Очистить референс",
    [{ op: "scopeReference", reference: ref }],
  );
  return {
    revision: edited.revision,
    reference: withoutPixels(ref ?? undefined),
  };
}
export function compareReference(picture: ScopePicture, ref: ScopeReference) {
  const previous = scopeAnalysis(
    unpackRGB(Buffer.from(ref.rgb, "base64"), ref.pipeline ?? "delivery8"),
    ref.width,
    ref.height,
    3,
    picture.region,
    picture.point ?? undefined,
    picture.scale,
  );
  return {
    reference: withoutPixels(ref),
    point:
      picture.point && previous.point
        ? {
            rgbCode: picture.point.rgbCode.map(
              (v, i) => v - previous.point!.rgbCode[i],
            ),
            yCode: picture.point.yCode - previous.point.yCode,
            yIRE: picture.point.yIRE - previous.point.yIRE,
          }
        : null,
    deltaMeanRGB8: picture.rgb.mean.map((v, i) => v - previous.rgb.mean[i]),
    deltaMeanIRE: picture.lumaMean - previous.lumaMean,
    deltaClippedFraction: picture.clipping.yHigh - previous.clipping.yHigh,
  };
}
