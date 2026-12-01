import {motionAudioPlan} from "./motion-audio.ts";
import { z } from "zod";
import { endFrame, type Clip, type Media, type Timeline } from "./model.ts";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const name = z.string().trim().min(1).max(160);
const frame = z.number().int().min(0).max(5184000);
export const takeSchema = z.strictObject({
  id,
  name,
  media: id,
  source: frame,
  duration: frame.positive(),
});
export type Take = z.infer<typeof takeSchema>;
export const retimeSchema = z.strictObject({
  origin: frame,
  points: z
    .array(
      z.strictObject({
        at: frame,
        source: z.number().finite().min(0).max(5184000),
      }),
    )
    .min(1)
    .max(128),
  audio: z.enum(["preservePitch", "varispeed", "mute"]),
  interpolation: z.enum(["nearest", "blend"]),
});
export type Retime = z.infer<typeof retimeSchema>;
export type Book = {
  active: string;
  projectName: string;
  others: Record<string, Timeline>;
};
export const sequenceOperation = z.strictObject({
  op: z.literal("sequence"),
  edit: z.discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("create"),
      id,
      name,
      copy: z.boolean().optional(),
    }),
    z.strictObject({ action: z.literal("open"), id }),
    z.strictObject({ action: z.literal("rename"), id, name }),
    z.strictObject({
      action: z.literal("nest"),
      id,
      track: id,
      start: frame,
      clip: id,
      source: frame.optional(),
      duration: frame.positive().optional(),
    }),
    z.strictObject({
      action: z.literal("compound"),
      id,
      name,
      clips: z.array(id).min(1).max(1000),
      clip: id,
    }),
  ]),
});
export const takeOperation = z.strictObject({
  op: z.literal("take"),
  clip: id,
  edit: z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("add"), take: takeSchema }),
    z.strictObject({ action: z.literal("select"), id }),
    z.strictObject({ action: z.literal("remove"), id }),
  ]),
});
export const retimeOperation = z.strictObject({
  op: z.literal("retime"),
  clip: id,
  map: retimeSchema.nullable(),
});
export type SequenceOp =
  | z.infer<typeof sequenceOperation>
  | z.infer<typeof takeOperation>
  | z.infer<typeof retimeOperation>;
export const sequenceId = (t: Timeline) => t.sequences?.active ?? "main";
function strip(t: Timeline): Timeline {
  const { sequences: _, interactive: _interactive, ...rest } = t;
  return rest;
}
export function sequenceMap(t: Timeline): Record<string, Timeline> {
  return { ...t.sequences?.others, [sequenceId(t)]: strip(t) };
}
export function sequenceIndex(t: Timeline) {
  const all = sequenceMap(t);
  return Object.entries(all).map(([id, v]) => ({
    id,
    name: v.name,
    frames: endFrame(v),
    fps: v.fps,
    active: id === sequenceId(t),
    parents: Object.entries(all)
      .filter(([, p]) => p.clips.some((c) => c.sequence === id))
      .map(([pid]) => pid),
  }));
}
export function atSequence(t: Timeline, id: string): Timeline {
  const all = sequenceMap(t),
    wanted = Object.hasOwn(all, id) ? all[id] : undefined;
  if (!wanted) throw Error("Секвенция отсутствует: " + id);
  delete all[id];
  return {
    ...wanted,
    ...(t.interactive?{interactive:t.interactive}:{}),
    sequences: {
      active: id,
      projectName: t.sequences?.projectName ?? t.name,
      others: all,
    },
  };
}
export function checkSequences(t: Timeline) {
  const all = sequenceMap(t),
    seen = new Set<string>(),
    pending = new Set<string>();
  if (Object.keys(all).length > 96)
    throw Error("В проекте допускается до 96 секвенций");
  function visit(id: string) {
    if (pending.size > 24) throw Error("Глубина вложений больше 24");
    if (pending.has(id)) throw Error("Циклическое вложение секвенций");
    if (seen.has(id)) return;
    if (!Object.hasOwn(all, id))
      throw Error("Вложенная секвенция отсутствует: " + id);
    pending.add(id);
    for (const c of all[id].clips) if (c.sequence) visit(c.sequence);
    pending.delete(id);
    seen.add(id);
  }
  for (const id of Object.keys(all)) visit(id);
}
export const mapLength = (r: Retime) => r.points.at(-1)!.at + 1;
export function sourceAt(c: Clip, local: number) {
  const r = c.retime;
  if (!r) return c.source + local;
  const at = c.source - r.origin + local,
    p = r.points;
  const hi = p.findIndex((v) => v.at > at);
  if (hi < 0) return p.at(-1)!.source;
  if (!hi) return p[0].source;
  const a = p[hi - 1],
    b = p[hi];
  return a.source + ((b.source - a.source) * (at - a.at)) / (b.at - a.at);
}
export function checkMap(c: Clip, limit: number) {
  const r = c.retime;
  if (!r) return;
  if (
    r.points[0].at !== 0 ||
    r.points.some(
      (p, i) => p.source >= limit || (i > 0 && p.at <= r.points[i - 1].at),
    )
  )
    throw Error(
      "Карта скорости должна начинаться с кадра 0 и содержать возрастающие позиции и доступные исходные кадры",
    );
  if (c.source < r.origin || c.source + c.duration > r.origin + mapLength(r))
    throw Error("Диапазон выходит за карту скорости");
}
const blankClip = {
  text: "",
  gain: 0,
  fadeIn: 0,
  fadeOut: 0,
  brightness: 0,
  contrast: 1,
  saturation: 1,
  fit: "contain",
  panX: 0,
  panY: 0,
  size: 7,
  color: "#ffffff",
} as const;
export function applySequence(
  t: Timeline,
  media: Media[],
  op: SequenceOp,
  empty: (v: unknown) => Timeline,
) {
  const current = sequenceId(t);
  const book = () =>
    (t.sequences ??= { active: current, projectName: t.name, others: {} });
  const all = () => sequenceMap(t);
  const editable = (clipId: string) => {
    const c = t.clips.find((c) => c.id === clipId);
    if (!c) throw Error("Клип отсутствует: " + clipId);
    if (t.tracks.find((v) => v.id === c.track)?.locked)
      throw Error("Дорожка заблокирована");
    return c;
  };
  if (op.op === "retime") {
    const c = editable(op.clip);
    if (!c.media && !c.sequence)
      throw Error("Выберите исходник или вложенную секвенцию");
    if (op.map) {
      c.retimeOriginal ??= { source: c.source, duration: c.duration };
      c.retime = op.map;
      c.source = op.map.origin;
      c.duration = mapLength(op.map);
    } else if (c.retime) {
      const fallback = {
        source: Math.round(sourceAt(c, 0)),
        duration: c.duration,
      };
      Object.assign(c, c.retimeOriginal ?? fallback);
      delete c.retime;
      delete c.retimeOriginal;
    }
    return;
  }
  if (op.op === "take") {
    const c = editable(op.clip),
      e = op.edit;
    if (!c.media || c.sequence || c.retime)
      throw Error("Дубли доступны на обычном клипе с исходником");
    c.takes ??= [
      {
        id: "original",
        name: "Первый дубль",
        media: c.media,
        source: c.source,
        duration: c.duration,
      },
    ];
    if (e.action === "add") {
      if (c.takes.some((k) => k.id === e.take.id) || c.takes.length >= 64)
        throw Error("ID дубля занят или достигнут предел 64");
      const m = media.find((m) => m.id === e.take.media);
      if (
        !m ||
        (m.kind !== "image" &&
          e.take.source + e.take.duration > Math.ceil(m.seconds * t.fps - 1e-7))
      )
        throw Error("Диапазон дубля выходит за пределы исходника");
      c.takes.push(e.take);
    } else {
      const take = c.takes.find((k) => k.id === e.id);
      if (!take) throw Error("Дубль отсутствует");
      if (e.action === "select") {
        if (c.duration > take.duration)
          throw Error("Выбранный дубль короче клипа");
        c.media = take.media;
        c.source = take.source;
        c.takeId = take.id;
      } else {
        if (e.id === (c.takeId ?? "original"))
          throw Error("Нельзя удалить активный дубль");
        c.takes = c.takes.filter((k) => k !== take);
      }
    }
    return;
  }
  const e = op.edit;
  if (e.action === "open") {
    const next = atSequence(t, e.id);
    for (const k of Object.keys(t)) delete (t as Record<string, unknown>)[k];
    Object.assign(t, next);
    return;
  }
  if (e.action === "rename") {
    if (e.id === current) t.name = e.name;
    else {
      const child = book().others[e.id];
      if (!child) throw Error("Секвенция отсутствует");
      child.name = e.name;
    }
    return;
  }
  if (e.action === "nest") {
    const child = all()[e.id];
    if (!child) throw Error("Секвенция отсутствует");
    const track = t.tracks.find((v) => v.id === e.track);
    if (!track || track.locked || track.kind === "title")
      throw Error("Выберите доступную видео- или звуковую дорожку");
    const source = e.source ?? 0,
      available = Math.ceil((endFrame(child) * t.fps) / child.fps - 1e-7),
      duration = e.duration ?? available - source;
    if (duration <= 0 || source + duration > available)
      throw Error("Участок пуст или выходит за вложенную секвенцию");
    book();
    t.clips.push({
      ...blankClip,
      id: e.clip,
      track: e.track,
      start: e.start,
      source,
      duration,
      sequence: e.id,
      media: null,
    });
    return;
  }
  if (
    Object.hasOwn(all(), e.id) ||
    ["__proto__", "constructor", "prototype"].includes(e.id)
  )
    throw Error("ID секвенции занят");
  if (e.action === "create") {
    const next = e.copy
      ? strip(structuredClone(t))
      : empty({
          name: e.name,
          width: t.width,
          height: t.height,
          fps: t.fps,
          ...(Object.hasOwn(t, "timebase")
            ? { timebase: Reflect.get(t, "timebase") }
            : {}),
        });
    next.name = e.name;
    book().others[e.id] = next;
    return;
  }
  const chosen = new Set(e.clips),
    clips = e.clips.map(editable),
    start = Math.min(...clips.map((c) => c.start)),
    end = Math.max(...clips.map((c) => c.start + c.duration));
  if (chosen.size !== clips.length) throw Error("Клип указан повторно");
  const linked = new Set(clips.map((c) => c.linkGroup).filter(Boolean));
  if (
    t.clips.some(
      (c) => c.linkGroup && linked.has(c.linkGroup) && !chosen.has(c.id),
    )
  )
    throw Error("Включите все связанные клипы");
  const indices = clips.map((c) =>
    t.tracks.findIndex((tr) => tr.id === c.track),
  );
  if (
    t.clips.some(
      (c) =>
        !chosen.has(c.id) &&
        c.start < end &&
        c.start + c.duration > start &&
        indices.some((i) => i <= t.tracks.findIndex((v) => v.id === c.track)) &&
        indices.some((i) => i >= t.tracks.findIndex((v) => v.id === c.track)),
    )
  )
    throw Error("Внутри группы есть невыбранный клип");
  const boundaries = (t.transitions ?? []).filter((v) =>
    [v.left, v.right].some((id) => id && chosen.has(id)),
  );
  if (
    boundaries.some((v) =>
      [v.left, v.right].some((id) => id && !chosen.has(id)),
    )
  )
    throw Error("Выберите обе стороны перехода");
  const child = strip(structuredClone(t));
  child.name = e.name;
  child.clips = clips.map((c) => ({ ...c, start: c.start - start }));
  child.transitions = boundaries;
  child.markers = [];
  delete child.speechEdits;
  delete child.multicam;
  delete child.scopeReference;
  const used = new Set(clips.map((c) => c.track));
  const lane =
    t.tracks.find((v) => used.has(v.id) && v.kind === "video") ??
    t.tracks.find((v) => used.has(v.id) && v.kind === "audio") ??
    t.tracks.find((v) => v.kind === "video" && !v.locked);
  if (!lane) throw Error("Нет подходящей дорожки для составного клипа");
  book().others[e.id] = child;
  t.clips = t.clips.filter((c) => !chosen.has(c.id));
  t.transitions = t.transitions?.filter((v) => !boundaries.includes(v));
  t.clips.push({
    ...blankClip,
    id: e.clip,
    track: lane.id,
    start,
    duration: end - start,
    source: 0,
    media: null,
    sequence: e.id,
  });
}

export function derivedSource(
  project: import("./model.ts").Project,
  c: Clip,
): Media | undefined {
  if (c.motion || c.composition || c.adjustment)
    return {
      id: "derived-" + c.id,
      name: c.text || (c.adjustment ? "Корректирующий клип" : "Композиция"),
      kind: "video",
      width: c.motion?.width ?? project.timeline.width,
      height: c.motion?.height ?? project.timeline.height,
      seconds: (c.motion?.durationFrames ?? c.duration) / project.timeline.fps,
      hasAudio: !!c.motion && motionAudioPlan(c.motion, project.timeline.fps, project.media).length>0,
      alpha: c.motion || c.composition ? "native" : undefined,
      derivedPreview: {
        clip: c.id,
        revision: project.revision,
        sequence: sequenceId(project.timeline),
      },
    };
  if (!c.sequence && !c.retime) return;
  const source = c.media
    ? project.media.find((m) => m.id === c.media)
    : undefined;
  const child = c.sequence
    ? sequenceMap(project.timeline)[c.sequence]
    : undefined;
  if (!source && !child) return;
  return {
    id: "derived-" + c.id,
    name: child?.name ?? source!.name,
    kind: source?.kind === "audio" ? "audio" : "video",
    alpha: child ? "native" : source?.alpha,
    width: child?.width ?? source!.width,
    height: child?.height ?? source!.height,
    seconds: c.retime
      ? mapLength(c.retime) / project.timeline.fps
      : endFrame(child!) / child!.fps,
    hasAudio: c.retime?.audio !== "mute" && (child ? true : source!.hasAudio),
    derivedPreview: {
      clip: c.id,
      revision: project.revision,
      sequence: sequenceId(project.timeline),
    },
  };
}
export function projectForMonitor(p: import("./model.ts").Project) {
  if (
    !p.timeline.clips.some(
      (c) => c.sequence || c.retime || c.composition || c.adjustment || c.motion,
    )
  )
    return p;
  const media = [...p.media];
  const clips = p.timeline.clips.map((c) => {
    const item = derivedSource(p, c);
    if (!item) return c;
    media.push(item);
    const origin =
      c.composition || c.adjustment ? c.source : (c.retime?.origin ?? 0);
    return {
      ...c,
      media: item.id,
      source: c.source - origin,
      effectTimeOffset: (c.effectTimeOffset ?? 0) + origin,
    };
  });
  return { ...p, media, timeline: { ...p.timeline, clips } };
}
