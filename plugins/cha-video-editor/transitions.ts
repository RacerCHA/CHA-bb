import {mediaFrameCount} from "./timebase.ts";
import type { Clip, Media, Project, Timeline } from "./model.ts";

export type TransitionKind =
  | "dissolve"
  | "dipBlack"
  | "fadeIn"
  | "fadeOut"
  | "audioCrossfade";
export type Alignment = "start" | "center" | "end";
export type TimelineTransition = {
  id: string;
  kind: TransitionKind;
  left?: string;
  right?: string;
  duration: number;
  alignment: Alignment;
};
export const transitionNames: Record<TransitionKind, string> = {
  dissolve: "Перекрёстный наплыв",
  dipBlack: "Через чёрный",
  fadeIn: "Из чёрного",
  fadeOut: "В чёрный",
  audioCrossfade: "Кроссфейд звука",
};
export const clipEnd = (c: Clip) => c.start + c.duration;
export const mediaLength = (m: Media, fps: number) =>
  Math.max(1, mediaFrameCount(m,fps));

export function transitionWindow(
  t: Timeline,
  tr: TimelineTransition,
  byId?: ReadonlyMap<string, Clip>,
) {
  const find = (id?: string) =>
    id ? (byId ? byId.get(id) : t.clips.find((c) => c.id === id)) : undefined;
  const left = find(tr.left),
    right = find(tr.right);
  if ((tr.left && !left) || (tr.right && !right) || (!right && !left))
    throw Error("Клип перехода отсутствует");
  const cut = right?.start ?? clipEnd(left!);
  const before =
    tr.alignment === "start"
      ? 0
      : tr.alignment === "end"
        ? tr.duration
        : Math.floor(tr.duration / 2);
  const after = tr.duration - before;
  return {
    left,
    right,
    track: (right ?? left)!.track,
    start: cut - before,
    end: cut + after,
    cut,
    before,
    after,
  };
}

export function validateTransitions(t: Timeline, media: Media[]) {
  if (!t.transitions?.length) return;
  const byId = new Map(t.clips.map((c) => [c.id, c]));
  const ids = new Set<string>(),
    edges = new Set<string>();
  const spans = new Map<string, { start: number; end: number }[]>();
  const assets = new Map(media.map((m) => [m.id, m]));
  for (const tr of t.transitions ?? []) {
    if (ids.has(tr.id)) throw Error("ID перехода повторяется");
    ids.add(tr.id);
    const { left, right, track, start, end, before, after } = transitionWindow(
      t,
      tr,
      byId,
    );
    if (tr.kind === "fadeIn") {
      if (!right || left || tr.alignment !== "start")
        throw Error("Появление из чёрного привязывается к началу одного клипа");
    } else if (tr.kind === "fadeOut") {
      if (!left || right || tr.alignment !== "end")
        throw Error("Затемнение в чёрный привязывается к концу одного клипа");
    } else if (
      !left ||
      !right ||
      left.track !== right.track ||
      clipEnd(left) !== right.start
    ) {
      throw Error(
        "Для перехода нужен стык двух соседних клипов на одной дорожке",
      );
    }
    const lane = t.tracks.find((x) => x.id === track);
    if (lane?.kind !== (tr.kind === "audioCrossfade" ? "audio" : "video"))
      throw Error("Тип перехода не подходит для дорожки");
    if ((left && before > left.duration) || (right && after > right.duration))
      throw Error("Переход выходит за границы клипа");
    if (
      (left && left.fadeIn > left.duration - before) ||
      (right && right.fadeOut > right.duration - after)
    )
      throw Error("Переход пересекает фейд другого края клипа");
    if ((left?.fadeOut ?? 0) > 0 || (right?.fadeIn ?? 0) > 0)
      throw Error(
        "На краю уже есть фейд клипа. Сбросьте его перед добавлением перехода",
      );
    for (const edge of [
      left && left.id + ":out",
      right && right.id + ":in",
    ].filter(Boolean) as string[]) {
      if (edges.has(edge)) throw Error("На этом краю уже есть переход");
      edges.add(edge);
    }
    if (tr.kind === "dissolve" || tr.kind === "audioCrossfade") {
      const l = assets.get(left!.media!),
        r = assets.get(right!.media!);
      if (!l || !r) throw Error("Исходник перехода отсутствует");
      if (
        (l.kind !== "image" &&
          left!.source + left!.duration + after > mediaLength(l, t.fps)) ||
        (r.kind !== "image" && right!.source < before)
      )
        throw Error(
          "Не хватает исходных кадров для перехода. Укоротите его или измените выравнивание",
        );
    }
    const group = spans.get(track) ?? [];
    group.push({ start, end });
    spans.set(track, group);
  }
  for (const group of spans.values()) {
    group.sort((a, b) => a.start - b.start);
    for (let i = 1; i < group.length; i++)
      if (group[i].start < group[i - 1].end)
        throw Error("Интервалы переходов пересекаются");
  }
}

/** Linear RGB envelope for a black fade. Clip alpha is preserved separately. */
export function blackEnvelope(c: Clip, local: number) {
  const head = c.blackIn ? local / c.blackIn : 1;
  const tail = c.blackOut ? (c.duration - 1 - local) / c.blackOut : 1;
  return Math.max(0, Math.min(1, head, tail));
}

/** Disposable render view. Raw editorial geometry, history and source trims remain untouched. */
export function evaluateTransitions(project: Project): Project {
  const t = project.timeline;
  if (!t.transitions?.length) return project;
  const original = new Map(t.clips.map((c) => [c.id, c]));
  const byId = new Map(t.clips.map((c) => [c.id, { ...c }]));
  const assets = new Map(project.media.map((m) => [m.id, m]));
  const voices = new Map<string, Clip>();
  const virtual = new Map<string, Timeline["tracks"][number]>();
  const originalSound = (c: Clip) => {
    if (!assets.get(c.media!)?.hasAudio || voices.has(c.id)) return;
    const track = t.tracks.find((tr) => tr.id === c.track)!;
    const id = "@dialog:" + track.id;
    virtual.set(id, { ...track, id, kind: "audio" });
    voices.set(c.id, { ...c, id: "@dialog:" + c.id, track: id });
    byId.get(c.id)!.renderSilent = true;
  };
  for (const tr of t.transitions) {
    const { left, right, before, after } = transitionWindow(t, tr, original);
    const l = left && byId.get(left.id)!,
      r = right && byId.get(right.id)!;
    switch (tr.kind) {
      case "fadeIn":
        r!.blackIn = tr.duration;
        break;
      case "fadeOut":
        l!.blackOut = tr.duration;
        break;
      case "dipBlack":
        l!.blackOut = before;
        r!.blackIn = after;
        break;
      case "dissolve":
      case "audioCrossfade": {
        if (tr.kind === "dissolve") {
          originalSound(left!);
          originalSound(right!);
        } else {
          l!.fadeOut = tr.duration;
          l!.crossAudioOut = true;
        }
        l!.duration += after;
        r!.start -= before;
        r!.duration += before;
        const source = r!.source - before;
        r!.source = Math.max(0, source);
        if (source < 0) r!.effectTimeOffset = source;
        r!.fadeIn = tr.duration;
        break;
      }
    }
  }
  // Incoming picture sits above outgoing picture on its own lane. Other video lanes retain their order.
  const clips = t.clips
    .slice()
    .sort((a, b) => a.start - b.start)
    .map((c) => byId.get(c.id)!);
  return {
    ...project,
    timeline: {
      ...t,
      transitions: [],
      tracks: [...virtual.values(), ...t.tracks],
      clips: [...clips, ...voices.values()],
    },
  };
}
