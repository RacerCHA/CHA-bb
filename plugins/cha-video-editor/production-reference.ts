import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import https from "node:https";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { SourceSpan, Shot } from "./production-model.ts";
import { programFrame } from "./engine.ts";
import type { Project } from "./model.ts";
const execute = promisify(execFile);
function publicAddress(address: string) {
  if (isIP(address) === 6)
    return (
      /^[23][a-f\d]{3}:/i.test(address) && !address.startsWith("2001:db8:")
    );
  const [a, b] = address.split(".").map(Number);
  return (
    a > 0 &&
    a < 224 &&
    a !== 10 &&
    a !== 127 &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) &&
    !(a === 192 && (b === 168 || b === 0)) &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 198 && (b === 18 || b === 19))
  );
}
export async function downloadReference(
  input: string,
  destination: string,
  signal: AbortSignal,
) {
  let url = new URL(input);
  for (let redirects = 0; redirects < 5; redirects++) {
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443")
    )
      throw Error("Нужна публичная HTTPS-ссылка на медиафайл");
    const addresses = await lookup(url.hostname, { all: true });
    if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
      throw Error("Ссылка должна указывать на публичный медиафайл");
    const pinned = addresses[0];
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const req = https.get(
          url,
          {
            signal,
            family: pinned.family,
            lookup: (_host, _opt, cb) =>
              cb(null, pinned.address, pinned.family),
          },
          resolve,
        );
        req.setTimeout(20000, () =>
          req.destroy(Error("Источник не ответил за 20 с")),
        );
        req.once("error", reject);
      },
    );
    if (
      response.statusCode &&
      [301, 302, 303, 307, 308].includes(response.statusCode) &&
      response.headers.location
    ) {
      response.resume();
      url = new URL(response.headers.location, url);
      continue;
    }
    if (response.statusCode !== 200) {
      response.resume();
      throw Error("Медиасервер ответил " + response.statusCode);
    }
    if (response.headers["content-type"]?.includes("text/html")) {
      response.destroy();
      throw Error(
        "Это HTML-страница. Укажите ссылку на исходный видео-, аудиофайл или изображение.",
      );
    }
    let bytes = 0;
    await pipeline(
      response,
      new Transform({
        transform(c, _enc, cb) {
          bytes += c.length;
          cb(
            bytes > 256 * 1024 * 1024
              ? Error("Ссылочный импорт ограничен 256 МБ")
              : null,
            c,
          );
        },
      }),
      createWriteStream(destination, { flags: "wx" }),
      { signal },
    );
    return { url: url.href, bytes };
  }
  throw Error("Слишком много перенаправлений");
}
export async function detectCuts(
  file: string,
  span: SourceSpan,
  fps: number,
  signal: AbortSignal,
) {
  const duration = (span.last - span.first) / fps;
  const { stderr } = await execute(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostdin",
      "-ss",
      String(span.first / fps),
      "-t",
      String(duration),
      "-i",
      file,
      "-an",
      "-vf",
      "scale=160:-2,select='gt(scene,0.34)',showinfo",
      "-fps_mode",
      "vfr",
      "-f",
      "null",
      "-",
    ],
    { signal, timeout: 120000, maxBuffer: 8 * 1024 * 1024 },
  );
  const frames = [span.first];
  for (const m of stderr.matchAll(/\bpts_time:([\d.e+-]+)/g)) {
    const f = span.first + Math.round(Number(m[1]) * fps);
    if (f > frames.at(-1)! + 2 && f < span.last - 2) frames.push(f);
  }
  return frames.concat(span.last);
}
export function checkedSpan(
  project: Project,
  span: SourceSpan,
  fps = project.timeline.fps,
) {
  const m = project.media.find((v) => v.id === span.media);
  if (!m) throw Error("Исходник отсутствует: " + span.media);
  if (m.kind !== "image" && span.last > Math.ceil(m.seconds * fps - 1e-7))
    throw Error("Диапазон выходит за пределы " + m.name);
  return m;
}
export async function compareShot(
  p: Project,
  source: (id: string) => string,
  shot: Shot,
  position: number,
  at: number,
  last: number | undefined,
  signal: AbortSignal,
) {
  const ref = shot.reference ?? shot.source;
  const cut = p.timeline.clips.find((c) => c.id === shot.id);
  if (!cut) throw Error("Сначала разместите раскадровку в секвенции");
  const duration = cut.duration,
    stop = last ?? at;
  if (stop < at || stop >= duration)
    throw Error("Укажите кадр в диапазоне 0…" + (duration - 1));
  const frames = [...new Set([at, Math.floor((at + stop) / 2), stop])];
  const probes = [];
  for (const f of frames) {
    const referenceFrame = Math.min(
      ref.last - 1,
      ref.first + Math.floor((f * (ref.last - ref.first)) / duration),
    );
    const png = await execute(
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-ss",
        String(referenceFrame / p.timeline.fps),
        "-i",
        source(ref.media),
        "-frames:v",
        "1",
        "-vf",
        "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2",
        "-f",
        "mjpeg",
        "pipe:1",
      ],
      { encoding: "buffer", signal, maxBuffer: 12_000_000 },
    );
    const program = await programFrame(p, source, position + f, signal);
    const pixels = async (data: Buffer) => {
      const { spawn } = await import("node:child_process");
      return new Promise<Buffer>((resolve, reject) => {
        const child = spawn(
          "ffmpeg",
          [
            "-v",
            "error",
            "-f",
            "mjpeg",
            "-i",
            "pipe:0",
            "-vf",
            "scale=64:36:force_original_aspect_ratio=decrease,pad=64:36:(ow-iw)/2:(oh-ih)/2",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
          ],
          { signal },
        );
        const chunks: Buffer[] = [];
        child.stdout.on("data", (c) => chunks.push(c));
        child.on("error", reject);
        child.on("close", (c) =>
          c
            ? reject(Error("Не удалось декодировать пробу"))
            : resolve(Buffer.concat(chunks)),
        );
        child.stdin.on("error", () => {});
        child.stdin.end(data);
      });
    };
    const [a, b] = await Promise.all([pixels(png.stdout), pixels(program)]);
    const mae = a.reduce((v, x, i) => v + Math.abs(x - b[i]), 0) / a.length;
    probes.push({
      timelineFrame: position + f,
      referenceFrame,
      meanAbsoluteRGB8: mae,
      reference: "data:image/jpeg;base64," + png.stdout.toString("base64"),
      program: "data:image/jpeg;base64," + program.toString("base64"),
    });
  }
  return {
    source: ref.media,
    shot: shot.id,
    units: "frames / RGB8, 64×36",
    probes,
  };
}

/** Small, source-based observations for the storyboard; only report decoded signal. */
export async function shotObservations(
  file: string,
  span: SourceSpan,
  fps: number,
  hasAudio: boolean,
  kind: "video" | "audio" | "image",
  signal: AbortSignal,
) {
  const seconds = (span.last - span.first) / fps,
    at = String(span.first / fps);
  const run = async (args: string[]) =>
    execute("ffmpeg", ["-hide_banner", "-nostdin", "-threads", "2", ...args], {
      signal,
      timeout: 90000,
      maxBuffer: 4 * 1024 * 1024,
      encoding: "buffer",
    });
  const visual = async () => {
    if (kind === "audio") return { movement: "", pause: "" };
    if (kind === "image")
      return { movement: "Статичное изображение", pause: "" };
    const sample = Math.min(seconds, 24),
      stride = 32 * 18;
    const { stdout } = await run([
      "-v",
      "error",
      "-ss",
      at,
      "-i",
      file,
      "-t",
      String(sample),
      "-an",
      "-vf",
      "fps=4,scale=32:18,format=gray",
      "-f",
      "rawvideo",
      "pipe:1",
    ]);
    const count = Math.floor(stdout.length / stride);
    if (count < 2) return { movement: "Один визуальный отсчёт", pause: "" };
    let total = 0,
      steady = 0,
      maxSteady = 0;
    for (let i = 1; i < count; i++) {
      let diff = 0;
      for (let n = 0; n < stride; n++)
        diff += Math.abs(stdout[i * stride + n] - stdout[(i - 1) * stride + n]);
      diff /= stride;
      total += diff;
      steady = diff < 1.6 ? steady + 1 : 0;
      maxSteady = Math.max(maxSteady, steady);
    }
    const mean = total / (count - 1);
    return {
      movement:
        (mean < 1.6
          ? "Практически неподвижный план"
          : mean < 9
            ? "Плавное изменение кадра"
            : "Заметное изменение кадра") +
        " · ΔY8 " +
        mean.toFixed(1),
      pause:
        maxSteady >= 2
          ? "Участок визуального покоя " + (maxSteady / 4).toFixed(2) + " с"
          : "",
    };
  };
  const sound = async () => {
    if (!hasAudio) return "Источник без звуковой дорожки";
    const { stderr } = await run([
      "-ss",
      at,
      "-i",
      file,
      "-t",
      String(Math.min(seconds, 120)),
      "-vn",
      "-af",
      "volumedetect,silencedetect=noise=-42dB:d=0.25",
      "-f",
      "null",
      "-",
    ]);
    const text = stderr.toString(),
      db = /mean_volume:\s*([^\s]+) dB/.exec(text)?.[1],
      silent = /silence_start: ([0-9.]+)/.exec(text);
    return [
      db ? "Средний уровень " + db + " dBFS" : "",
      silent ? "Тишина от +" + Number(silent[1]).toFixed(2) + " с" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const [v, a] = await Promise.all([visual(), sound()]);
  return { ...v, sound: a };
}
