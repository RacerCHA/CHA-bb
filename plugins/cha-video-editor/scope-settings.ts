import { z } from "zod";
export const scopeModes = [
  "wave",
  "overlay",
  "parade",
  "ycc",
  "vectors",
  "histY",
  "histRGB",
  "cie",
] as const;
export const exposureSchema = z.strictObject({
  mode: z.enum(["off", "zebra", "false-color"]),
  threshold: z.number().min(0).max(100),
});
export const scopeSettings = z
  .strictObject({
    pipeline: z.enum(["delivery8", "master10"]),
    layout: z.union([z.literal(1), z.literal(2), z.literal(4)]),
    modes: z.array(z.enum(scopeModes)).length(4),
    unit: z.enum(["IRE", "code"]),
    scale: z.strictObject({
      range: z.enum(["video", "full"]),
      bits: z.union([z.literal(8), z.literal(10), z.literal(12)]),
    }),
    targets: z.union([z.literal(75), z.literal(100)]),
    zoom: z.union([z.literal(1), z.literal(2), z.literal(4)]),
    skin: z.boolean(),
    exposure: exposureSchema,
    dock: z.boolean(),
  })
  .partial();
export type ScopeSettings = z.infer<typeof scopeSettings>;
export const scopeDisplayOp = z.strictObject({
  op: z.literal("scopeDisplay"),
  patch: scopeSettings,
});
