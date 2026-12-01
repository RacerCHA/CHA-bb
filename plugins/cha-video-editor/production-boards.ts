import { randomUUID } from "node:crypto";
import type { Project, Operation, Timeline } from "./model.ts";
import { applyOperations } from "./timeline.ts";
import { atSequence, sequenceId, sequenceMap } from "./sequences.ts";
import {
  checkedSpan,
  detectCuts,
  shotObservations,
} from "./production-reference.ts";
import type {
  ProductionRequest,
  ProductionState,
  Shot,
  SourceSpan,
} from "./production-model.ts";

export type Board = ProductionState["boards"][number];
export function getItem<T extends { id: string }>(list: T[], id: string): T {
  const found = list.find((item) => item.id === id);
  if (!found) throw Error("Объект отсутствует: " + id);
  return found;
}
export function newId(list: { id: string }[], id: string) {
  if (list.some((v) => v.id === id)) throw Error("ID уже занят: " + id);
}
export function newShot(source: SourceSpan): Shot {
  return {
    id: randomUUID(),
    source,
    text: "",
    movement: "",
    accent: "",
    pause: "",
    sound: "",
  };
}
export function scriptBoard(
  p: Project,
  a: Extract<ProductionRequest, { action: "board" }>,
  slate: string,
): Board {
  const fps = p.timeline.fps;
  const lines = a.brief
    .trim()
    .split(/(?:\n+|(?<=[.!?])\s+)/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const scenes: {
    text: string;
    duration: number;
    accent?: string;
    pause?: string;
    movement?: string;
    sound?: string;
  }[] =
    a.scenes ??
    lines.map((text) => ({
      text,
      duration: Math.round(fps * Math.min(14, Math.max(1.5, text.length / 15))),
    }));
  if (!scenes.length || scenes.length > 100)
    throw Error("Для раскадровки задайте от одного до ста планов в брифе");
  const shots = scenes.map((s) => ({
    ...newShot({ media: slate, first: 0, last: s.duration }),
    text: s.text,
    movement: s.movement ?? "",
    accent: s.accent ?? "",
    pause: s.pause ?? "",
    sound: s.sound ?? "",
  }));
  return {
    id: a.id,
    name: a.name,
    brief: a.brief,
    route: "brief",
    fps,
    reference: [],
    shots,
  };
}
export async function direct(
  p: Project,
  a: Extract<ProductionRequest, { action: "board" }>,
  resolve: (id: string) => string,
  signal: AbortSignal,
): Promise<Board> {
  const fps = p.timeline.fps,
    shots: Shot[] = [];
  for (const ref of a.reference) checkedSpan(p, ref);
  const total = a.sources.reduce((sum, s) => sum + s.last - s.first, 0);
  let consumed = 0;
  const projectFrame = (f: number, from: SourceSpan, to: SourceSpan) =>
    to.first +
    Math.round(
      ((f - from.first) * (to.last - to.first)) / (from.last - from.first),
    );
  for (const [i, s] of a.sources.entries()) {
    checkedSpan(p, s);
    let ref = a.reference[i];
    if (a.reference.length === 1 && a.sources.length > 1) {
      const reel = a.reference[0];
      if (reel.last - reel.first < a.sources.length)
        throw Error("В выбранном референсе меньше кадров, чем исходных планов");
      // Reserve one frame for every plan, divide the remaining frames proportionally.
      const spare = reel.last - reel.first - a.sources.length;
      const first = reel.first + i + Math.round((consumed * spare) / total);
      consumed += s.last - s.first;
      ref = {
        ...reel,
        first,
        last: reel.first + i + 1 + Math.round((consumed * spare) / total),
      };
    }
    const basis = ref && a.route === "recreate" ? ref : s;
    const cuts =
      a.detect && checkedSpan(p, basis).kind === "video"
        ? await detectCuts(resolve(basis.media), basis, fps, signal)
        : [basis.first, basis.last];
    let previous = s.first,
      previousRef = ref?.first ?? 0;
    for (let j = 1; j < cuts.length; j++) {
      const last = projectFrame(cuts[j], basis, s);
      if (last <= previous) continue;
      const shot = newShot({ ...s, first: previous, last });
      previous = last;
      if (ref) {
        const refLast = projectFrame(cuts[j], basis, ref);
        shot.reference = {
          ...ref,
          first: Math.min(ref.last - 1, previousRef),
          last: Math.max(Math.min(ref.last, previousRef + 1), refLast),
        };
        previousRef = refLast;
      }
      const probe = shot.reference ?? shot.source,
        asset = checkedSpan(p, probe);
      Object.assign(
        shot,
        await shotObservations(
          resolve(asset.id),
          probe,
          fps,
          asset.hasAudio,
          asset.kind,
          signal,
        ),
      );
      if (j > 1) shot.accent = "Обнаруженная склейка · кадр " + cuts[j - 1];
      shots.push(shot);
    }
  }
  return {
    id: a.id,
    name: a.name,
    brief: a.brief,
    route: a.route,
    shots,
    fps,
    reference: a.reference,
  };
}
export function capture(
  p: Project,
  a: Extract<ProductionRequest, { action: "captureBoard" }>,
): Board {
  const t = p.timeline,
    tracks = new Set(
      t.tracks.filter((v) => v.kind === "video" && !v.muted).map((v) => v.id),
    ),
    shots: Shot[] = [];
  for (const clip of [...t.clips].sort((a, b) => a.start - b.start)) {
    if (!clip.media || !tracks.has(clip.track)) continue;
    if (clip.retime)
      throw Error(
        "Для шаблона с переменной скоростью используйте пакет редактируемой секвенции",
      );
    const shot = newShot({
      media: clip.media,
      first: clip.source,
      last: clip.source + clip.duration,
    });
    shot.text = t.clips
      .filter(
        (c) =>
          t.tracks.some((tr) => tr.id === c.track && tr.kind === "title") &&
          c.start < clip.start + clip.duration &&
          c.start + c.duration > clip.start,
      )
      .map((c) => c.text)
      .join("\n");
    shot.accent = t.markers
      .filter(
        (m) => m.frame >= clip.start && m.frame < clip.start + clip.duration,
      )
      .map((m) => m.label)
      .join(" · ");
    shot.sound = t.clips
      .filter(
        (c) =>
          t.tracks.some((tr) => tr.id === c.track && tr.kind === "audio") &&
          c.start < clip.start + clip.duration &&
          c.start + c.duration > clip.start,
      )
      .map((c) => p.media.find((m) => m.id === c.media)?.name ?? c.text)
      .join(", ");
    shots.push(shot);
  }
  if (!shots.length) throw Error("В активной секвенции нет исходных планов");
  return {
    id: a.id,
    name: a.name,
    brief: a.brief,
    route: "toTemplate",
    shots,
    fps: t.fps,
    reference: [],
    origin: p.id + "/" + sequenceId(t) + "@" + p.revision,
  };
}
function addShot(p: Project, shot: Shot, start: number): Operation[] {
  const s = shot.source,
    m = checkedSpan(p, s),
    duration = s.last - s.first,
    base = { start, duration, source: s.first, media: s.media };
  const ops: Operation[] = [
    {
      op: "add",
      clip: {
        ...base,
        id: shot.id,
        track: m.kind === "audio" ? "a1" : "v1",
        audioMuted: m.kind !== "audio",
      },
    },
  ];
  if (m.kind !== "audio" && m.hasAudio)
    ops.push({ op: "add", clip: { ...base, id: "a-" + shot.id, track: "a1" } });
  if (shot.text.trim())
    ops.push({
      op: "add",
      clip: {
        id: "t-" + shot.id,
        start,
        duration,
        track: "t1",
        text: shot.text,
      },
    });
  if (shot.accent.trim())
    ops.push({
      op: "marker",
      frame: start,
      label: shot.accent.slice(0, 160),
      id: "m-" + shot.id,
    });
  return ops;
}
export function assembleBoard(p: Project, b: Board, id: string) {
  if (b.sequence) throw Error("Раскадровка уже связана с секвенцией");
  if (b.fps !== p.timeline.fps)
    throw Error("Для этой раскадровки нужна исходная частота кадров");
  let t = p.timeline;
  if (Object.hasOwn(sequenceMap(t), id)) {
    t = atSequence(t, id);
    if (t.clips.length) throw Error("Выберите новую или пустую секвенцию");
  } else
    t = applyOperations(t, p.media, [
      { op: "sequence", edit: { action: "create", id, name: b.name } },
      { op: "sequence", edit: { action: "open", id } },
    ]);
  let f = 0;
  const ops = b.shots.flatMap((s) => {
    const edits = addShot({ ...p, timeline: t }, s, f);
    f += s.source.last - s.source.first;
    return edits;
  });
  if (ops.length) t = applyOperations(t, p.media, ops);
  b.sequence = id;
  return t;
}
export function patchShot(
  p: Project,
  b: Board,
  id: string,
  patch: Partial<Omit<Shot, "id">>,
) {
  const s = getItem(b.shots, id),
    active = sequenceId(p.timeline);
  if (patch.source) checkedSpan(p, patch.source, b.fps);
  if (patch.reference) checkedSpan(p, patch.reference, b.fps);
  Object.assign(s, patch);
  if (!b.sequence) return p.timeline;
  let t = atSequence(p.timeline, b.sequence);
  const c = getItem(t.clips, id),
    ops: Operation[] = [];
  if (patch.source) {
    const m = checkedSpan(p, patch.source, b.fps);
    if (c.duration !== s.source.last - s.source.first)
      throw Error(
        "Для замены одного плана сохраните его длительность в кадрах",
      );
    if (
      m.kind === "audio" &&
      t.tracks.find((tr) => tr.id === c.track)?.kind !== "audio"
    )
      throw Error("Для видеоплана нужен визуальный исходник");
    ops.push({
      op: "change",
      id,
      patch: { media: m.id, source: s.source.first },
    });
  }
  if (patch.text !== undefined) {
    const title = t.clips.find((x) => x.id === "t-" + id);
    if (title && s.text.trim())
      ops.push({ op: "change", id: title.id, patch: { text: s.text } });
    else if (title) ops.push({ op: "remove", id: title.id });
    else if (s.text.trim())
      ops.push({
        op: "add",
        clip: {
          id: "t-" + id,
          track: "t1",
          text: s.text,
          start: c.start,
          duration: c.duration,
        },
      });
  }
  if (patch.accent !== undefined) {
    if (t.markers.some((m) => m.id === "m-" + id))
      ops.push({ op: "removeMarker", id: "m-" + id });
    if (s.accent.trim())
      ops.push({
        op: "marker",
        id: "m-" + id,
        frame: c.start,
        label: s.accent.slice(0, 160),
      });
  }
  if (ops.length) t = applyOperations(t, p.media, ops);
  return active === b.sequence ? t : atSequence(t, active);
}
export function reorder(p: Project, b: Board, ids: string[]): Timeline {
  if (ids.length !== b.shots.length || new Set(ids).size !== ids.length)
    throw Error("Передайте все ID планов ровно один раз");
  b.shots = ids.map((id) => getItem(b.shots, id));
  if (!b.sequence) return p.timeline;
  const active = sequenceId(p.timeline),
    t = atSequence(p.timeline, b.sequence),
    ops: Operation[] = [];
  let cursor = Math.min(...b.shots.map((s) => getItem(t.clips, s.id).start));
  for (const shot of b.shots) {
    const c = getItem(t.clips, shot.id);
    for (const item of [
      c,
      t.clips.find((v) => v.id === "t-" + c.id),
      t.clips.find((v) => v.id === "a-" + c.id),
    ])
      if (item)
        ops.push({
          op: "change",
          id: item.id,
          patch: { start: cursor + item.start - c.start },
        });
    const m = t.markers.find((v) => v.id === "m-" + c.id);
    if (m)
      ops.push(
        { op: "removeMarker", id: m.id },
        { op: "marker", id: m.id, label: m.label, frame: cursor },
      );
    cursor += c.duration;
  }
  const next = applyOperations(t, p.media, ops);
  return active === b.sequence ? next : atSequence(next, active);
}
