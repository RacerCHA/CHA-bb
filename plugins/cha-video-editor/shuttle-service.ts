import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { Project } from "./model.ts";
import { endFrame } from "./model.ts";
import { evaluateTransitions } from "./transitions.ts";
import { programSample } from "./engine.ts";
import { frameSamples } from "./timebase.ts";
export const shuttleInput = z.strictObject({
  id: z.string(),
  revision: z.number().int(),
  start: z.number().int().min(0),
  end: z.number().int().positive(),
  media: z.string().optional(),
});
const ff =
    ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ??
    "ffmpeg",
  exec = promisify(execFile);
export async function shuttleAudio(
  p: Project,
  path: (id: string) => string,
  a: z.infer<typeof shuttleInput>,
  signal: AbortSignal,
) {
  const { start, end } = a,
    tl = p.timeline,
    n = end - start;
  if (p.revision !== a.revision || n < 1 || n > Math.ceil(8 * tl.fps))
    throw Error("Устаревший или слишком длинный диапазон реверса");
  const dir = await mkdtemp(join(tmpdir(), "cha-shuttle-"));
  try {
    let args: string[];
    if (a.media) {
      const m = p.media.find((v) => v.id === a.media);
      if (!m) throw Error("Исходник отсутствует");
      if (!m.hasAudio)
        return Buffer.alloc(
          (frameSamples(end, tl) - frameSamples(start, tl)) * 4,
        );
      args = [
        "-ss",
        String(start / tl.fps),
        "-i",
        path(m.id),
        "-t",
        String(n / tl.fps),
      ];
    } else {
      if (end > endFrame(tl)) throw Error("Граница за концом секвенции");
      const cuts = new Set([start, end]);
      for (const c of evaluateTransitions(p).timeline.clips)
        for (const k of [c.start, c.start + c.duration])
          if (start < k && k < end) cuts.add(k);
      const points = [...cuts].sort((a, b) => a - b),
        manifest = ["ffconcat version 1.0"];
      for (let i = 1; i < points.length; i++) {
        const file = "part" + i + ".wav";
        await programSample(
          p,
          path,
          points[i - 1],
          points[i] - points[i - 1],
          join(dir, file),
          signal,
        );
        manifest.push("file " + file);
      }
      const file = join(dir, "list.txt");
      await writeFile(file, manifest.join("\n") + "\n");
      args = ["-f", "concat", "-safe", "1", "-i", file];
    }
    const { stdout } = await exec(
      ff,
      [
        "-nostdin",
        "-v",
        "error",
        ...args,
        "-vn",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-f",
        "s16le",
        "pipe:1",
      ],
      { signal, encoding: "buffer", timeout: 30000, maxBuffer: 2500000 },
    );
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
