import {captionSourceCommand} from "./motion-captions.ts";
import { z } from "zod";
const s = z.string().max(240),
  id = z.string().min(1).max(120),
  code = z.string().max(512 * 1024),
  f = z.number().int().min(0).max(10000000);
const files = z.record(s, code);
const key = z.strictObject({
  frame: f,
  x: z.number().finite(),
  y: z.number().finite(),
  ease: z.enum(["linear", "in", "out", "inOut", "hold"]).optional(),
  inX: z.number().optional(),
  inY: z.number().optional(),
  outX: z.number().optional(),
  outY: z.number().optional(),
});
export type MotionKey = z.infer<typeof key>;
export const motionDocumentSchema = z.strictObject({
  format: z.literal("hyperframes"),
  version: z.number().int().positive(),
  entry: s,
  files,
  embedded: z
    .record(
      s,
      z
        .string()
        .max(6 * 1024 * 1024)
        .regex(/^[a-zA-Z0-9+/]*={0,2}$/),
    )
    .optional(),
  assets: z.record(s, id),
  width: z.number().int().min(16).max(8192),
  height: z.number().int().min(16).max(8192),
  durationFrames: f.positive(),
  history: z
    .array(
      z.strictObject({
        version: z.number().int().positive(),
        before: z.record(s, code.nullable()),
      }),
    )
    .max(24)
    .optional(),
  conflict: z
    .strictObject({
      baseVersion: z.number().int(),
      current: files,
      incoming: files,
    })
    .optional(),
});
export type MotionDocument = z.infer<typeof motionDocumentSchema>;
const ref = { file: s.optional(), layer: id };
const command = z.discriminatedUnion("kind", [
  captionSourceCommand,
  z.strictObject({
    kind: z.literal("variable"),
    name: z.string().regex(/^(--)?[a-zA-Z_][\w-]*$/),
    value: z.string().max(4096),
    file: s.optional(),
  }),
  z.strictObject({
    kind: z.literal("tween"),
    file: s,
    block: f,
    id,
    patch: z.strictObject({
      duration: z.number().nonnegative().optional(),
      ease: z.string().max(120).optional(),
      position: z.number().nonnegative().optional(),
    }),
  }),
  z.strictObject({
    kind: z.literal("font"),
    file: s.optional(),
    path: s,
    family: s.optional(),
    media: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("style"),
    ...ref,
    property: z.string().regex(/^[a-z][a-z-]*$/),
    value: z.string().max(4096),
  }),
  z.strictObject({
    kind: z.literal("text"),
    ...ref,
    value: z.string().max(64000),
  }),
  z.strictObject({
    kind:z.literal("sound"), ...ref,fx:z.string().max(64000).optional(),automation:z.string().max(128000).optional(),
  }),
  z.strictObject({
    kind: z.literal("timing"),
    ...ref,
    start: z.union([z.number().nonnegative(),z.string().min(1).max(200)]).optional(),
    duration: z.number().positive().optional(),
    speed: z.number().positive().max(64).optional(),
    source:z.number().nonnegative().optional(),volume:z.number().min(0).max(16).optional(),fadeIn:z.number().nonnegative().optional(),fadeOut:z.number().nonnegative().optional(),
  }),
  z.strictObject({
    kind: z.literal("asset"),
    ...ref,
    path: s,
    media: id.optional(),
  }),
  z.strictObject({
    kind: z.literal("order"),
    ...ref,
    direction: z.enum(["up", "down"]),
  }),
  z.strictObject({
    kind: z.literal("copy"),
    ...ref,
    newId: id,
    sourceFile: s.optional(),
  }),
  z.strictObject({ kind: z.literal("remove"), ...ref }),
  z.strictObject({
    kind: z.literal("toggle"),
    ...ref,
    property: z.enum(["hidden", "locked"]),
    value: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("split"), ...ref, newId: id, frame: f }),
  z.strictObject({
    kind: z.literal("add"),
    file: s.optional(),
    layer: id,
    tag: z.enum(["div", "p", "img", "video", "section"]),
    parent: id.optional(),
    text: z.string().max(16384).optional(),
    style: z.string().max(4096).optional(),
  }),
  z.strictObject({
    kind: z.literal("key"),
    ...ref,
    key,
    remove: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("beat"),
    file: s.optional(),
    frame: f,
    to: f.optional(),
    remove: z.boolean().optional(),
    strength: z.number().min(0).max(1).optional(),
  }),
]);
export type MotionCommand = z.infer<typeof command>;
const edit = {
  op: z.literal("motion"),
  id,
  baseVersion: z.number().int().positive(),
};
export const motionOperationSchema = z.discriminatedUnion("action", [
  z.strictObject({
    op: z.literal("motion"),
    action: z.literal("create"),
    id,
    track: id,
    start: f,
    document: motionDocumentSchema,
  }),
  z.strictObject({
    ...edit,
    action: z.literal("source"),
    files: z.record(s, code.nullable()),
    baseFiles: files.optional(),
  }),
  z.strictObject({
    ...edit,
    action: z.literal("resolve"),
    use: z.enum(["current", "incoming", "merged"]),
    files: files.optional(),
  }),
  z.strictObject({ ...edit, action: z.literal("command"), command }),
]);
export type MotionOperation = z.infer<typeof motionOperationSchema>;
