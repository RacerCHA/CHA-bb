import { managed, managedInput, managedOutput } from "./managed-render.ts";
import { intoWorking, type V3 } from "./managed-color.ts";
import { normalizeSource, compositeColor } from "./color-sdr.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  compositionSchema,
  trackInput,
  validateGraph,
  validateMotion,
  type Composition,
} from "./composition.ts";
import type { MotionTrack } from "./motion-track.ts";
import type { Project } from "./model.ts";
import { rateOf, rateString, mediaFrameCount } from "./timebase.ts";

let resolveRoot: (() => Promise<string | undefined>) | undefined;
export function setCompositorRoot(fn: () => Promise<string | undefined>) {
  resolveRoot = fn;
}
async function worker(config: Record<string, unknown>, signal: AbortSignal) {
  signal.throwIfAborted();
  const root =
    (await resolveRoot?.()) ?? dirname(fileURLToPath(import.meta.url));
  const python =
    process.env.CHA_VE_COMPOSITOR_PYTHON ??
    join(root, ".comp-venv", "bin", "python");
  if (!existsSync(python))
    throw Error(
      "Не установлен OpenCV для композитинга. В каталоге плагина выполните npm run setup:compositor",
    );
  const ffmpeg =
    ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ??
    "ffmpeg";
  return await new Promise<string>((resolve, reject) => {
    const proc = spawn(python, [join(root, "scripts", "compositor.py")], {
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let result = "",
      err = "";
    const abort = () => {
      if (proc.pid) {
        try {
          process.kill(
            process.platform === "win32" ? proc.pid : -proc.pid,
            "SIGKILL",
          );
        } catch {
          /* already exited */
        }
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    proc.stdout.on("data", (v) => {
      result += v;
      if (result.length > 20_000_000) abort();
    });
    proc.stderr.on("data", (v) => {
      err = (err + v.toString()).slice(-1000);
    });
    proc.once("error", reject);
    proc.stdin.on("error", () => {});
    proc.once("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else if (code !== 0)
        reject(Error(err.trim() || "Обработка композиции прервана"));
      else resolve(result);
    });
    proc.stdin.end(JSON.stringify({ ...config, ffmpeg }));
  });
}
export async function opticalTrack(
  p: Project,
  src: (id: string) => string,
  input: z.input<typeof trackInput>,
  signal: AbortSignal,
): Promise<MotionTrack> {
  const a = trackInput.parse(input),
    t = p.timeline,
    m = p.media.find((m) => m.id === a.media);
  if (m?.kind !== "video" || !m.width || !m.height)
    throw Error("Для трекинга выберите видео с доступным исходником");
  if (
    a.first > a.reference ||
    a.reference > a.last ||
    a.last >= mediaFrameCount(m, t) ||
    a.last - a.first >= 20000 ||
    a.points.length !== (a.kind === "point" ? 1 : 4) ||
    a.points.some((p) => p.some((v) => v < 0 || v > 1))
  )
    throw Error("Проверьте границы анализа, опорный кадр и точки в исходнике");
  const raw = await worker(
    {
      ...a,
      action: "track",
      fps: t.fps,
      rate: rateString(rateOf(t)),
      media: { ...m, path: src(m.id) },
    },
    signal,
  );
  const track: MotionTrack = {
    id: a.id,
    name: a.name,
    media: a.media,
    kind: a.kind,
    reference: a.reference,
    keys: JSON.parse(raw),
  };
  validateMotion(track, p.media);
  return track;
}
export async function renderComposition(
  p: Project,
  src: (id: string) => string,
  graph: Composition,
  start: number,
  count: number,
  output: string,
  signal: AbortSignal,
  maxSize?: number,
) {
  const t = p.timeline;
  validateGraph(graph, t, p.media);
  const ids = new Set(
      graph.nodes.flatMap((n) => (n.type === "source" ? [n.media] : [])),
    ),
    tracks = (t.motionTracks ?? []).filter((tr) =>
      graph.nodes.some(
        (n) =>
          (n.type === "mask" || n.type === "transform") && n.track === tr.id,
      ),
    );
  for (const tr of tracks) ids.add(tr.media);
  const wide = managed(p),
    dir = dirname(output),
    media: Record<string, unknown> = {};
  for (const id of ids) {
    const m = p.media.find((v) => v.id === id)!;
    const colorFilter = wide
      ? (await managedInput(p, m, dir)) +
        ",scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgba64le"
      : m.color
        ? normalizeSource(m.color, "rgba64le", "iw:ih", true)
        : "format=rgba64le";
    media[id] = { ...m, path: src(id), colorFilter };
  }
  const keyColors = Object.fromEntries(
    graph.nodes
      .filter((n) => n.type === "key")
      .map((n) => {
        const rgb = [1, 3, 5].map(
          (i) => parseInt(n.color.slice(i, i + 2), 16) / 255,
        ) as V3;
        return [n.id, wide ? intoWorking(rgb, "srgb", true) : rgb];
      }),
  );
  const screenFilter =
    wide && output.endsWith(".png")
      ? compositeColor("yuva444p10le") +
        "," +
        (await managedOutput(p, dir, "yuva444p10le", "screen")) +
        ",scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgba"
      : undefined;
  const scale = maxSize
    ? Math.min(1, maxSize / Math.max(t.width, t.height))
    : 1;
  const scaled: Composition =
    scale === 1
      ? graph
      : {
          ...graph,
          nodes: graph.nodes.map((n) =>
            n.type === "mask"
              ? { ...n, feather: n.feather * scale }
              : n.type === "blur"
                ? { ...n, radius: n.radius * scale }
                : n,
          ),
        };
  await worker(
    {
      action: "render",
      wide,
      dir,
      keyColors,
      screenFilter,
      graph: scaled,
      tracks,
      media,
      fps: t.fps,
      rate: rateString(rateOf(t)),
      width: Math.max(2, Math.round((t.width * scale) / 2) * 2),
      height: Math.max(2, Math.round((t.height * scale) / 2) * 2),
      start,
      count,
      single: output.endsWith(".png"),
      output,
    },
    signal,
  );
}
export const compFrameInput = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
  graph: compositionSchema,
  frame: z.number().int().min(0).max(5184000),
});
export async function compPng(
  p: Project,
  src: (id: string) => string,
  graph: Composition,
  frame: number,
  signal: AbortSignal,
) {
  const dir = await mkdtemp(join(tmpdir(), "cha-comp-"));
  try {
    const out = join(dir, "frame.png");
    await renderComposition(p, src, graph, frame, 1, out, signal, 960);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
