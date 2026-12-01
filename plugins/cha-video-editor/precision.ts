import { z } from "zod";
import type { Clip, Media, Timeline } from "./model.ts";
import {
  clipEnd,
  mediaLength,
  transitionWindow,
  validateTransitions,
} from "./transitions.ts";

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const shift = z.number().int().min(-5184000).max(5184000);
const transitionSchema = z.strictObject({
  id: key,
  kind: z.enum(["dissolve", "dipBlack", "fadeIn", "fadeOut", "audioCrossfade"]),
  left: key.optional(),
  right: key.optional(),
  duration: z.number().int().min(1).max(5184000),
  alignment: z.enum(["start", "center", "end"]),
});
export const precisionSchemas = [
  z.strictObject({
    op: z.literal("roll"),
    id: key,
    edge: z.enum(["in", "out"]),
    delta: shift,
  }),
  z.strictObject({ op: z.literal("slip"), id: key, delta: shift }),
  z.strictObject({ op: z.literal("slide"), id: key, delta: shift }),
  z.strictObject({
    op: z.literal("link"),
    ids: z.array(key).min(2).max(64),
    group: key.optional(),
  }),
  z.strictObject({ op: z.literal("unlink"), id: key }),
  z.strictObject({ op: z.literal("transition"), transition: transitionSchema }),
  z.strictObject({ op: z.literal("removeTransition"), id: key }),
] as const;
export type PrecisionOperation = z.infer<(typeof precisionSchemas)[number]>;
export type TrimOperation = Extract<PrecisionOperation, { delta: number }>;
export type TrimMode = TrimOperation["op"];
export type Edge = "in" | "out";
export function trimOperation(
  mode: TrimMode,
  id: string,
  edge: Edge,
  delta: number,
): TrimOperation {
  return mode === "roll"
    ? { op: mode, id, edge, delta }
    : { op: mode, id, delta };
}
function getClip(t: Timeline, id: string) {
  const c = t.clips.find((c) => c.id === id);
  if (!c) throw Error("Клип отсутствует");
  return c;
}
export function linkedClips(t: Timeline, c: Clip) {
  return c.linkGroup
    ? t.clips.filter((peer) => peer.linkGroup === c.linkGroup)
    : [c];
}
export function checkUnlocked(t: Timeline, clips: Clip[]) {
  const locked = new Set(t.tracks.filter((x) => x.locked).map((x) => x.id));
  if (clips.some((c) => locked.has(c.track)))
    throw Error("Одна из затронутых дорожек заблокирована");
}
export function neighbors(t: Timeline, c: Clip) {
  let previous: Clip | undefined, next: Clip | undefined;
  for (const other of t.clips) {
    if (other.id === c.id || other.track !== c.track) continue;
    if (clipEnd(other) === c.start) previous = other;
    if (other.start === clipEnd(c)) next = other;
  }
  return { previous, next };
}
export function unlinkGroup(t: Timeline, c: Clip) {
  if (!c.linkGroup&&!c.syncPair) return;
  const peers = c.linkGroup?linkedClips(t,c):t.clips.filter(p=>p.syncPair===c.syncPair);
  checkUnlocked(t, peers);
  for (const peer of peers){delete peer.linkGroup;delete peer.syncPair;}
}
export function validateLinks(t: Timeline) {
  const groups = new Map<string, Clip[]>();
  for (const c of t.clips)
    if (c.linkGroup) {
      const group = groups.get(c.linkGroup) ?? [];
      group.push(c);
      groups.set(c.linkGroup, group);
    }
  for (const group of groups.values()) {
    if (
      group.length < 2 ||
      new Set(group.map((c) => c.track)).size !== group.length ||
      group.some(
        (c) => c.start !== group[0].start || c.duration !== group[0].duration,
      )
    )
      throw Error(
        "Связанные клипы должны занимать один интервал на разных дорожках",
      );
  }
}
type Adjustment = "start" | "end" | "move" | "source";

/** Build the complete edit set before touching any geometry, including unlinked neighbours of linked A/V. */
function editSet(t: Timeline, media: Media[], a: TrimOperation) {
  const c = getClip(t, a.id),
    jobs = new Map<Clip, Adjustment>();
  const assets = new Map(media.map((m) => [m.id, m]));
  const schedule = (item: Clip, kind: Adjustment) => {
    const previous = jobs.get(item);
    if (previous && previous !== kind)
      throw Error("Несовместимые связанные границы");
    jobs.set(item, kind);
  };
  const edge = (item: Clip, limit: number) => {
    const pending = [item];
    while (pending.length) {
      const current = pending.pop()!;
      const kind =
        current.start === limit
          ? "start"
          : clipEnd(current) === limit
            ? "end"
            : null;
      if (!kind) throw Error("Связанные клипы имеют разные монтажные точки");
      if (jobs.get(current) === kind) continue;
      schedule(current, kind);
      const n = neighbors(t, current);
      const opposite = kind === "start" ? n.previous : n.next;
      if (opposite) pending.push(opposite);
      for (const peer of linkedClips(t, current))
        if (peer !== current) pending.push(peer);
    }
  };
  switch (a.op) {
    case "slip":
      for (const item of linkedClips(t, c)) {
        const asset = item.media ? assets.get(item.media) : undefined;
        if (!asset || asset.kind === "image")
          throw Error("Slip доступен для видео и аудио с исходным временем");
        schedule(item, "source");
      }
      break;
    case "roll": {
      const n = neighbors(t, c);
      if (!(a.edge === "in" ? n.previous : n.next))
        throw Error(
          "Для Roll нужен соседний клип вплотную к выбранной границе",
        );
      edge(c, a.edge === "in" ? c.start : clipEnd(c));
      break;
    }
    case "slide": {
      const n = neighbors(t, c);
      if (!n.previous && !n.next)
        throw Error(
          "Для Slide нужен клип, примыкающий хотя бы с одной стороны",
        );
      const moving = new Set(linkedClips(t, c));
      for (const item of moving) schedule(item, "move");
      // Move the linked group as one. Trim adjacent clips and their counterparts on the same side of each cut.
      for (const item of moving) {
        const n = neighbors(t, item);
        for (const [neighbor, kind] of [
          [n.previous, "end"],
          [n.next, "start"],
        ] as const)
          if (neighbor) {
            for (const peer of linkedClips(t, neighbor))
              if (!moving.has(peer)) schedule(peer, kind);
          }
      }
      break;
    }
  }
  checkUnlocked(t, [...jobs.keys()]);
  return { jobs, assets };
}

function projectDelta(
  t: Timeline,
  set: ReturnType<typeof editSet>,
  delta: number,
): Timeline {
  const clips = t.clips.map((c) => {
    const change = set.jobs.get(c);
    if (!change) return c;
    const next = { ...c };
    switch (change) {
      case "start":
        next.start += delta;
        next.duration -= delta;
        next.source += delta;
        break;
      case "end":
        next.duration += delta;
        break;
      case "move":
        next.start += delta;
        break;
      case "source":
        next.source += delta;
        break;
    }
    const m = c.media ? set.assets.get(c.media) : undefined;
    if (!m || m.kind === "image") next.source = Math.max(0, next.source);
    if (
      next.duration < 1 ||
      next.start < 0 ||
      clipEnd(next) > 86400 * t.fps ||
      next.source < 0 ||
      (m &&
        m.kind !== "image" &&
        next.source + next.duration > mediaLength(m, t.fps))
    )
      throw Error("Достигнута граница клипа или исходника");
    if (next.fadeIn + next.fadeOut > next.duration)
      throw Error("Границы фейда ограничивают подрезку");
    return next;
  });
  const next = { ...t, clips },
    ends = new Map<string, number>();
  for (const c of clips.slice().sort((a, b) => a.start - b.start)) {
    if (c.start < (ends.get(c.track) ?? 0))
      throw Error("Подрезка пересекает соседний клип");
    ends.set(c.track, clipEnd(c));
  }
  validateLinks(next);
  validateTransitions(next, [...set.assets.values()]);
  return next;
}
export function previewTrim(t: Timeline, media: Media[], a: TrimOperation) {
  return projectDelta(t, editSet(t, media, a), a.delta);
}
export function trimLimits(t: Timeline, media: Media[], a: TrimOperation) {
  const set = editSet(t, media, a);
  const distance = (dir: 1 | -1) => {
    let lo = 0,
      hi = 86400 * t.fps;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      try {
        projectDelta(t, set, mid * dir);
        lo = mid;
      } catch {
        hi = mid - 1;
      }
    }
    return lo * dir;
  };
  return { min: distance(-1), max: distance(1) };
}
/** All mutations happen within applyOperations' private snapshot, followed by shared validation. */
export function applyPrecision(
  t: Timeline,
  media: Media[],
  a: PrecisionOperation,
) {
  switch (a.op) {
    case "roll":
    case "slide":
    case "slip":
      t.clips = previewTrim(t, media, a).clips;
      break;
    case "link": {
      if (new Set(a.ids).size !== a.ids.length)
        throw Error("Клип повторяется в группе");
      const picked = a.ids.map((id) => getClip(t, id));
      const members = [...new Set(picked.flatMap((c) => linkedClips(t, c)))];
      checkUnlocked(t, members);
      const group =
        a.group ??
        picked.find((c) => c.linkGroup)?.linkGroup ??
        crypto.randomUUID();
      if (t.clips.some((c) => c.linkGroup === group && !members.includes(c)))
        throw Error("ID группы уже используется");
      for (const c of members){c.linkGroup = group;delete c.syncPair;}
      validateLinks(t);
      break;
    }
    case "unlink":
      unlinkGroup(t, getClip(t, a.id));
      break;
    case "transition": {
      const old = t.transitions?.find((x) => x.id === a.transition.id);
      for (const tr of [old, a.transition])
        if (tr) {
          const { left, right } = transitionWindow(t, tr);
          checkUnlocked(t, [left, right].filter(Boolean) as Clip[]);
        }
      t.transitions = (t.transitions ?? [])
        .filter((x) => x.id !== a.transition.id)
        .concat(a.transition);
      break;
    }
    case "removeTransition": {
      const tr = t.transitions?.find((tr) => tr.id === a.id);
      if (!tr) throw Error("Переход отсутствует");
      const { left, right } = transitionWindow(t, tr);
      checkUnlocked(t, [left, right].filter(Boolean) as Clip[]);
      t.transitions = t.transitions!.filter((tr) => tr.id !== a.id);
      break;
    }
  }
}
