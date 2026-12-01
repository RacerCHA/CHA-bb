import { rescale } from "./timebase.ts";
import { sequenceMap, sourceAt } from "./sequences.ts";
import { z } from "zod";
import type { Clip, Media, Timeline, Track } from "./model.ts";
import { clipEnd, mediaLength, transitionWindow } from "./transitions.ts";
import { checkUnlocked, linkedClips } from "./precision.ts";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
  frame = z.number().int().min(0).max(5184000);
const marks = z.strictObject({
  in: frame.optional(),
  out: frame.min(1).optional(),
});
const patch = z.strictObject({ video: id.nullable(), audio: id.nullable() });
const resolution = z.enum([
  "sourceIn",
  "sourceOut",
  "sequenceIn",
  "sequenceOut",
  "fit",
]);
export const sequenceSchemas = [
  z.strictObject({ op: z.literal("sequenceRange"), range: marks.nullable() }),
  z.strictObject({
    op: z.literal("sourceMarks"),
    media: id,
    in: frame,
    out: frame.min(1),
  }),
  z.strictObject({ op: z.literal("sourcePatch"), patch }),
  z.strictObject({
    op: z.literal("sourceEdit"),
    kind: z.enum(["insert", "overwrite", "append", "replace", "top"]),
    media: id,
    at: frame,
    sourceIn: frame,
    sourceOut: frame.min(1),
    sourceCursor: frame.optional(),
    clip: id.optional(),
    patch: patch.optional(),
    resolve: resolution.optional(),
    id: id.optional(),
    audioId: id.optional(),
  }),
  z.strictObject({
    op: z.literal("rangeEdit"),
    kind: z.enum(["lift", "extract"]),
    in: frame.optional(),
    out: frame.optional(),
    tracks: z.array(id).min(1).max(64).optional(),
  }),
  z.strictObject({
    op: z.literal("edgeTrim"),
    id,
    edge: z.enum(["in", "out"]),
    delta: z.number().int().min(-5184000).max(5184000),
    linked: z.boolean(),
    roll: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal("groupEdit"),
    ids: z.array(id).min(1).max(10000),
    change: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("move"),
        delta: z.number().int().min(-5184000).max(5184000),
      }),
      z.strictObject({ kind: z.literal("remove") }),
      z.strictObject({
        kind: z.literal("gain"),
        gain: z.number().min(-60).max(12),
      }),
    ]),
  }),
] as const;
export type SequenceOp = z.infer<(typeof sequenceSchemas)[number]>;
export type SequenceRange = z.infer<typeof marks>;
export type SourcePatch = z.infer<typeof patch>;
export type SourceEdit = Extract<SequenceOp, { op: "sourceEdit" }>;
type Defaults = Omit<Clip, "id" | "track" | "start" | "duration">;
const uid = () => crypto.randomUUID();
const finish = (t: Timeline) => Math.max(0, ...t.clips.map(clipEnd));
export const sourcePatching = (t: Timeline): SourcePatch =>
  t.sourcePatch ?? {
    video: t.tracks.find((tr) => tr.kind === "video" && !tr.locked)?.id ?? null,
    audio: t.tracks.find((tr) => tr.kind === "audio" && !tr.locked)?.id ?? null,
  };
function lane(t: Timeline, id: string) {
  const tr = t.tracks.find((tr) => tr.id === id);
  if (!tr) throw Error("Дорожка отсутствует: " + id);
  return tr;
}
function getClip(t: Timeline, id: string) {
  const c = t.clips.find((c) => c.id === id);
  if (!c) throw Error("Клип отсутствует: " + id);
  return c;
}
function asset(media: Media[], id: string) {
  const m = media.find((m) => m.id === id);
  if (!m) throw Error("Исходник отсутствует");
  return m;
}
const checkRange = (a: number, b: number) => {
  if (b <= a) throw Error("OUT должен быть позже IN");
};
function checkPatch(t: Timeline, p: SourcePatch) {
  for (const kind of ["video", "audio"] as const)
    if (p[kind] && lane(t, p[kind]!).kind !== kind)
      throw Error("Патч V/A указывает на несовместимую дорожку");
}

export function matchFrame(
  t: Timeline,
  frame: number,
  selected?: string | null,
) {
  const at = (c: Clip) =>
    c.media &&
    c.start <= frame &&
    frame < clipEnd(c) &&
    !t.tracks.find((tr) => tr.id === c.track)?.muted;
  const c =
    t.clips.find((c) => c.id === selected && at(c)) ??
    [...t.tracks]
      .reverse()
      .filter((tr) => tr.targeted !== false)
      .flatMap((tr) => t.clips.filter((c) => c.track === tr.id && at(c)))[0];
  return c
    ? {
        id: c.id,
        media: c.media!,
        track: c.track,
        source: Math.round(sourceAt(c, frame - c.start)),
        frame,
      }
    : null;
}
export function sourceUsages(t: Timeline, media: string, cursor?: number) {
  return t.clips
    .filter((c) => c.media === media)
    .sort((a, b) => a.start - b.start || a.track.localeCompare(b.track))
    .map((c) => {
      const positions = new Set<number>(),
        bounds = [0, c.duration - 1];
      for (const p of c.retime?.points ?? []) {
        const local = p.at + c.retime!.origin - c.source;
        if (local > 0 && local < c.duration - 1) bounds.push(local);
      }
      bounds.sort((a, b) => a - b);
      const values = bounds.map((v) => Math.round(sourceAt(c, v)));
      if (cursor !== undefined)
        for (let i = 0; i < bounds.length - 1; i++) {
          let lo = bounds[i],
            hi = bounds[i + 1];
          const asc = values[i + 1] >= values[i];
          while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2),
              s = Math.round(sourceAt(c, mid));
            if (asc ? s >= cursor : s <= cursor) hi = mid;
            else lo = mid + 1;
          }
          if (Math.round(sourceAt(c, lo)) === cursor)
            positions.add(c.start + lo);
        }
      return {
        clip: c.id,
        track: c.track,
        start: c.start,
        end: clipEnd(c),
        sourceIn: Math.min(...values),
        sourceOut: Math.max(...values) + 1,
        match: [...positions][0] ?? null,
        matches: [...positions],
      };
    });
}
export function projectUsages(t: Timeline, media: string, cursor?: number) {
  return Object.entries(sequenceMap(t)).flatMap(([sequence, tl]) =>
    sourceUsages(
      tl,
      media,
      cursor === undefined ? undefined : rescale(cursor, t, tl),
    ).map((u) => ({
      ...u,
      sequence,
      sequenceName: tl.name,
      tcBase: { fps: tl.fps, timebase: tl.timebase },
      trackName: tl.tracks.find((v) => v.id === u.track)?.name ?? u.track,
    })),
  );
}
export function editWindow(t: Timeline, a: SourceEdit) {
  let start = a.at,
    source = a.sourceIn,
    length = a.sourceOut - a.sourceIn;
  checkRange(a.sourceIn, a.sourceOut);
  const r = t.sequenceRange ?? {};
  if (a.kind === "append") start = finish(t);
  else if (a.kind === "replace") {
    const destinations = a.patch ?? sourcePatching(t);
    const c = a.clip
      ? getClip(t, a.clip)
      : [destinations.video, destinations.audio]
          .map((tr) =>
            t.clips.find(
              (c) => c.track === tr && c.start <= a.at && a.at < clipEnd(c),
            ),
          )
          .find(Boolean);
    if (!c || a.at < c.start || a.at >= clipEnd(c) || !c.media)
      throw Error("Поставьте курсор на заменяемый клип");
    start = c.start;
    length = c.duration;
    source = (a.sourceCursor ?? a.sourceIn) - (a.at - start);
  } else if (r.in !== undefined && r.out !== undefined) {
    start = r.in;
    const seqLen = r.out - r.in;
    if (seqLen !== length) {
      if (!a.resolve)
        throw Error(
          "Четыре точки: исходник " +
            length +
            " к., секвенция " +
            seqLen +
            " к. Выберите точку для пересчёта.",
        );
      if (a.resolve === "sourceOut" || a.resolve === "fit") length = seqLen;
      if (a.resolve === "sourceIn") {
        source = a.sourceOut - seqLen;
        length = seqLen;
      }
      if (a.resolve === "sequenceIn") start = r.out - length;
    }
  } else if (r.in !== undefined) start = r.in;
  else if (r.out !== undefined) start = r.out - length;
  if (start < 0 || source < 0)
    throw Error("Монтаж выходит за начало исходника или секвенции");
  return { start, source, length };
}
function guardEdge(c: Clip, x: number) {
  if (
    c.start < x &&
    x < clipEnd(c) &&
    (x < c.start + c.fadeIn || x > clipEnd(c) - c.fadeOut)
  )
    throw Error("Граница монтажа внутри фейда");
}

type Piece = { clip: Clip; head: boolean; tail: boolean };
function spliceLanes(
  t: Timeline,
  tracks: Set<string>,
  start: number,
  end: number,
  shift: number,
) {
  const old = t.clips,
    parts = new Map<string, Piece[]>(),
    next: Clip[] = [];
  const transitions = (t.transitions ?? []).map((tr) => ({
    tr,
    ...transitionWindow(t, tr),
  }));
  for (const c of old) {
    let made: Piece[];
    if (!tracks.has(c.track) || clipEnd(c) <= start)
      made = [{ clip: c, head: true, tail: true }];
    else if (c.start >= end)
      made = [
        { clip: { ...c, start: c.start + shift }, head: true, tail: true },
      ];
    else {
      guardEdge(c, start);
      guardEdge(c, end);
      if (
        transitions.some(
          (w) =>
            (w.tr.left === c.id || w.tr.right === c.id) &&
            [start, end].some((x) => w.start < x && x < w.end),
        )
      )
        throw Error("Граница монтажа пересекает переход");
      made = [];
      if (c.start < start)
        made.push({
          clip: { ...c, duration: start - c.start, fadeOut: 0 },
          head: true,
          tail: false,
        });
      if (clipEnd(c) > end)
        made.push({
          clip: {
            ...c,
            id: made.length ? uid() : c.id,
            start: end + shift,
            source: c.source + end - c.start,
            duration: clipEnd(c) - end,
            fadeIn: 0,
          },
          head: false,
          tail: true,
        });
    }
    made.forEach((p) => next.push(p.clip));
    parts.set(c.id, made);
  }
  // Keep each complete A/V section linked. If only one stream was targeted, keep its sync-pair identity for future J/L trimming.
  const groups = new Map<string, Clip[]>();
  for (const c of next)
    if (c.linkGroup) {
      const g = groups.get(c.linkGroup) ?? [];
      g.push(c);
      groups.set(c.linkGroup, g);
    }
  for (const [group, clips] of groups) {
    const rows = new Map<string, Clip[]>();
    for (const c of clips) {
      const key = c.start + "/" + c.duration;
      const peers = rows.get(key) ?? [];
      peers.push(c);
      rows.set(key, peers);
    }
    if (rows.size === 1 && clips.length >= 2) continue;
    let retained = false;
    for (const peers of rows.values()) {
      const newGroup =
        peers.length > 1 ? (retained ? uid() : group) : undefined;
      for (const c of peers) {
        if (c.linkGroup === newGroup) continue;
        if (lane(t, c.track).locked)
          throw Error(
            "Связанная дорожка заблокирована. Снимите связь перед раздельным монтажом.",
          );
        delete c.linkGroup;
        if (newGroup) c.linkGroup = newGroup;
      }
      if (newGroup) retained = true;
    }
  }
  t.clips = next;
  if (t.transitions)
    t.transitions = t.transitions.flatMap((tr) => {
      const left = tr.left && parts.get(tr.left)?.find((p) => p.tail)?.clip.id,
        right = tr.right && parts.get(tr.right)?.find((p) => p.head)?.clip.id;
      if ((tr.left && !left) || (tr.right && !right)) return [];
      return [
        { ...tr, ...(left ? { left } : {}), ...(right ? { right } : {}) },
      ];
    });
}
function topLane(
  t: Timeline,
  kind: "audio" | "video",
  at: number,
  end: number,
  patch: string,
) {
  const index = t.tracks.findIndex((tr) => tr.id === patch);
  const occupied = t.tracks.reduce(
    (last, tr, i) =>
      tr.kind === kind &&
      !tr.muted &&
      t.clips.some((c) => c.track === tr.id && c.start < end && clipEnd(c) > at)
        ? i
        : last,
    -1,
  );
  const available = t.tracks.find(
    (tr, i) =>
      i >= index &&
      i > occupied &&
      tr.kind === kind &&
      !tr.locked &&
      !tr.muted &&
      !t.clips.some(
        (c) => c.track === tr.id && c.start < end && clipEnd(c) > at,
      ),
  );
  if (available) return available.id;
  const tr: Track = {
    id: uid(),
    name:
      (kind === "video" ? "V" : "A") +
      (t.tracks.filter((tr) => tr.kind === kind).length + 1) +
      " · Наложение",
    kind,
    locked: false,
    muted: false,
  };
  const after = t.tracks.reduce(
    (prev, v, i) => (v.kind === kind ? i : prev),
    -1,
  );
  t.tracks.splice(after + 1, 0, tr);
  return tr.id;
}
function insertSource(
  t: Timeline,
  media: Media[],
  a: SourceEdit,
  base: Defaults,
) {
  const m = asset(media, a.media),
    p = a.patch ?? sourcePatching(t);
  checkPatch(t, p);
  const { start, source, length } = editWindow(t, a),
    end = start + length;
  const fit =
    a.resolve === "fit" &&
    a.kind !== "append" &&
    a.kind !== "replace" &&
    t.sequenceRange?.in !== undefined &&
    t.sequenceRange?.out !== undefined &&
    length !== a.sourceOut - a.sourceIn;
  const retime = fit
    ? {
        origin: source,
        points:
          length === 1
            ? [{ at: 0, source }]
            : [
                { at: 0, source },
                { at: length - 1, source: a.sourceOut - 1 },
              ],
        audio: "preservePitch" as const,
        interpolation: "nearest" as const,
      }
    : undefined;
  if (
    m.kind !== "image" &&
    (fit ? a.sourceOut : source + length) > mediaLength(m, t.fps)
  )
    throw Error("Недостаточно исходных кадров");
  const routes = [...(["video", "audio"] as const)]
    .filter(
      (kind) => p[kind] && (kind === "video" ? m.kind !== "audio" : m.hasAudio),
    )
    .map((kind) => ({ kind, track: p[kind]! }));
  if (!routes.length)
    throw Error("Подключите поток исходника к дорожке V или A");
  if (
    a.kind === "replace" &&
    a.clip &&
    !routes.some((r) => r.track === getClip(t, a.clip!).track)
  )
    throw Error("Соедините источник с дорожкой заменяемого клипа");
  for (const r of routes) {
    if (a.kind === "top") r.track = topLane(t, r.kind, start, end, r.track);
    else if (lane(t, r.track).locked)
      throw Error("Назначенная дорожка заблокирована");
  }
  const ids = new Set(routes.map((r) => r.track));
  const group = routes.length === 2 ? uid() : undefined;
  const exact =
    a.kind === "replace"
      ? new Map(
          t.clips
            .filter(
              (c) =>
                ids.has(c.track) && c.start === start && clipEnd(c) === end,
            )
            .map((c) => [c.track, c]),
        )
      : new Map<string, Clip>();
  if (a.kind === "insert") {
    for (const tr of t.tracks)
      if (!tr.locked && tr.syncLock !== false) ids.add(tr.id);
    spliceLanes(t, ids, start, start, length);
  } else if (a.kind !== "top" && a.kind !== "append")
    spliceLanes(
      t,
      new Set([...ids].filter((id) => !exact.has(id))),
      start,
      end,
      0,
    );
  for (const [index, r] of routes.entries()) {
    const c = exact.get(r.track);
    if (c) {
      const delta = source - c.source;
      if (c.curves && delta)
        c.curves = Object.fromEntries(
          Object.entries(c.curves).map(([k, v]) => [
            k,
            v!.map((key) => ({ ...key, frame: key.frame + delta })),
          ]),
        );
      delete c.retime;
      delete c.takes;
      delete c.takeId;
      Object.assign(c, { media: m.id, source, audioMuted: r.kind === "video" });
      continue;
    }
    t.clips.push({
      ...base,
      id: (index === 0 ? a.id : a.audioId) ?? uid(),
      track: r.track,
      media: m.id,
      source,
      start,
      duration: length,
      ...(retime ? { retime } : {}),
      ...(r.kind === "video" ? { audioMuted: true } : {}),
      ...(group && !exact.size ? { linkGroup: group } : {}),
    });
  }
}
function pairMembers(t: Timeline, c: Clip) {
  return c.linkGroup
    ? linkedClips(t, c)
    : c.syncPair
      ? t.clips.filter((p) => p.syncPair === c.syncPair)
      : [c];
}
function separate(t: Timeline, c: Clip) {
  if (!c.linkGroup) return;
  const peers = linkedClips(t, c),
    group = c.linkGroup;
  checkUnlocked(t, peers);
  for (const p of peers) {
    p.syncPair = group;
    delete p.linkGroup;
  }
}
function trimEdge(t: Timeline, a: Extract<SequenceOp, { op: "edgeTrim" }>) {
  const c = getClip(t, a.id),
    members = a.linked ? pairMembers(t, c) : [c],
    jobs = new Map<Clip, "in" | "out">();
  for (const p of members) {
    jobs.set(p, a.edge);
    if (a.roll) {
      const other = t.clips.find(
        (n) =>
          n.track === p.track &&
          (a.edge === "in" ? clipEnd(n) === p.start : n.start === clipEnd(p)),
      );
      if (!other)
        throw Error(
          "Для ролла нужна смежная склейка на каждой участвующей дорожке",
        );
      jobs.set(other, a.edge === "in" ? "out" : "in");
    }
  }
  checkUnlocked(t, [...jobs.keys()]);
  for (const p of jobs.keys())
    if (p.linkGroup && linkedClips(t, p).some((peer) => !jobs.has(peer)))
      separate(t, p);
  for (const [p, edge] of jobs) {
    if (edge === "in") {
      p.start += a.delta;
      p.source += a.delta;
      p.duration -= a.delta;
    } else p.duration += a.delta;
  }
}
export function applySequenceEdit(
  t: Timeline,
  media: Media[],
  a: SequenceOp,
  base: Defaults,
) {
  switch (a.op) {
    case "sequenceRange":
      if (a.range?.in !== undefined && a.range.out !== undefined)
        checkRange(a.range.in, a.range.out);
      if (a.range) t.sequenceRange = a.range;
      else delete t.sequenceRange;
      return;
    case "sourceMarks": {
      const m = asset(media, a.media);
      checkRange(a.in, a.out);
      if (m.kind !== "image" && a.out > mediaLength(m, t.fps))
        throw Error("Метка за концом исходника");
      (t.sourceMarks ??= {})[m.id] = { in: a.in, out: a.out };
      return;
    }
    case "sourcePatch":
      checkPatch(t, a.patch);
      t.sourcePatch = a.patch;
      return;
    case "sourceEdit":
      insertSource(t, media, a, base);
      return;
    case "edgeTrim":
      trimEdge(t, a);
      return;
    case "rangeEdit": {
      const start = a.in ?? t.sequenceRange?.in,
        end = a.out ?? t.sequenceRange?.out;
      if (start === undefined || end === undefined)
        throw Error("Поставьте IN и OUT секвенции");
      checkRange(start, end);
      const picked = a.tracks
        ? a.tracks.map((id) => lane(t, id))
        : t.tracks.filter((tr) => tr.targeted !== false);
      const ids = new Set(picked.filter((tr) => !tr.locked).map((tr) => tr.id));
      if (!ids.size) throw Error("Выберите участвующие дорожки без замка");
      if (a.kind === "extract")
        for (const tr of t.tracks)
          if (!tr.locked && tr.syncLock !== false) ids.add(tr.id);
      spliceLanes(t, ids, start, end, a.kind === "extract" ? start - end : 0);
      return;
    }
    case "groupEdit": {
      const cs = [
        ...new Set(a.ids.flatMap((id) => linkedClips(t, getClip(t, id)))),
      ];
      checkUnlocked(t, cs);
      const ch = a.change;
      if (ch.kind === "move") for (const c of cs) c.start += ch.delta;
      else if (ch.kind === "gain")
        for (const c of cs) {
          if (!media.find((m) => m.id === c.media)?.hasAudio)
            throw Error("Не у всех клипов есть звук");
          c.gain = ch.gain;
        }
      else {
        const ids = new Set(cs.map((c) => c.id));
        t.clips = t.clips.filter((c) => !ids.has(c.id));
        if (t.transitions)
          t.transitions = t.transitions.filter(
            (tr) => !ids.has(tr.left ?? "") && !ids.has(tr.right ?? ""),
          );
      }
    }
  }
}
