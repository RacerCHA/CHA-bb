import { parseDocument } from "htmlparser2";
import * as spans from "@hyperframes/parsers/html-attribute-spans";
import { z } from "zod";
import { createCaptionSourceOperations } from "./vendor/openmotion/packages/edit-core/captions.ts";
import {
  validateSegments,
  timedSegment,
} from "./vendor/openmotion/shared/transcript.ts";
import { elements, attribute, setAttr } from "./motion-source.ts";
import type { MotionDocument } from "./motion-schema.ts";

export const captionWriter = createCaptionSourceOperations(
  spans,
  parseDocument,
);
const track = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  settings = z.strictObject({
    preset: z
      .enum(["bar", "clean", "outline", "yellow", "card", "cinema"])
      .optional(),
    position: z.enum(["bottom", "center", "top"]).optional(),
    scale: z.number().min(0.5).max(2).optional(),
    pacing: z.enum(["sentence", "word"]).optional(),
    visible: z.boolean().optional(),
  });
const timestamp = z.number().min(0).max(86400);
const word = z.object({
  text: z.string().min(1).max(1000),
  start: timestamp,
  end: timestamp,
});
const cue = z.object({
  id: track,
  text: z.string().min(1).max(20000),
  start: timestamp,
  end: timestamp,
  words: z.array(word).max(10000).optional(),
});
export const captionSourceCommand = z.strictObject({
  kind: z.literal("captionSource"),
  file: z.string().max(240).optional(),
  track,
  change: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("subtitles"),
      content: z.string().min(1).max(512000),
      textKind: z.enum(["text", "caption"]).default("caption"),
      offset: timestamp.default(0),
      settings: settings.optional(),
    }),
    z.strictObject({
      action: z.literal("segments"),
      label: z.string().max(160),
      cues: z.array(cue).min(1).max(20000),
      settings: settings.optional(),
    }),
    z.strictObject({ action: z.literal("style"), settings }),
    z.strictObject({ action: z.literal("remove") }),
    z.strictObject({ action: z.literal("toggle"), visible: z.boolean() }),
  ]),
});
export function writeMotionCaptions(
  doc: MotionDocument,
  cmd: z.infer<typeof captionSourceCommand>,
  fps: number,
) {
  const file = cmd.file ?? doc.entry,
    change = cmd.change;
  let html = doc.files[file];
  if (!html || !/\.html?$/i.test(file)) throw Error("Выберите HTML-композицию");
  if (
    (change.action === "subtitles" ||
      change.action === "segments" ||
      change.action === "toggle") &&
    file === doc.entry
  ) {
    for (const [name, value] of [
      ["data-width", doc.width],
      ["data-height", doc.height],
      ["data-duration", doc.durationFrames / fps],
    ] as const) {
      const el = elements(html).find((e) =>
        attribute(e, "data-composition-id"),
      );
      if (el && !attribute(el, name))
        html = setAttr(html, el, name, String(value));
    }
  }
  if (change.action === "subtitles")
    return captionWriter.manualCaptionSource(html, cmd.track, {
      subtitles: change.content,
      textKind: change.textKind,
      timelineStart: change.offset,
      captionSettings: change.settings,
    }).content;
  if (change.action === "segments") {
    const cues = validateSegments(change.cues);
    if (!cues.every(timedSegment))
      throw Error("Для титров нужны таймкоды каждой реплики");
    return captionWriter.timedTextSource(
      html,
      cmd.track,
      change.label,
      cues,
      change.settings,
    ).content;
  }
  if (change.action === "toggle")
    return captionWriter.toggleCaptionSource(html, cmd.track, change.visible)
      .content;
  return captionWriter.updateCaptionTrackSource(
    html,
    cmd.track,
    change.action === "style" ? change.settings : {},
    change.action === "remove",
  ).content;
}
