
import type { Clip, Media, Timeline, Track } from "./model.ts";
import { cameraFrame, origin } from "./camera-time.ts";
import type {
  CameraAnchor,
  EditorialOperation,
  SourceShot,
  Phrase,
  Multicam,
  MasterMix,
  ShotLook,
} from "./editorial-model.ts";

type Base = Omit<Clip, "id" | "track" | "start" | "duration">;
const length = (m: Media, t: Timeline) => Math.ceil(m.seconds * t.fps - 1e-7);
function asset(media: Media[], id: string) {
  const m = media.find((x) => x.id === id);
  if (!m) throw Error("Исходник отсутствует в проекте");
  return m;
}
function editable(t: Timeline, id: string) {
  const tr = t.tracks.find((tr) => tr.id === id);
  if (!tr || tr.locked) throw Error("Дорожка отсутствует или заблокирована");
  return tr;
}
function createTrack(
  t: Timeline,
  id: string,
  kind: Track["kind"],
  name: string,
) {
  if (t.tracks.some((tr) => tr.id === id))
    throw Error("Идентификатор новой дорожки уже занят");
  const i = t.tracks.findIndex((tr) =>
    kind === "audio"
      ? tr.kind !== "audio"
      : kind === "video" && tr.kind === "title",
  );
  t.tracks.splice(i < 0 ? t.tracks.length : i, 0, {
    id,
    kind,
    name,
    locked: false,
    muted: false,
  });
}
function put(
  t: Timeline,
  base: Base,
  track: string,
  start: number,
  duration: number,
  patch: Partial<Clip>,
) {
  if (duration > 0) {
    const captionStyle = patch.text
      ? t.tracks.find((v) => v.id === track)?.captionStyle
      : undefined;
    t.clips.push({
      ...base,
      id: crypto.randomUUID(),
      track,
      start,
      duration,
      ...patch,
      ...captionStyle,
    });
  }
}
export function syncCamera(
  t: Timeline,
  media: Media[],
  a: CameraAnchor & { media: string },
) {
  const m = asset(media, a.media);
  if (m.kind === "image" || a.source >= length(m, t))
    throw Error("Точка синхронизации за пределами исходника");
  const shift = a.timeline - a.source;
  if (t.multicam) {
    const cfg = t.multicam;
    for (const c of t.clips.filter(
      (c) =>
        (c.track === cfg.videoTrack || c.track === cfg.audioTrack) &&
        c.media === a.media,
    )) {
      editable(t, c.track);
      if (c.track === cfg.audioTrack && cfg.sourceShots)
        throw Error(
          "После сборки по речи мастер сохраняет исходную шкалу. Корректируйте камеры относительно мастера",
        );
      const source =
        c.track === cfg.audioTrack
          ? c.start - shift
          : cameraFrame(t, a.media, c.start) + origin(t, a.media) - shift;
      if (source < 0 || source + c.duration > length(m, t))
        throw Error(
          "Новое смещение выводит существующий монтаж за границы исходника",
        );
      c.source = source;
    }
    for (const shot of cfg.sourceShots ?? [])
      if (shot.media === a.media) {
        const source = shot.source + origin(t, a.media) - shift;
        if (source < 0 || source + shot.duration > length(m, t))
          throw Error(
            "Новое смещение выводит сохранённый план за пределы исходника",
          );
        shot.source = source;
      }
  }
  (t.cameras ??= {})[m.id] = {
    source: a.source,
    timeline: a.timeline,
    ...(a.method ? { method: a.method } : {}),
    ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
  };
}
export function applyEditorial(
  t: Timeline,
  media: Media[],
  a: EditorialOperation,
  base: Base,
) {
  if (a.op === "multicamStart") {
    if (t.multicam) throw Error("В проекте уже есть мультикамерная группа");
    const master = asset(media, a.master),
      first = asset(media, a.first);
    if (!master.hasAudio || first.kind !== "video")
      throw Error("Выберите мастер со звуком и первый видеоракурс");
    const shift = a.start - origin(t, master.id);
    t.cameras ??= {};
    for (const m of media.filter(
      (m) => m.kind === "video" || m.id === master.id,
    )) {
      const offset = origin(t, m.id) + shift;
      if (offset < 0 && -offset >= length(m, t)) continue;
      t.cameras[m.id] = {
        ...t.cameras[m.id],
        source: Math.max(0, -offset),
        timeline: Math.max(0, offset),
      };
    }
    t.cameras[master.id] = { source: 0, timeline: a.start, method: "manual" };
    createTrack(t, a.audioTrack, "audio", "Мультикам · мастер");
    createTrack(t, a.videoTrack, "video", "Мультикам · программа");
    t.multicam = {
      master: master.id,
      audioTrack: a.audioTrack,
      videoTrack: a.videoTrack,
    };
    const dur = length(master, t);
    put(t, base, a.audioTrack, a.start, dur, { media: master.id });
    const from = Math.max(a.start, origin(t, first.id)),
      to = Math.min(a.start + dur, origin(t, first.id) + length(first, t));
    if (to <= from) throw Error("Первый ракурс не пересекается с мастером");
    put(t, base, a.videoTrack, from, to - from, {
      media: first.id,
      source: from - origin(t, first.id),
      audioMuted: true,
    });
    return;
  }
  if (a.op === "multicamCut" || a.op === "multicamRetime") {
    const cfg = t.multicam;
    if (!cfg) throw Error("Создайте мультикамерную группу");
    editable(t, cfg.videoTrack);
    const shots = t.clips.filter((c) => c.track === cfg.videoTrack);
    if (shots.some((c) => c.linkGroup))
      throw Error(
        "Разъедините связанные клипы программной дорожки перед сменой плана",
      );
    if (a.op === "multicamRetime") {
      const right = shots.find((c) => c.id === a.id),
        left = right && shots.find((c) => c.start + c.duration === right.start);
      if (
        !left ||
        !right ||
        a.frame <= left.start ||
        a.frame >= right.start + right.duration
      )
        throw Error("Перенесите стык внутрь двух соседних планов");
      const delta = a.frame - right.start;
      left.duration += delta;
      right.start += delta;
      right.source += delta;
      right.duration -= delta;
      if (
        right.source < 0 ||
        left.source + left.duration > length(asset(media, left.media!), t)
      )
        throw Error("Нет исходных кадров для переноса стыка");
      return;
    }
    const m = asset(media, a.media);
    const master = t.clips.find(
      (c) =>
        c.track === cfg.audioTrack &&
        c.media === cfg.master &&
        c.start <= a.frame &&
        a.frame < c.start + c.duration,
    );
    const source = cameraFrame(t, m.id, a.frame);
    if (!master || m.kind !== "video" || source < 0 || source >= length(m, t))
      throw Error("Ракурс или мастер не покрывает выбранный кадр");
    const current = shots.find(
      (c) => c.start <= a.frame && c.start + c.duration > a.frame,
    );
    if (
      current?.media === m.id &&
      current.source + a.frame - current.start === source
    )
      return;
    const next = shots
      .filter((c) => c.start > a.frame)
      .reduce((n, c) => Math.min(n, c.start), master.start + master.duration);
    const until = current ? current.start + current.duration : next;
    const stop = Math.min(until, a.frame + length(m, t) - source);
    if (current) {
      if (stop < until)
        t.clips.push({
          ...current,
          id: crypto.randomUUID(),
          start: stop,
          duration: until - stop,
          source: current.source + stop - current.start,
          fadeIn: 0,
        });
      if (current.start === a.frame)
        t.clips = t.clips.filter((c) => c !== current);
      else {
        current.duration = a.frame - current.start;
        current.fadeOut = 0;
        current.fadeIn = Math.min(current.fadeIn, current.duration);
      }
    }
    put(t, base, cfg.videoTrack, a.frame, stop - a.frame, {
      source,
      media: m.id,
      audioMuted: true,
      ...(master.speech ? { speech: master.speech } : {}),
    });
    return;
  }
  const m = asset(media, a.media);
  if (!m.hasAudio) throw Error("Исходник не содержит звука");
  const edits = ((t.speechEdits ??= {})[m.id] ??= { words: {}, phrases: [] });
  if (a.op === "speechEdit") {
    for (const { id, ...patch } of a.words ?? []) {
      if (
        (patch.start === undefined) !== (patch.end === undefined) ||
        !/^w\d+$/.test(id) ||
        !Object.keys(patch).length
      )
        throw Error("Неверная правка слова");
      const word = { ...edits.words[id], ...patch };
      if (
        (word.end ?? 0) > m.seconds + 0.001 ||
        (word.start ?? 0) >= m.seconds ||
        (word.end !== undefined && (word.start ?? 0) >= word.end)
      )
        throw Error("Неверный интервал слова");
      edits.words[id] = word;
    }
    if (a.phrases) {
      if (
        new Set(a.phrases.map((p) => p.id)).size !== a.phrases.length ||
        a.phrases.some(
          (p) =>
            p.source + p.duration > length(m, t) ||
            !/^w\d+$/.test(p.first) ||
            !/^w\d+$/.test(p.last),
        )
      )
        throw Error("Проверьте границы и идентификаторы фраз");
      edits.phrases = a.phrases;
    }
    return;
  }
  if (!edits.phrases.length)
    throw Error("Сначала выберите слова и добавьте фразы");
  if (t.multicam?.master === m.id && a.conformMulticam !== false) {
    conformPhrases(t, t.multicam, base, edits.phrases, a.start, !!a.captions);
    return;
  }
  const kind = m.kind === "audio" ? "audio" : "video";
  if (t.tracks.some((tr) => tr.id === a.track)) {
    if (editable(t, a.track).kind !== kind)
      throw Error("Нужна дорожка того же типа, что и исходник");
  } else createTrack(t, a.track, kind, "Монтаж по речи");
  const captions = crypto.randomUUID();
  if (a.captions) createTrack(t, captions, "title", "Субтитры · речь");
  let at = a.start;
  for (const p of edits.phrases) {
    put(t, base, a.track, at, p.duration, {
      media: m.id,
      source: p.source,
      speech: { media: m.id, phrase: p.id },
    });
    if (a.captions)
      put(t, base, captions, at, p.duration, {
        text: p.text,
        size: 5,
        panY: 0.74,
        speech: { media: m.id, phrase: p.id },
      });
    at += p.duration;
  }
}

// Keep the camera decisions in master-source coordinates, including areas left out of
// a previous transcript assembly. Current timeline cuts win when the editor refines them.
function conformPhrases(
  t: Timeline,
  cfg: Multicam,
  base: Base,
  phrases: Phrase[],
  start: number,
  subtitles: boolean,
) {
  editable(t, cfg.videoTrack);
  editable(t, cfg.audioTrack);
  if (cfg.captionTrack) editable(t, cfg.captionTrack);
  const oldMaster = t.clips.filter(
    (c) => c.track === cfg.audioTrack && c.media === cfg.master,
  );
  const oldVideo = t.clips.filter((c) => c.track === cfg.videoTrack);
  if (t.clips.some((c) => c.track === cfg.audioTrack && c.media !== cfg.master))
    throw Error(
      "На дорожке мастера есть сторонний звук. Перенесите его на отдельную дорожку или соберите фразы отдельно",
    );
  const coverage = [...oldMaster].sort((a, b) => a.start - b.start);
  for (const clip of oldVideo) {
    let covered = clip.start;
    for (const master of coverage) {
      if (master.start > covered) break;
      covered = Math.max(covered, master.start + master.duration);
      if (covered >= clip.start + clip.duration) break;
    }
    if (covered < clip.start + clip.duration)
      throw Error(
        "На программной дорожке есть планы вне мастера. Перенесите их или соберите фразы отдельно",
      );
  }
  if ([...oldMaster, ...oldVideo].some((c) => c.linkGroup))
    throw Error(
      "Разъедините блоки мультикамерной группы перед сборкой по речи",
    );
  const owned = new Set(
    [
      ...oldMaster,
      ...oldVideo,
      ...t.clips.filter(
        (c) => c.track === cfg.captionTrack && c.speech?.media === cfg.master,
      ),
    ].map((c) => c.id),
  );
  if (
    t.transitions?.some(
      (tr) =>
        (tr.left && owned.has(tr.left)) || (tr.right && owned.has(tr.right)),
    ) ||
    [...oldMaster, ...oldVideo].some((c) => c.fadeIn || c.fadeOut)
  )
    throw Error(
      "На планах группы есть переходы. Удалите переходы перед пересборкой по фразам или соберите на новой дорожке",
    );
  let shots: SourceShot[] = [...(cfg.sourceShots ?? [])],
    mixes: MasterMix[] = [...(cfg.masterMix ?? [])];
  for (const m of oldMaster) {
    const lo = m.source,
      hi = lo + m.duration;
    mixes = mixes.flatMap((s) => {
      const end = s.masterIn + s.duration;
      if (end <= lo || s.masterIn >= hi) return [s];
      return [
        ...(s.masterIn < lo ? [{ ...s, duration: lo - s.masterIn }] : []),
        ...(end > hi ? [{ ...s, masterIn: hi, duration: end - hi }] : []),
      ];
    });
    mixes.push({
      masterIn: lo,
      duration: m.duration,
      mix: { gain: m.gain, audioMuted: m.audioMuted, curves: m.curves },
    });
    shots = shots.flatMap((s) => {
      const end = s.masterIn + s.duration;
      if (end <= lo || s.masterIn >= hi) return [s];
      const outside: SourceShot[] = [];
      if (s.masterIn < lo) outside.push({ ...s, duration: lo - s.masterIn });
      if (end > hi)
        outside.push({
          ...s,
          masterIn: hi,
          source: s.source + hi - s.masterIn,
          duration: end - hi,
        });
      return outside;
    });
    for (const v of oldVideo) {
      const a = Math.max(v.start, m.start),
        b = Math.min(v.start + v.duration, m.start + m.duration);
      if (v.media && a < b) {
        const keys = [
          "brightness",
          "contrast",
          "saturation",
          "fit",
          "panX",
          "panY",
          "zoom",
          "translateX",
          "translateY",
          "opacity",
          "lut",
          "curves",
        ] as const;
        const look: ShotLook = Object.fromEntries(
          keys.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]),
        );
        shots.push({
          media: v.media,
          masterIn: m.source + a - m.start,
          source: v.source + a - v.start,
          duration: b - a,
          look,
        });
      }
    }
  }
  cfg.masterMix = mixes.sort((a, b) => a.masterIn - b.masterIn);
  cfg.sourceShots = shots.sort((a, b) => a.masterIn - b.masterIn);
  t.clips = t.clips.filter(
    (c) =>
      c.track !== cfg.videoTrack &&
      c.track !== cfg.audioTrack &&
      !(c.track === cfg.captionTrack && c.speech?.media === cfg.master),
  );
  if (subtitles && !cfg.captionTrack) {
    cfg.captionTrack = crypto.randomUUID();
    createTrack(t, cfg.captionTrack, "title", "Субтитры · мультикам");
  }
  let at = start;
  for (const p of phrases) {
    const speech = { media: cfg.master, phrase: p.id };
    let edge = p.source;
    for (const s of cfg.masterMix) {
      const a = Math.max(p.source, s.masterIn),
        b = Math.min(p.source + p.duration, s.masterIn + s.duration);
      if (a >= b) continue;
      if (edge < a)
        put(t, base, cfg.audioTrack, at + edge - p.source, a - edge, {
          media: cfg.master,
          source: edge,
          speech,
        });
      put(t, base, cfg.audioTrack, at + a - p.source, b - a, {
        ...s.mix,
        media: cfg.master,
        source: a,
        speech,
      });
      edge = b;
    }
    if (edge < p.source + p.duration)
      put(
        t,
        base,
        cfg.audioTrack,
        at + edge - p.source,
        p.source + p.duration - edge,
        { media: cfg.master, source: edge, speech },
      );
    for (const s of cfg.sourceShots) {
      const a = Math.max(p.source, s.masterIn),
        b = Math.min(p.source + p.duration, s.masterIn + s.duration);
      if (a < b)
        put(t, base, cfg.videoTrack, at + a - p.source, b - a, {
          ...s.look,
          media: s.media,
          source: s.source + a - s.masterIn,
          audioMuted: true,
          speech,
        });
    }
    if (subtitles && cfg.captionTrack)
      put(t, base, cfg.captionTrack, at, p.duration, {
        text: p.text,
        size: 5,
        panY: 0.74,
        speech,
      });
    at += p.duration;
  }
}
