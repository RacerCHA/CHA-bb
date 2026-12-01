import { z } from "zod";
const key = z.string().max(96),
  frame = z.number().int().min(0).max(5184000);
const dim = z.number().int().min(1).max(384);
export const referenceSchema = z
  .strictObject({
    id: key,
    name: z.string().max(180),
    revision: z.number().int().positive(),
    frame,
    timecode:z.string().max(16).optional(),
    stage: z.enum(["media", "program", "node"]),
    media: key.optional(),
    clip: key.optional(),
    node: key.optional(),
    pipeline: z.enum(["delivery8", "master10"]).optional(),
    width: dim,
    height: dim,
    rgb: z
      .string()
      .max(384 * 216 * 8)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  })
  .refine(
    (s) =>
      s.rgb.length === s.width * s.height * (s.pipeline === "master10" ? 8 : 4),
    "Размер кадра референса не совпадает с данными RGB",
  );
export type ScopeReference = z.infer<typeof referenceSchema>;
export const scopeReferenceOp = z.strictObject({
  op: z.literal("scopeReference"),
  reference: referenceSchema.nullable(),
});
