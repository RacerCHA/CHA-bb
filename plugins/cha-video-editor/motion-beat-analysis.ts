import { analyzeMusicFromSignal } from "@hyperframes/core/beats";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { motionMux, probe } from "./engine.ts";
import type { MotionDocument } from "./motion-schema.ts";
export async function analyzeMotionBeats(
  doc: MotionDocument,
  path: string,
  source: (id: string) => string,
  signal: AbortSignal,
) {
  if (
    !Object.hasOwn(doc.assets, path) &&
    !Object.hasOwn(doc.embedded ?? {}, path)
  )
    throw Error("Выберите звуковой ресурс Motion");
  const tmp = await mkdtemp(join(tmpdir(), "cha-rhythm-"));
  try {
    const file = doc.assets[path]
        ? source(doc.assets[path])
        : join(tmp, "media"),
      out = join(tmp, "samples.f32");
    if (!doc.assets[path])
      await writeFile(file, Buffer.from(doc.embedded![path], "base64"));
    const m = await probe(file, path, signal);
    if (!m.hasAudio || m.seconds > 1200)
      throw Error("Для анализа подходит материал со звуком до 20 минут");
    await motionMux(
      [file],
      [
        "-map",
        "0:a:0",
        "-vn",
        "-t",
        "1200",
        "-ar",
        "12000",
        "-ac",
        "1",
        "-c:a",
        "pcm_f32le",
        "-f",
        "f32le",
        out,
      ],
      signal,
    );
    const buf = await readFile(out),
      channel = new Float32Array(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
      );
    const r = await analyzeMusicFromSignal(
      { sampleRate: 12000, channels: [channel] },
      { pause: () => new Promise<void>((ok) => setImmediate(() => ok())) },
    );
    signal.throwIfAborted();
    return {
      bpm: r.bpm,
      confidence: r.bpmConfidence,
      beats: r.beatTimes.map((time, i) => ({
        time,
        strength: r.beatStrengths[i] ?? 0.5,
      })),
    };
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
