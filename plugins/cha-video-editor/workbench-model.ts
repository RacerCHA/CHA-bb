import { z } from "zod";
export const proxyQuality = z.enum(["low", "standard", "high"]);
export const viewSettings = z.strictObject({
  mode: z.enum(["proxy", "original"]),
  quality: proxyQuality,
  cache: z.boolean(),
});
export type ViewSettings = z.infer<typeof viewSettings>;
export const defaultView: ViewSettings = {
  mode: "proxy",
  quality: "standard",
  cache: true,
};
export type CacheEntry = {
  id: string;
  sequence: string;
  first: number;
  last: number;
  key: string;
  state: "queued" | "rendering" | "ready" | "stale" | "failed";
  error?: string;
  revision: number;
};
export type SavedShot = {
  id: string;
  name: string;
  revision: number;
  sequence: string;
  created: string;
};
export type ArchiveRecord = {
  id: string;
  name: string;
  revision: number;
  bytes: number;
  created: string;
};
const rev = z.number().int().positive();
export const workAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({
    action: z.literal("view"),
    revision: rev,
    view: viewSettings,
  }),
  z.strictObject({
    action: z.literal("regenerate"),
    revision: rev,
    media: z.uuid(),
    quality: proxyQuality,
  }),
  z.strictObject({
    action: z.literal("cache"),
    revision: rev,
    first: z.number().int().nonnegative(),
    last: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal("clearCache"),
    revision: rev,
    id: z.uuid(),
  }),
  z.strictObject({
    action: z.literal("snapshot"),
    revision: rev,
    name: z.string().trim().min(1).max(160),
  }),
  z.strictObject({
    action: z.literal("compare"),
    id: z.uuid(),
    against: z.uuid().optional(),
  }),
  z.strictObject({
    action: z.literal("restoreSnapshot"),
    revision: rev,
    id: z.uuid(),
    name: z.string().trim().min(1).max(160),
  }),
  z.strictObject({
    action: z.literal("archive"),
    revision: rev,
    originals: z.boolean(),
    proxies: z.boolean(),
    name: z.string().trim().min(1).max(160),
  }),
  z.strictObject({ action: z.literal("verifyArchive"), id: z.uuid() }),
  z.strictObject({
    action: z.literal("restoreArchive"),
    revision: rev,
    id: z.uuid(),
    name: z.string().trim().min(1).max(160),
  }),
]);
export type WorkAction = z.infer<typeof workAction>;
