import type { Clip } from "./model.ts";
import { z } from "zod";

const id = z.string().regex(/^[\w-]{1,96}$/);
const frame = z.number().int().min(0).max(5184000);
export const syncMetadata = {
  confidence: z.number().min(0).max(1).optional(),
  method: z.enum(["manual", "audio"]).optional(),
};
export type CameraAnchor = {
  source: number;
  timeline: number;
  confidence?: number;
  method?: "audio" | "manual";
};
export type ShotLook = Partial<
  Pick<
    Clip,
    | "brightness"
    | "contrast"
    | "saturation"
    | "fit"
    | "panX"
    | "panY"
    | "zoom"
    | "translateX"
    | "translateY"
    | "opacity"
    | "lut"
    | "curves"
  >
>;
export type SourceShot = {
  media: string;
  masterIn: number;
  source: number;
  duration: number;
  look?: ShotLook;
};
export type MasterMix = {
  masterIn: number;
  duration: number;
  mix: Pick<Clip, "gain" | "audioMuted" | "curves">;
};
export type Multicam = {
  master: string;
  videoTrack: string;
  audioTrack: string;
  sourceShots?: SourceShot[];
  masterMix?: MasterMix[];
  captionTrack?: string;
};
const wordPatch = z.strictObject({
  id,
  text: z.string().trim().min(1).max(160).optional(),
  start: z.number().min(0).max(86400).optional(),
  end: z.number().positive().max(86400).optional(),
});
export type WordPatch = z.infer<typeof wordPatch>;
const phrase = z.strictObject({
  id,
  first: id,
  last: id,
  source: frame,
  duration: frame.min(1),
  text: z.string().trim().min(1).max(800),
});
export type Phrase = z.infer<typeof phrase>;
export type SpeechEdit = {
  words: Record<string, Omit<WordPatch, "id">>;
  phrases: Phrase[];
};
export type TimedWord = {
  id: string;
  text: string;
  start: number;
  end: number;
};
export type TranscriptPage = {
  status: "idle" | "queued" | "running" | "done" | "failed" | "cancelled";
  progress: number;
  total: number;
  offset: number;
  words: TimedWord[];
  matchCount?: number;
  matches?: {
    first: TimedWord;
    last: TimedWord;
    offset: number;
    text: string;
  }[];
  error?: string;
};
export type SyncMatch = {
  media: string;
  offset: number;
  source: number;
  timeline: number;
  confidence: number;
  matched: boolean;
  overlap: number;
};
export const editorialSchemas = [
  z.strictObject({
    op: z.literal("multicamStart"),
    master: id,
    first: id,
    start: frame,
    videoTrack: id,
    audioTrack: id,
  }),
  z.strictObject({ op: z.literal("multicamCut"), frame, media: id }),
  z.strictObject({ op: z.literal("multicamRetime"), id, frame }),
  z.strictObject({
    op: z.literal("speechEdit"),
    media: id,
    words: z.array(wordPatch).min(1).max(3000).optional(),
    phrases: z.array(phrase).max(3000).optional(),
  }),
  z.strictObject({
    op: z.literal("speechAssemble"),
    media: id,
    start: frame,
    track: id,
    captions: z.boolean().optional(),
    conformMulticam: z.boolean().optional(),
  }),
] as const;
export type EditorialOperation = z.infer<(typeof editorialSchemas)[number]>;
