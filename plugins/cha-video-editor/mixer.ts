import { z } from "zod";
import type { Timeline } from "./model.ts";
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const gain = z.number().min(-90).max(24);
export const busName = z.enum(["DX", "MX", "FX", "master"]);
export type Bus = z.infer<typeof busName>;
export const stems = ["DX", "MX", "FX"] as const;
export type Stem = (typeof stems)[number];
const stem = z.enum(stems),
  db = z.number().min(-18).max(18);
const eq = z.strictObject({ low: db, mid: db, high: db });
const compressor = z.strictObject({
  threshold: z.number().min(-60).max(0),
  ratio: z.number().min(1).max(20),
  attack: z.number().min(0.1).max(200),
  release: z.number().min(5).max(2000),
  makeup: z.number().min(0).max(24),
});
const key = z.strictObject({
  frame: z.number().int().min(0).max(5184000),
  db: gain,
});
const stripPatch = z
  .strictObject({
    fader: gain,
    pan: z.number().min(-1).max(1),
    solo: z.boolean(),
    mute: z.boolean(),
    bus: stem,
    sends: z.partialRecord(stem, gain.nullable()),
    eq: eq.nullable(),
    compressor: compressor.nullable(),
    limiter: z.number().min(-24).max(0).nullable(),
  })
  .partial();
export type Strip = z.infer<typeof stripPatch> & {
  keys?: z.infer<typeof key>[];
};
const duck = z.strictObject({
  threshold: z.number().min(-60).max(0),
  ratio: z.number().min(1).max(20),
  attack: z.number().min(0.1).max(500),
  release: z.number().min(5).max(2000),
});
export type Mixer = {
  tracks: Record<string, Strip>;
  buses: Partial<Record<Bus, Strip>>;
  duck?: z.infer<typeof duck> | null;
};
export const mixerOp = z.strictObject({
  op: z.literal("mixer"),
  edit: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("strip"),
      scope: z.enum(["track", "bus"]),
      id,
      patch: stripPatch,
    }),
    z.strictObject({
      action: z.literal("key"),
      scope: z.enum(["track", "bus"]),
      id,
      frame: key.shape.frame,
      db: gain.nullable(),
    }),
    z.strictObject({ action: z.literal("duck"), settings: duck.nullable() }),
    z.strictObject({
      action: z.literal("reset"),
      scope: z.enum(["track", "bus"]),
      id,
    }),
    z.strictObject({
      action: z.literal("dualMono"),
      clip: id,
      left: id,
      right: id,
    }),
  ]),
});
export type MixerOperation = z.infer<typeof mixerOp>;
export const defaultBus = (kind: string): Stem =>
  kind === "audio" ? "DX" : "FX";
export function applyMixer(t: Timeline, op: MixerOperation) {
  const e = op.edit,
    mix = (t.mixer ??= { tracks: {}, buses: {} });
  if (e.action === "dualMono") {
    const c = t.clips.find((c) => c.id === e.clip),
      tr = t.tracks.find((v) => v.id === c?.track);
    if (!c?.media || !tr || tr.locked || tr.kind === "title")
      throw Error("Выберите доступный звуковой клип");
    if (
      e.left === e.right ||
      [e.left, e.right].some((id) => t.tracks.some((t) => t.id === id))
    )
      throw Error("Для моно нужны две новые дорожки");
    for (const [track, channel] of [
      [e.left, "left"],
      [e.right, "right"],
    ] as const) {
      t.tracks.unshift({
        id: track,
        kind: "audio",
        name: tr.name + " · " + (channel === "left" ? "L" : "R"),
        muted: false,
        locked: false,
      });
      const copy = {
        ...c,
        id: crypto.randomUUID(),
        track,
        audioMap: channel,
        audioMuted: false,
      };
      delete copy.linkGroup;
      t.clips.push(copy);
      mix.tracks[track] = {
        ...(mix.tracks[tr.id] ?? {}),
        bus: mix.tracks[tr.id]?.bus ?? defaultBus(tr.kind),
        pan: channel === "left" ? -1 : 1,
      };
    }
    c.audioMuted = true;
    return;
  }
  if (e.action === "duck") {
    mix.duck = e.settings;
    return;
  }
  const track = t.tracks.find((t) => t.id === e.id);
  if (e.scope === "bus") busName.parse(e.id);
  else if (!track || track.kind === "title")
    throw Error("Звуковая дорожка отсутствует");
  else if (track.locked) throw Error("Дорожка заблокирована");
  const target: Record<string, Strip> =
    e.scope === "bus" ? mix.buses : mix.tracks;
  if (e.action === "reset") {
    delete target[e.id];
    return;
  }
  const strip = (target[e.id] ??= {});
  if (e.action === "key") {
    const keys = (strip.keys ?? []).filter((k) => k.frame !== e.frame);
    if (e.db !== null) keys.push({ frame: e.frame, db: e.db });
    if (keys.length > 512) throw Error("Достигнут предел 512 ключей фейдера");
    strip.keys = keys.sort((a, b) => a.frame - b.frame);
    return;
  }
  if (e.scope === "bus" && (e.patch.bus || e.patch.sends))
    throw Error("Выход шины направлен на мастер");
  const sends = e.patch.sends
    ? { ...strip.sends, ...e.patch.sends }
    : undefined;
  Object.assign(strip, e.patch);
  if (sends) strip.sends = sends;
}
export function faderAt(strip: Strip, frame: number) {
  const keys = strip.keys;
  if (!keys?.length) return strip.fader ?? 0;
  const right = keys.findIndex((k) => k.frame >= frame);
  if (right < 0) return keys.at(-1)!.db;
  if (right === 0) return keys[0].db;
  const a = keys[right - 1],
    b = keys[right];
  return a.db + ((b.db - a.db) * (frame - a.frame)) / (b.frame - a.frame);
}

export const hasMix = (t: Timeline) =>
  !!t.mixer || t.clips.some((c) => c.audioMap && c.audioMap !== "stereo");
