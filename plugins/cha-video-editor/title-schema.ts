import { z } from "zod";
import { faces, titleParameters } from "./title-style.ts";
const numeric = <K extends keyof typeof titleParameters>(key: K) =>
  z
    .number()
    .min(titleParameters[key].min)
    .max(titleParameters[key].max)
    .optional();
const color = z
  .string()
  .regex(/^#[\da-fA-F]{6}$/)
  .optional();
export const titleFields = {
  titleMode: z.enum(["text", "textPlus"]).optional(),
  face: z.enum(faces).optional(),
  layoutMode: z.enum(["point", "box"]).optional(),
  verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
  tracking: numeric("tracking"),
  leading: numeric("leading"),
  boxWidth: numeric("boxWidth"),
  boxHeight: numeric("boxHeight"),
  fillEnabled: z.boolean().optional(),
  fillOpacity: numeric("fillOpacity"),
  outlineEnabled: z.boolean().optional(),
  outlineColor: color,
  outlineWidth: numeric("outlineWidth"),
  outlineOpacity: numeric("outlineOpacity"),
  shadowEnabled: z.boolean().optional(),
  shadowColor: color,
  shadowX: numeric("shadowX"),
  shadowY: numeric("shadowY"),
  shadowBlur: numeric("shadowBlur"),
  shadowOpacity: numeric("shadowOpacity"),
  panelEnabled: z.boolean().optional(),
  panelColor: color,
  panelPadding: numeric("panelPadding"),
  panelRadius: numeric("panelRadius"),
  panelOpacity: numeric("panelOpacity"),
  writeStart: numeric("writeStart"),
  writeEnd: numeric("writeEnd"),
};
