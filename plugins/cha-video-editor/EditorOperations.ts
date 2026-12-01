import type { Clip, Media, Operation, Project, Track } from "./model";
import { linkedClips } from "./precision.ts";
const trackLabel = { video: "Видео", audio: "Звук", title: "Титры" };
export function newTrack(
  tracks: Track[],
  kind: Track["kind"],
): Extract<Operation, { op: "addTrack" }> & { id: string } {
  const prefix = { video: "V", audio: "A", title: "T" }[kind];
  return {
    op: "addTrack",
    id: crypto.randomUUID(),
    kind,
    name:
      prefix +
      (tracks.filter((tr) => tr.kind === kind).length + 1) +
      " · " +
      trackLabel[kind],
  };
}
const free = (clips: Clip[], id: string, start: number, end: number) =>
  !clips.some(
    (c) => c.track === id && c.start < end && c.start + c.duration > start,
  );
const sourceLength = (m: Media, fps: number) =>
  Math.max(1, Math.ceil(m.seconds * fps - 1e-7));

/** Extend available source handles first. For head-to-tail whole files, overlap by rippling their lane. */
export function dissolve(
  project: Project,
  incoming: Clip,
  requested: number,
): Operation[] {
  const { timeline: t, media } = project;
  const lane = t.tracks.find((x) => x.id === incoming.track);
  if (!lane || lane.kind !== "video" || lane.muted || lane.locked)
    throw Error("Выберите входящий клип на включённой видеодорожке без замка.");
  const layers = t.tracks
    .slice(0, t.tracks.indexOf(lane))
    .filter((x) => x.kind === "video" && !x.muted);
  const underneath = t.clips.filter(
    (c) =>
      layers.some((layer) => layer.id === c.track) &&
      c.start <= incoming.start &&
      c.start + c.duration > incoming.start,
  );
  if (underneath.length) {
    const overlap = Math.max(
      ...underneath.map((c) => c.start + c.duration - incoming.start),
    );
    const fadeIn = Math.min(
      requested,
      overlap,
      incoming.duration - incoming.fadeOut,
    );
    if (fadeIn < 1) throw Error("Укоротите затухание входящего клипа.");
    return [{ op: "change", id: incoming.id, patch: { fadeIn } }];
  }
  const outgoing = t.clips.find(
    (x) => x.track === lane.id && x.start + x.duration === incoming.start,
  );
  if (!outgoing)
    throw Error(
      "Состыкуйте два клипа на дорожке или положите входящий клип поверх конца предыдущего.",
    );
  const length = Math.min(
    requested,
    incoming.duration - incoming.fadeOut,
    outgoing.duration - outgoing.fadeIn,
  );
  if (length < 1)
    throw Error("Укоротите существующие переходы у стыка клипов.");
  const first = media.find((m) => m.id === outgoing.media),
    second = media.find((m) => m.id === incoming.media);
  if (!first || !second) throw Error("Исходники перехода отсутствуют.");
  const before =
    second.kind === "image" ? length : Math.min(length, incoming.source);
  const start = incoming.start - before;
  const tail =
    first.kind === "image"
      ? Infinity
      : Math.max(
          0,
          sourceLength(first, t.fps) - outgoing.source - outgoing.duration,
        );
  const extended = Math.min(length - before, tail);
  const shift = length - before - extended;
  const incomingStart = start - shift,
    incomingDuration = incoming.duration + before;
  const target = t.tracks
    .slice(t.tracks.indexOf(lane) + 1)
    .find(
      (tr) =>
        tr.kind === "video" &&
        !tr.locked &&
        !tr.muted &&
        free(t.clips, tr.id, incomingStart, incomingStart + incomingDuration),
    );
  const ops: Operation[] = [];
  let targetId = target?.id;
  if (!targetId) {
    const tr = newTrack(t.tracks, "video");
    ops.push(tr);
    targetId = tr.id;
  }
  // Higher enabled footage must not obscure the incoming layer.
  if (
    target &&
    t.tracks
      .slice(t.tracks.indexOf(target) + 1)
      .some(
        (tr) =>
          tr.kind === "video" &&
          !tr.muted &&
          !free(t.clips, tr.id, incomingStart, incomingStart + length),
      )
  ) {
    const tr = newTrack(t.tracks, "video");
    ops.length = 0;
    ops.push(tr);
    targetId = tr.id;
  }
  ops.push({
    op: "change",
    id: incoming.id,
    patch: {
      track: targetId,
      start: incomingStart,
      source: Math.max(0, incoming.source - before),
      duration: incomingDuration,
      fadeIn: length,
    },
  });
  if (extended || outgoing.fadeOut)
    ops.push({
      op: "change",
      id: outgoing.id,
      patch: { duration: outgoing.duration + extended, fadeOut: 0 },
    });
  if (shift)
    for (const clip of t.clips)
      if (
        clip.track === lane.id &&
        clip.start >= incoming.start + incoming.duration
      )
        ops.push({
          op: "change",
          id: clip.id,
          patch: { start: clip.start - shift },
        });
  return ops;
}

export function cutAngle(
  project: Project,
  clip: Clip,
  angle: Media,
  frame: number,
  sourceFrame: number,
): { ops: Operation[]; id: string } {
  const delta = frame - clip.start,
    duration = clip.duration - delta;
  if (!Number.isInteger(delta) || delta < 0 || duration < 1)
    throw Error("Поставьте курсор на видеоклип для смены ракурса.");
  if (
    !Number.isInteger(sourceFrame) ||
    sourceFrame < 0 ||
    sourceFrame + duration > sourceLength(angle, project.timeline.fps)
  )
    throw Error(
      "Выбранный ракурс не покрывает остаток клипа. Проверьте синхронизацию или укоротите клип.",
    );
  if (clip.media === angle.id && sourceFrame === clip.source + delta)
    throw Error("На этом участке уже установлен выбранный ракурс.");
  if (delta === 0)
    return {
      id: clip.id,
      ops: [
        {
          op: "change",
          id: clip.id,
          patch: { media: angle.id, source: sourceFrame },
        },
      ],
    };
  if (delta < clip.fadeIn || duration < clip.fadeOut)
    throw Error("Поставьте монтажную точку за пределами перехода.");
  const id = crypto.randomUUID();
  return {
    id,
    ops: [
      ...(clip.linkGroup ? [{ op: "unlink" as const, id: clip.id }] : []),
      { op: "change", id: clip.id, patch: { duration: delta, fadeOut: 0 } },
      {
        op: "add",
        clip: {
          ...withoutGroup(clip),
          id,
          media: angle.id,
          start: frame,
          source: sourceFrame,
          duration,
          fadeIn: 0,
        },
      },
    ],
  };
}

function withoutGroup(c: Clip) {
  const { linkGroup, ...editable } = c;
  return editable;
}
type SourceEdit = Pick<
  Clip,
  "id" | "track" | "start" | "duration" | "source" | "media"
>;
type SourceMode = "insert" | "overwrite";

function guardCut(clip: Clip, frame: number) {
  if (
    frame > clip.start &&
    frame < clip.start + clip.duration &&
    (frame < clip.start + clip.fadeIn ||
      frame > clip.start + clip.duration - clip.fadeOut)
  ) {
    throw Error(
      "Монтажная точка попала внутрь перехода. Сдвиньте её за границу перехода или укоротите фейд.",
    );
  }
}

/** Three-point edits affect only the patched lane. Surviving pieces keep their media offsets and original outer fades. */
export function sourceEdit(
  project: Project,
  added: SourceEdit,
  mode: SourceMode,
): Operation[] {
  const lane = project.timeline.tracks.find((tr) => tr.id === added.track);
  if (!lane || lane.locked)
    throw Error("Выбранная дорожка заблокирована или недоступна.");
  const ops: Operation[] = [];
  const rebinding: Operation[] = [];
  function addTail(c: Clip, start: number, offset: number) {
    const newIds: string[] = [];
    for (const peer of linkedClips(project.timeline, c)) {
      guardCut(peer, peer.start + offset);
      const id = crypto.randomUUID();
      newIds.push(id);
      ops.push({
        op: "add",
        clip: {
          ...withoutGroup(peer),
          id,
          start,
          source: peer.source + offset,
          duration: peer.duration - offset,
          fadeIn: 0,
        },
      });
      for (const tr of project.timeline.transitions ?? [])
        if (tr.left === peer.id)
          rebinding.push({ op: "transition", transition: { ...tr, left: id } });
    }
    if (newIds.length > 1) ops.push({ op: "link", ids: newIds });
  }
  const start = added.start,
    end = start + added.duration;
  for (const c of project.timeline.clips) {
    if (c.track !== lane.id) continue;
    const oldEnd = c.start + c.duration;
    if (oldEnd <= start) continue;
    if (mode === "insert") {
      if (c.start >= start)
        ops.push({
          op: "change",
          id: c.id,
          patch: { start: c.start + added.duration },
        });
      else {
        guardCut(c, start);
        ops.push({
          op: "change",
          id: c.id,
          patch: { duration: start - c.start, fadeOut: 0 },
        });
        addTail(c, end, start - c.start);
      }
      continue;
    }
    if (c.start >= end) continue;
    const left = c.start < start,
      right = oldEnd > end;
    if (left) {
      guardCut(c, start);
      ops.push({
        op: "change",
        id: c.id,
        patch: { duration: start - c.start, fadeOut: 0 },
      });
    }
    if (right) {
      guardCut(c, end);
      const patch = {
        start: end,
        source: c.source + end - c.start,
        duration: oldEnd - end,
        fadeIn: 0,
      };
      if (left) addTail(c, end, end - c.start);
      else ops.push({ op: "change", id: c.id, patch });
    }
    if (!left && !right) ops.push({ op: "remove", id: c.id });
  }
  ops.push({ op: "add", clip: added }, ...rebinding);
  return ops;
}

export function extractAudio(
  project: Project,
  clip: Clip,
): { ops: Operation[]; id: string; track: string } {
  const { timeline: t } = project;
  const lane = t.tracks.find((tr) => tr.id === clip.track);
  if (
    lane?.kind !== "video" ||
    lane.locked ||
    !project.media.find((m) => m.id === clip.media)?.hasAudio ||
    clip.audioMuted ||
    clip.gain <= -60
  )
    throw Error(
      "Выберите видеоклип со включённым звуком на дорожке без замка.",
    );
  const dest = t.tracks.find(
    (tr) =>
      tr.kind === "audio" &&
      !tr.muted &&
      !tr.locked &&
      free(t.clips, tr.id, clip.start, clip.start + clip.duration),
  );
  const ops: Operation[] = [];
  let track = dest?.id;
  if (!track) {
    const tr = newTrack(t.tracks, "audio");
    ops.push(tr);
    track = tr.id;
  }
  const id = crypto.randomUUID();
  ops.push(
    {
      op: "add",
      clip: {
        id,
        track,
        media: clip.media,
        start: clip.start,
        source: clip.source,
        duration: clip.duration,
        gain: clip.gain,
        ...(clip.curves?.gain ? { curves: { gain: clip.curves.gain } } : {}),
        fadeIn: clip.fadeIn,
        fadeOut: clip.fadeOut,
      },
    },
    { op: "change", id: clip.id, patch: { gain: -60, audioMuted: true } },
    { op: "link", ids: [clip.id, id] },
  );
  return { ops, id, track };
}
