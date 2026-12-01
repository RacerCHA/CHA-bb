import { sourceTimecode, mediaFrameCount } from "./timebase.ts";
import { unpackRGB } from "./scope-pixels.ts";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { endFrame, timecode, type Clip, type Project } from "./model.ts";
import { graphAtNode, emptyGraph } from "./grade-graph.ts";
import { scopeAnalysis as analyzeSignal } from "./signal-analysis.ts";
import { programSample } from "./engine.ts";
const exec = promisify(execFile);
const bin =
  ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find(existsSync) ??
  "ffmpeg";
export const measureInput = z.object({
  pipeline: z.enum(["delivery8", "master10"]).default("delivery8"),
  source: z.enum(["program", "media", "node"]),
  clip: z.string().max(96).optional(),
  node: z.string().max(96).optional(),
  bypassGrade: z.boolean().default(false),
  audio: z.boolean().default(true),
  referencePixels: z.boolean().default(false),
  scale: z
    .object({
      bits: z.union([z.literal(8), z.literal(10), z.literal(12)]),
      range: z.enum(["video", "full"]),
    })
    .optional(),
  point: z
    .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })
    .optional(),
  region: z
    .object({
      x: z.number().min(0).max(1),
      y: z.number().min(0).max(1),
      width: z.number().positive().max(1),
      height: z.number().positive().max(1),
    })
    .refine(
      (v) => v.x + v.width <= 1.0000001 && v.y + v.height <= 1.0000001,
      "Область выходит за кадр",
    )
    .optional(),
  media: z.string().optional(),
  frame: z.number().int().min(0).max(5184000),
  seconds: z.number().min(0).max(30).default(3).describe("Audio interval in seconds, up to 30. Use 0 for a still measurement without audio."),
});
export type MeasureInput = z.input<typeof measureInput>;
export { analyzeSignal as analyzeRGB };
function peakChannels(wav: Buffer) {
  let at = 12;
  const peak = [0, 0];
  while (at + 8 <= wav.length) {
    const name = wav.toString("ascii", at, at + 4),
      len = wav.readUInt32LE(at + 4),
      start = at + 8;
    if (name === "data") {
      for (let i = start; i + 5 < Math.min(wav.length, start + len); i += 6) {
        for (let c = 0; c < 2; c++)
          peak[c] = Math.max(
            peak[c],
            Math.abs(wav.readIntLE(i + c * 3, 3)) / 8388608,
          );
      }
      break;
    }
    at = start + len + (len % 2);
  }
  return peak.map((v) => (v ? 20 * Math.log10(v) : null));
}
function value(s: string | undefined) {
  const n = Number(s);
  return s !== undefined && Number.isFinite(n) && n > -120 ? n : null;
}
async function loudness(path: string, signal: AbortSignal) {
  const { stderr } = await exec(
    bin,
    [
      "-hide_banner",
      "-nostdin",
      "-i",
      path,
      "-af",
      "ebur128=peak=true:framelog=info",
      "-f",
      "null",
      "-",
    ],
    { signal, timeout: 60000, maxBuffer: 2e6 },
  );
  const sum = stderr.split("Summary:").at(-1) ?? "",
    last = [...stderr.matchAll(/M:\s*([-\d.]+)\s+S:\s*([-\d.]+)/g)].at(-1);
  const peak = peakChannels(await readFile(path)),
    i = value(/I:\s*([-\d.]+) LUFS/.exec(sum)?.[1]);
  return {
    channels: peak,
    integrated:
      peak.every((v) => v === null) || i === null || i <= -70 ? null : i,
    momentary: value(last?.[1]),
    shortTerm: value(last?.[2]),
    truePeak: value(/Peak:\s*([-\d.]+) dBFS/.exec(sum)?.[1]),
  };
}
export async function measureProject(
  project: Project,
  source: (id: string) => string,
  input: MeasureInput,
  signal: AbortSignal,
) {
  const q = measureInput.parse(input),
    fps = project.timeline.fps;
  const sequence=project.timeline;
  const stamp=(frame:number)=>q.source==="media"?sourceTimecode(frame,project.media.find(m=>m.id===q.media),sequence):timecode(frame,sequence);
  let name = project.timeline.name,
    video = true,
    audio = true;
  const selected =
    q.source === "node"
      ? project.timeline.clips.find((c) => c.id === q.clip)
      : undefined;
  if (
    q.source === "node" &&
    (!selected?.media ||
      !q.node ||
      q.frame < selected.start ||
      q.frame >= selected.start + selected.duration)
  )
    throw Error("Укажите узел видеоклипа и кадр внутри клипа на таймлайне");
  if (q.bypassGrade && q.source === "program") {
    if (q.clip && !project.timeline.clips.some((c) => c.id === q.clip))
      throw Error("Клип сравнения отсутствует в проекте");
    project = {
      ...project,
      timeline: {
        ...project.timeline,
        clips: project.timeline.clips.map((c) =>
          c.media &&
          (!q.clip || c.id === q.clip) &&
          project.timeline.tracks.some(
            (t) => t.id === c.track && t.kind === "video",
          )
            ? {
                ...c,
                gradeGraph: { ...(c.gradeGraph ?? emptyGraph()), bypass: true },
              }
            : c,
        ),
      },
    };
  }
  if (q.source === "media" || selected) {
    const m = project.media.find((a) => a.id === (selected?.media ?? q.media));
    if (!m) throw Error("Выберите исходник измерения");
    name = m.name;
    video = m.kind !== "audio";
    audio = m.hasAudio;
    const dur =
      m.kind === "image"
        ? Math.max(1, q.frame + 1)
        : mediaFrameCount(m,sequence);
    const kind = video ? "video" : "audio";
    const c: Clip = {
      id: "scope",
      track: "scope",
      media: m.id,
      text: "",
      start: 0,
      source: 0,
      duration: dur,
      gain: 0,
      fadeIn: 0,
      fadeOut: 0,
      contrast: 1,
      brightness: 0,
      saturation: 1,
      panX: 0,
      panY: 0,
      fit: "contain",
      size: 7,
      color: "#ffffff",
    };
    if (selected) {
      name = m.name + " · " + q.node;
      Object.assign(c, {
        start: selected.start,
        source: selected.source,
        duration: selected.duration,
        brightness: selected.brightness,
        contrast: selected.contrast,
        saturation: selected.saturation,
        lut: selected.lut,
        curves: {
          brightness: selected.curves?.brightness,
          contrast: selected.curves?.contrast,
          saturation: selected.curves?.saturation,
        },
        gradeGraph: graphAtNode(selected.gradeGraph ?? emptyGraph(), q.node!),
      });
      c.curves = Object.fromEntries(
        Object.entries(c.curves ?? {}).filter(([, v]) => v),
      );
      audio = false;
    }
    const size = (n: number) => Math.max(2, 2 * Math.round(n / 2));
    project = {
      ...project,
      timeline: {
        name,
        timebase: sequence.timebase,
        colorManagement: sequence.colorManagement,
        width: size(m.width || 320),
        height: size(m.height || 180),
        fps,
        tracks: [
          { id: "scope", name: "Source", kind, muted: false, locked: false },
        ],
        clips: [c],
        ...(selected
          ? {
              luts: project.timeline.luts,
              cameraLuts: project.timeline.cameraLuts,
            }
          : {}),
        markers: [],
      },
    };
  }
  audio = audio && q.audio && q.seconds > 0;
  const total = endFrame(project.timeline);
  if (q.frame >= total)
    throw Error("Курсор за пределами измеряемого материала");
  const span = Math.min(
    total - q.frame,
    Math.max(1, Math.round(q.seconds * fps)),
  );
  const dir = await mkdtemp(join(tmpdir(), "cha-scopes-"));
  try {
    const ratio = project.timeline.width / project.timeline.height;
    const size = {
      width: Math.max(2, Math.round(Math.min(384, 216 * ratio))),
      height: Math.max(2, Math.round(Math.min(216, 384 / ratio))),
    };
    let pixels: string | undefined;
    let picture: ReturnType<typeof analyzeSignal> | null = null,
      sound: Awaited<ReturnType<typeof loudness>> | null = null;
    if (video) {
      const out = join(dir, "frame.rgb");
      await programSample(project, source, q.frame, 1, out, signal, {
        ...size,
        pipeline: q.pipeline,
      });
      const bytes = await readFile(out);
      picture = analyzeSignal(
        unpackRGB(bytes, q.pipeline),
        size.width,
        size.height,
        3,
        q.region,
        q.point,
        q.scale,
      );
      if (q.referencePixels) pixels = bytes.toString("base64");
    }
    if (audio) {
      const out = join(dir, "sound.wav");
      await programSample(project, source, q.frame, span, out, signal);
      sound = await loudness(out, signal);
    }
    return {
      source: q.source,
      media: selected?.media ?? q.media ?? null,
      clip: q.clip ?? null,
      node: q.node ?? null,
      sampledFrom: "originals via FFmpeg",
      workingSpace: "SDR Rec.709 primaries / sRGB transfer",
      ...(sequence.colorManagement?.enabled?{gradingSpace:"BT.2020/PQ",displayTransform:"SDR/sRGB 100 nit",masterOutput:sequence.colorManagement.output,decodedDeliveryProbe:"cha_ve_color_probe"}:{}),
      pipeline: q.pipeline,
      sampleBits: q.pipeline === "master10" ? 10 : 8,
      storageBits: q.pipeline === "master10" ? 16 : 8,
      pixelFormat: q.pipeline === "master10" ? "rgb48le" : "rgb24",
      bypassGrade: q.bypassGrade,
      pixels,
      name,
      frame: q.frame,
      timecode: stamp(q.frame),
      fps,
      endFrameExclusive: q.frame + span,
      endTimecodeExclusive: stamp(q.frame + span),
      frameSeconds: q.frame / fps,
      spanSeconds: span / fps,
      revision: project.revision,
      picture,
      sound,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export type Measurement = Awaited<ReturnType<typeof measureProject>>;
