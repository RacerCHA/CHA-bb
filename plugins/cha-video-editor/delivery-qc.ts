import { spawn, execFile as exec } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import {
  timebase,
  formatTimecode,
  parseTimecode,
  rational,
} from "./timebase.ts";
const binary = (n: string) =>
  ["/opt/homebrew/bin/" + n, "/usr/local/bin/" + n].find(existsSync) ?? n;
export async function fullQC(file: string, signal: AbortSignal) {
  const { stdout } = await promisify(exec)(
    binary("ffprobe"),
    [
      "-v",
      "error",
      "-count_frames",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      file,
    ],
    { signal, maxBuffer: 4e6 },
  );
  const info = JSON.parse(stdout),
    video = info.streams.find(
      (s: { codec_type: string }) => s.codec_type === "video",
    ),
    audio = info.streams.find(
      (s: { codec_type: string }) => s.codec_type === "audio",
    );
  const duration = Number(info.format.duration),
    rate = rational(video?.avg_frame_rate) ?? { num: 25, den: 1 },
    tag = video?.tags?.timecode ?? info.format.tags?.timecode;
  const clock = {
    ...timebase(rate),
    dropFrame: !!tag?.includes(";"),
    startFrame: 0,
  };
  if (tag)
    try {
      clock.startFrame = parseTimecode(tag, clock);
    } catch {}
  const args = ["-hide_banner", "-nostdin", "-nostats", "-i", file];
  if (video)
    args.push(
      "-map",
      "0:v:0",
      "-vf",
      "blackdetect=d=0.25:pix_th=0.10,freezedetect=n=-60dB:d=0.5",
    );
  if (audio)
    args.push("-map", "0:a:0", "-af", "ebur128=peak=true:framelog=verbose");
  const intervals: {
    kind: string;
    start: number;
    end: number;
    inTC: string;
    outTC: string;
  }[] = [];
  let totalCandidates = 0,
    freeze: number | undefined;
  const add = (kind: string, a: number, b: number) => {
    totalCandidates++;
    if (intervals.length >= 1000) return;
    const tc = (s: number) =>
      formatTimecode(Math.round((s * rate.num) / rate.den), clock);
    intervals.push({ kind, start: a, end: b, inTC: tc(a), outTC: tc(b) });
  };
  let tail = "",
    partial = "";
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(binary("ffmpeg"), [...args, "-f", "null", "-"], {
      signal,
      stdio: ["ignore", "ignore", "pipe"],
    });
    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      tail = (tail + chunk).slice(-16000);
      const lines = (partial + chunk).split(/\r?\n/);
      partial = lines.pop()!;
      for (const line of lines) {
        const black = line.match(/black_start:([\d.]+) black_end:([\d.]+)/);
        if (black) add("black", +black[1], +black[2]);
        const f = line.match(/freeze_(start|end):\s*([\d.]+)/);
        if (f?.[1] === "start") freeze = +f[2];
        if (f?.[1] === "end" && freeze !== undefined) {
          add("freeze", freeze, +f[2]);
          freeze = undefined;
        }
      }
    });
    proc.once("error", reject);
    proc.once("close", (code) =>
      code === 0 ? resolve() : reject(Error("FFmpeg QC: " + tail.slice(-450))),
    );
  });
  if (freeze !== undefined) add("freeze", freeze, duration);
  const sum = tail.split("Summary:").at(-1) ?? "",
    number = (re: RegExp) => {
      const v = re.exec(sum)?.[1];
      return v && Number.isFinite(+v) ? +v : null;
    };
  return {
    durationSeconds: duration,
    frames: video ? Number(video.nb_read_frames) : null,
    rate: video ? rate : null,
    timecode: tag,
    bytes: Number(info.format.size),
    channels: audio?.channels ?? 0,
    audioHz: audio ? Number(audio.sample_rate) : null,
    pixelFormat: video?.pix_fmt,
    videoCodec: video?.codec_name,
    audioCodec: audio?.codec_name,
    integratedLUFS: number(/\bI:\s*([-\d.]+) LUFS/),
    truePeakDBTP: number(/Peak:\s*([-\d.]+) dBFS/),
    subtitles: info.streams
      .filter((s: { codec_type: string }) => s.codec_type === "subtitle")
      .map((s: any) => ({ codec: s.codec_name, language: s.tags?.language })),
    totalCandidates,
    candidates: intervals,
    thresholds: {
      blackMinSeconds: 0.25,
      blackPixelThreshold: 0.1,
      freezeMinSeconds: 0.5,
      freezeNoiseDB: -60,
    },
    scope: "whole decoded file",
  };
}
