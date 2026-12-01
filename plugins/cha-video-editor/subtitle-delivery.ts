import { mkdtemp, writeFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { basename, dirname, extname, join } from "node:path";
import type { Project, Timeline } from "./model.ts";
import {
  cueRows,
  serializeSubtitles,
  subtitleTracks,
  type CaptionDelivery,
  type SubtitleFormat,
} from "./subtitles.ts";

const ff =
    ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ??
    "ffmpeg",
  execute = promisify(execFile);
const languageCodes: Record<string, string> = {
  ru: "rus",
  en: "eng",
  uk: "ukr",
  de: "deu",
  fr: "fra",
  es: "spa",
  pt: "por",
  it: "ita",
  ar: "ara",
  ja: "jpn",
  zh: "zho",
  ko: "kor",
  nl: "nld",
  sv: "swe",
  fi: "fin",
  no: "nor",
  da: "dan",
  pl: "pol",
  cs: "ces",
  sk: "slk",
  tr: "tur",
  he: "heb",
  fa: "fas",
  el: "ell",
  hi: "hin",
  kk: "kaz",
  be: "bel",
  et: "est",
  lv: "lav",
  lt: "lit",
  hy: "hye",
  ka: "kat",
  az: "aze",
  ro: "ron",
  hu: "hun",
  bg: "bul",
  id: "ind",
  vi: "vie",
  th: "tha",
};
export type CaptionFile = {
  track: string;
  language: string;
  path: string;
  filename: string;
  mime: string;
};
export function checkCaptionDelivery(
  t: Timeline,
  spec: CaptionDelivery | undefined,
  container: "mp4" | "mov" | "wav",
) {
  if (!spec || spec.mode === "off") return;
  if (!spec.tracks.length) throw Error("Выберите языковые дорожки для сдачи");
  if (new Set(spec.tracks).size !== spec.tracks.length)
    throw Error("Языковая дорожка указана дважды");
  const tracks = subtitleTracks(t);
  for (const id of spec.tracks)
    if (!tracks.some((tr) => tr.id === id))
      throw Error("Выбранная языковая дорожка отсутствует");
  if ((spec.mode === "embed" || spec.mode === "burn") && container === "wav")
    throw Error("В WAV субтитры можно сдать отдельным файлом");
}
export function sidecarName(
  file: string,
  track: string,
  language: string,
  format: SubtitleFormat,
) {
  return (
    basename(file, extname(file)) + "." + language + "." + track + "." + format
  );
}
// mov_text has a single active sample per language. Preserve simultaneously visible cues as lines
// in a single sample and restore the remaining cue when the shorter one ends.
function mergedIntervals(t: Timeline, track: string) {
  const cues = cueRows(t, track),
    changes = new Map<number, { add: typeof cues; remove: typeof cues }>();
  for (const c of cues) {
    for (const [n, k] of [
      [c.start, "add"],
      [c.start + c.duration, "remove"],
    ] as const) {
      let v = changes.get(n);
      if (!v) {
        v = { add: [], remove: [] };
        changes.set(n, v);
      }
      v[k].push(c);
    }
  }
  const times = [...changes.keys()].sort((a, b) => a - b),
    active = new Set<(typeof cues)[number]>(),
    out: typeof cues = [];
  for (let i = 0; i < times.length - 1; i++) {
    const at = times[i],
      e = changes.get(at)!;
    e.remove.forEach((c) => active.delete(c));
    e.add.forEach((c) => active.add(c));
    if (!active.size) continue;
    const rows = [...active];
    out.push({
      ...rows[0],
      id: "mux" + i,
      text: rows.map((c) => c.text).join("\n"),
      subtitleCue: undefined,
      start: at,
      duration: times[i + 1] - at,
    });
  }
  return { ...t, clips: out };
}
export async function finalizeCaptionOutput(
  p: Project,
  spec: CaptionDelivery | undefined,
  renderedFile: string,
  signal: AbortSignal,
  range?: { start: number; end: number },
): Promise<CaptionFile[]> {
  if (!spec || spec.mode === "off" || spec.mode === "burn") return [];
  const ext = extname(renderedFile).toLowerCase(),
    container =
      ext === ".mov"
        ? "mov"
        : ext === ".mp4"
          ? "mp4"
          : ext === ".wav"
            ? "wav"
            : undefined;
  if (!container) throw Error("Неизвестный контейнер субтитров");
  checkCaptionDelivery(p.timeline, spec, container);
  const tracks = spec.tracks.map(
    (id) => subtitleTracks(p.timeline).find((tr) => tr.id === id)!,
  );
  const dir = await mkdtemp(join(dirname(renderedFile), ".captions-"));
  const finished: string[] = [];
  try {
    const result: CaptionFile[] = [],
      args = ["-v", "error", "-nostdin", "-y", "-i", renderedFile];
    for (const [i, tr] of tracks.entries()) {
      signal.throwIfAborted();
      const fmt = spec.mode === "embed" ? "srt" : (spec.format ?? "srt"),
        tl =
          spec.mode === "embed"
            ? mergedIntervals(p.timeline, tr.id)
            : p.timeline;
      const content = serializeSubtitles(tl, tr.id, fmt, "relative", range),
        file = join(dir, "track" + i + "." + fmt);
      if (spec.mode === "embed" && !content.trim())
        throw Error("Нет реплик в диапазоне встроенной дорожки " + tr.name);
      await writeFile(file, content);
      if (spec.mode === "sidecar") {
        const filename = sidecarName(
          renderedFile,
          tr.id,
          tr.subtitle.language,
          fmt,
        );
        result.push({
          track: tr.id,
          language: tr.subtitle.language,
          path: join(dirname(renderedFile), filename),
          filename,
          mime: fmt === "srt" ? "application/x-subrip" : "text/vtt",
        });
      } else args.push("-f", "srt", "-i", file);
    }
    if (spec.mode === "sidecar") {
      for (const [i, item] of result.entries()) {
        signal.throwIfAborted();
        await rename(
          join(dir, "track" + i + "." + (spec.format ?? "srt")),
          item.path,
        );
        finished.push(item.path);
      }
      return result;
    }
    args.push("-map", "0:v?", "-map", "0:a?");
    tracks.forEach((_, i) => args.push("-map", i + 1 + ":s:0"));
    args.push("-map_metadata", "0", "-c", "copy", "-c:s", "mov_text");
    tracks.forEach((tr, i) => {
      const code = tr.subtitle.language.split("-")[0].toLowerCase();
      args.push(
        "-metadata:s:s:" + i,
        "language=" +
          (languageCodes[code] ?? (code.length === 3 ? code : "und")),
        "-metadata:s:s:" + i,
        "handler_name=" + (tr.subtitle.label ?? tr.name),
        "-disposition:s:" + i,
        i === 0 ? "default" : "0",
      );
    });
    const out = join(dir, "muxed" + ext);
    args.push("-movflags", container === "mov" ? "+write_colr" : "+faststart+write_colr", out);
    await execute(ff, args, { signal, timeout: 3600000, maxBuffer: 1048576 });
    signal.throwIfAborted();
    await rename(out, renderedFile);
    return [];
  } catch (e) {
    await Promise.all(finished.map((f) => rm(f, { force: true })));
    throw e;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
