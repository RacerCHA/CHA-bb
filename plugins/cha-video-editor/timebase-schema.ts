import { z } from "zod";
import { allowsDrop, sequenceRates } from "./timebase.ts";
export const timebaseSchema = z
  .strictObject({
    num: z.number().int().positive(),
    den: z.number().int().positive(),
    dropFrame: z.boolean(),
    startFrame: z.number().int().nonnegative().max(5183999),
  })
  .refine(
    (r) => sequenceRates.some((k) => r.num === k.num && r.den === k.den),
    "Неподдерживаемая частота",
  )
  .refine(
    (r) => !r.dropFrame || allowsDrop(r),
    "Эта частота не поддерживает Drop Frame",
  )
  .refine(
    (r) =>
      r.startFrame <
      Math.round(r.num / r.den) * 86400 -
        (r.dropFrame ? (Math.round(r.num / r.den) / 15) * 54 * 24 : 0),
    "Начальный TC вне суток",
  );
export const fpsSchema = z
  .number()
  .refine(
    (n) => sequenceRates.some((r) => Math.abs(n - r.num / r.den) < 0.0001),
    "Неподдерживаемая частота",
  );
