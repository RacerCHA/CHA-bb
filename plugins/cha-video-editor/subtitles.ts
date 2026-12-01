import { z } from "zod";
import type { Clip, Timeline, Track } from "./model.ts";
import { rescale, timebase, type Clock } from "./timebase.ts";
export type SubtitleFormat = "srt" | "vtt";
export type SubtitleClock = "relative" | "timecode";
export type LanguageTrack = {
  language: string;
  label?: string;
  vttHeader?: string[];
  vttPreamble?: string;
};
export type CueMetadata = {
  identifier?: string;
  settings?: string;
  payload?: string;
  plain?: string;
  format?: SubtitleFormat;
};
export type CaptionDelivery = {
  mode: "off" | "burn" | "sidecar" | "embed";
  tracks: string[];
  format?: SubtitleFormat;
};
export type SubtitleCue = {
  start: number;
  end: number;
  text: string;
  meta: CueMetadata;
};
const id = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/),
  language = z
    .string()
    .trim()
    .min(2)
    .max(35)
    .regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);
const clock = z.enum(["relative", "timecode"]),
  format = z.enum(["srt", "vtt"]);
export const subtitleSchemas = [
  z.strictObject({
    op: z.literal("subtitleTrack"),
    id,
    language,
    label: z.string().trim().min(1).max(120).optional(),
  }),
  z.strictObject({
    op: z.literal("subtitleImport"),
    track: id,
    language,
    label: z.string().trim().min(1).max(120).optional(),
    format,
    clock: clock.optional(),
    text: z.string().min(1).max(2_000_000),
    mode: z.enum(["new", "append", "replace"]).default("new"),
  }),
  z.strictObject({
    op: z.literal("subtitleReplace"),
    tracks: z.array(id).min(1).max(64),
    find: z.string().min(1).max(800),
    replace: z.string().max(800),
    caseSensitive: z.boolean().optional(),
    cue: id.optional(),
  }),
  z.strictObject({ op: z.literal("subtitleTrimOverlap"), id, next: id }),
] as const;
export type SubtitleOperation = z.infer<(typeof subtitleSchemas)[number]>;
const millis = (s: string) => {
  const m = /^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/.exec(s);
  if (!m || +m[2] > 59 || +m[3] > 59)
    throw Error("Некорректное время реплики: " + s);
  return ((+(m[1] ?? 0) * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4];
};
const escapeText = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function cueText(raw: string) {
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    nbsp: "\u00a0",
    lrm: "\u200e",
    rlm: "\u200f",
    quot: '"',
    apos: "'",
  };
  return raw
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/?(?:b|i|u|c(?:\.[^\s>]+)*|v|lang|ruby|rt|font)(?:\s[^>\n]*)?>|<\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}>/gi,
      "",
    )
    .replace(
      /&(#x[0-9a-f]+|#\d+|amp|lt|gt|nbsp|lrm|rlm|quot|apos);/gi,
      (all, key: string) => {
        if (key[0] !== "#") return entities[key.toLowerCase()] ?? all;
        const n =
          key[1].toLowerCase() === "x"
            ? parseInt(key.slice(2), 16)
            : Number(key.slice(1));
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
      },
    );
}
function origin(t: Clock, reference: SubtitleClock) {
  return reference === "timecode" ? timebase(t).startFrame : 0;
}
export function parseSubtitles(
  input: string,
  fmt: SubtitleFormat,
  t: Clock,
  reference: SubtitleClock = "relative",
) {
  if (input.length > 2_000_000) throw Error("Файл субтитров больше 2 МБ");
  const pieces = input
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n[\t ]*\n+/);
  const header: string[] = [];
  let preamble = "";
  if (fmt === "vtt") {
    const h = pieces.shift();
    if (!h || !/^WEBVTT(?:[ \t\n]|$)/.test(h))
      throw Error("В начале файла нужен заголовок WEBVTT");
    preamble = h.slice("WEBVTT".length);
  }
  const cues: SubtitleCue[] = [];
  for (const part of pieces) {
    if (!part.trim()) continue;
    if (
      fmt === "vtt" &&
      /^(?:NOTE(?:[ \t\n]|$)|STYLE(?:\n|$)|REGION(?:\n|$))/.test(part)
    ) {
      header.push(part);
      continue;
    }
    const lines = part.split("\n");
    let identifier = "";
    if (!lines[0].includes("-->")) identifier = lines.shift()!.trim();
    const timing = /^(\S+)\s+-->\s+(\S+)(?:[ \t]+(.+))?$/.exec(
      lines.shift()?.trim() ?? "",
    );
    if (!timing)
      throw Error("Не читается граница реплики " + (cues.length + 1));
    const start = rescale(millis(timing[1]), 1000, t) - origin(t, reference),
      end = rescale(millis(timing[2]), 1000, t) - origin(t, reference);
    if (start < 0 || end <= start)
      throw Error(
        "Реплика " +
          (cues.length + 1) +
          " вне секвенции или короче одного кадра. Проверьте отсчёт времени.",
      );
    const payload = lines.join("\n"),
      text = cueText(payload).trim();
    if (!text || text.length > 800)
      throw Error(
        "Реплика " +
          (cues.length + 1) +
          " должна содержать от 1 до 800 символов",
      );
    if (cues.length >= 10000) throw Error("В файле больше 10 000 реплик");
    cues.push({
      start,
      end,
      text,
      meta: {
        format: fmt,
        ...(identifier ? { identifier } : {}),
        ...(timing[3] ? { settings: timing[3] } : {}),
        ...(text !== payload ? { plain: text, payload } : {}),
      },
    });
  }
  if (!cues.length) throw Error("В файле нет реплик");
  return { cues, header, preamble };
}
export function subtitleMeta(
  t: Timeline,
  tr: Track,
): LanguageTrack | undefined {
  if (tr.kind !== "title") return;
  if (tr.subtitle) return tr.subtitle;
  const rows = t.clips.filter((c) => c.track === tr.id);
  if (rows.length && rows.every((c) => !!c.speech))
    return { language: "ru", label: tr.name };
}
export const subtitleTracks = (t: Timeline) =>
  t.tracks.flatMap((tr) => {
    const meta = subtitleMeta(t, tr);
    return meta ? [{ ...tr, subtitle: meta }] : [];
  });
export function cueRows(t: Timeline, id: string) {
  return t.clips
    .filter((c) => c.track === id)
    .sort((a, b) => a.start - b.start || a.duration - b.duration);
}
export function titleLanguage(value: string) {
  const code = language.parse(value);
  try {
    return new Intl.Locale(code).toString();
  } catch {
    throw Error("Укажите код языка, например ru или en-US");
  }
}
function subtitleLane(t: Timeline, id: string) {
  const tr = t.tracks.find((v) => v.id === id && v.kind === "title");
  if (!tr) throw Error("Дорожка субтитров отсутствует");
  if (tr.locked) throw Error("Дорожка субтитров заблокирована");
  return tr;
}
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function findSubtitleText(
  t: Timeline,
  tracks: string[],
  search: string,
  caseSensitive = false,
) {
  const set = new Set(tracks),
    pattern = new RegExp(literal(search), caseSensitive ? "u" : "iu");
  return t.clips
    .filter((c) => set.has(c.track) && pattern.test(c.text))
    .sort((a, b) => a.start - b.start);
}
export function subtitleIssues(t: Timeline, track: string, limit = 17) {
  const issues: {
    id: string;
    kind: "overlap" | "speed";
    at: number;
    other?: string;
    cps?: number;
    frames?: number;
  }[] = [];
  let active: Clip | undefined;
  for (const c of cueRows(t, track)) {
    if (active && active.start + active.duration > c.start)
      issues.push({
        id: active.id,
        kind: "overlap",
        at: c.start,
        other: c.id,
        frames:
          Math.min(active.start + active.duration, c.start + c.duration) -
          c.start,
      });
    const chars = Array.from(c.text.replace(/\s+/gu, " ").trim()).length,
      cps = chars / (c.duration / t.fps);
    if (cps > limit)
      issues.push({
        id: c.id,
        kind: "speed",
        at: c.start,
        cps: Math.round(cps * 10) / 10,
      });
    if (!active || c.start + c.duration >= active.start + active.duration)
      active = c;
  }
  return issues;
}
export function applySubtitles(
  t: Timeline,
  a: SubtitleOperation,
  defaults: Omit<Clip, "id" | "track" | "start" | "duration">,
) {
  if (a.op === "subtitleReplace") {
    const allowed = new Set(
        a.tracks.map((id) => {
          const tr = subtitleLane(t, id);
          if (!subtitleMeta(t, tr)) throw Error("Выберите языковую дорожку");
          return id;
        }),
      ),
      pattern = new RegExp(literal(a.find), a.caseSensitive ? "gu" : "giu");
    const rows = findSubtitleText(
      t,
      [...allowed],
      a.find,
      a.caseSensitive,
    ).filter((c) => !a.cue || c.id === a.cue);
    if (!rows.length) throw Error("Совпадений нет");
    for (const c of rows) {
      const next = c.text.replace(pattern, () => a.replace);
      if (!next.trim() || next.length > 800)
        throw Error("Замена даёт пустую или слишком длинную реплику");
      c.text = next;
    }
    return;
  }
  if (a.op === "subtitleTrimOverlap") {
    const c = t.clips.find((v) => v.id === a.id),
      next = t.clips.find((v) => v.id === a.next);
    if (
      !c ||
      !next ||
      c.track !== next.track ||
      c.start >= next.start ||
      c.start + c.duration <= next.start
    )
      throw Error("Выберите перекрывающиеся реплики с разным началом");
    const tr = subtitleLane(t, c.track);
    if (!subtitleMeta(t, tr)) throw Error("Выберите языковую дорожку");
    c.duration = next.start - c.start;
    c.fadeOut = Math.min(c.fadeOut, Math.max(0, c.duration - c.fadeIn));
    return;
  }
  const id = a.op === "subtitleTrack" ? a.id : a.track,
    lang = titleLanguage(a.language);
  let tr = t.tracks.find((v) => v.id === id);
  if (tr && a.op === "subtitleImport" && a.mode === "new")
    throw Error("Такой ID дорожки уже занят");
  if (!tr) {
    if (a.op === "subtitleImport" && a.mode !== "new")
      throw Error("Выбранная дорожка уже отсутствует");
    tr = {
      id,
      name: a.label ?? "Субтитры · " + lang,
      kind: "title",
      locked: false,
      muted: subtitleTracks(t).length > 0,
    };
    t.tracks.push(tr);
  } else subtitleLane(t, id);
  tr.subtitle = {
    ...tr.subtitle,
    language: lang,
    label: a.label ?? tr.subtitle?.label ?? tr.name,
  };
  if (a.op === "subtitleTrack") return;
  const { cues, header, preamble } = parseSubtitles(
    a.text,
    a.format,
    t,
    a.clock,
  );
  if (a.mode === "replace") {
    const ids = new Set(t.clips.filter((c) => c.track === id).map((c) => c.id));
    t.clips = t.clips.filter((c) => !ids.has(c.id));
    if (t.transitions)
      t.transitions = t.transitions.filter(
        (v) => !ids.has(v.left ?? "") && !ids.has(v.right ?? ""),
      );
  }
  if (a.format === "vtt" && preamble) tr.subtitle.vttPreamble = preamble;
  if (a.format === "vtt")
    tr.subtitle.vttHeader = [
      ...new Set([
        ...(a.mode === "append" ? (tr.subtitle.vttHeader ?? []) : []),
        ...header,
      ]),
    ];
  for (const cue of cues) {
    const align = /\balign:(start|left|center|middle|end|right)\b/.exec(
      cue.meta.settings ?? "",
    )?.[1];
    t.clips.push({
      ...defaults,
      size: 5.3,
      panY: 0.84,
      outlineEnabled: true,
      outlineColor: "#141414",
      outlineWidth: 0.23,
      ...tr.captionStyle,
      id: crypto.randomUUID(),
      track: id,
      start: cue.start,
      duration: cue.end - cue.start,
      text: cue.text,
      subtitleCue: cue.meta,
      ...(align
        ? {
            align:
              align === "start" || align === "left"
                ? "left"
                : align === "end" || align === "right"
                  ? "right"
                  : "center",
          }
        : {}),
    });
  }
}
function stamp(ms: number, fmt: SubtitleFormat) {
  const pad = (v: number, n = 2) => String(v).padStart(n, "0");
  return (
    pad(Math.floor(ms / 3600000)) +
    ":" +
    pad(Math.floor(ms / 60000) % 60) +
    ":" +
    pad(Math.floor(ms / 1000) % 60) +
    (fmt === "srt" ? "," : ".") +
    pad(ms % 1000, 3)
  );
}
export function serializeSubtitles(
  t: Timeline,
  track: string,
  fmt: SubtitleFormat,
  reference: SubtitleClock = "relative",
  range?: { start: number; end: number },
) {
  const lane = subtitleTracks(t).find((v) => v.id === track);
  if (!lane) throw Error("Языковая дорожка отсутствует");
  const start = range?.start ?? 0,
    end = range?.end ?? Infinity,
    shift = origin(t, reference) - (reference === "relative" ? start : 0);
  const rows = cueRows(t, track).filter(
    (c) => c.start < end && c.start + c.duration > start,
  );
  const chunks = rows.map((c, i) => {
    const meta = c.subtitleCue,
      same = meta?.format === fmt;
    const name =
      fmt === "srt" ? String(i + 1) : same ? meta?.identifier : undefined;
    const setting =
      fmt === "vtt" && same && meta?.settings ? " " + meta.settings : "";
    const time = (at: number) => stamp(rescale(at + shift, t, 1000), fmt);
    const payload =
      same && meta?.payload && meta.plain === c.text
        ? meta.payload
        : escapeText(c.text);
    return [
      name,
      time(Math.max(start, c.start)) +
        " --> " +
        time(Math.min(end, c.start + c.duration)) +
        setting,
      payload,
    ]
      .filter((v) => v !== undefined)
      .join("\n");
  });
  if (fmt === "vtt")
    chunks.unshift(
      "WEBVTT" + (lane.subtitle.vttPreamble ?? ""),
      ...(lane.subtitle.vttHeader ?? []),
    );
  return chunks.join("\n\n") + "\n";
}
export function captionsForRender(
  p: import("./model.ts").Project,
  spec?: CaptionDelivery,
) {
  if (!spec) return p;
  const selected = new Set(spec.tracks);
  const tracks = p.timeline.tracks.map((tr) =>
    subtitleMeta(p.timeline, tr)
      ? { ...tr, muted: spec.mode !== "burn" || !selected.has(tr.id) }
      : tr,
  );
  return { ...p, timeline: { ...p.timeline, tracks } };
}
