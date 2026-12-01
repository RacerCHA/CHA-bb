import {renderMotion} from "./motion-capture.ts";
import {proresMetadata} from "./hdr-boxes.ts";
import {defaultHdr} from "./managed-color.ts";
import {renderComposition} from "./composition-service.ts";
import {managed,outputOf,managedInput,managedOutput,hdr265,tags as managedTags} from "./managed-render.ts";
import {withWindowTracks} from "./grade-motion.ts";
import { frameSamples as samples, rescale, rateOf, rateString, audioSourceSample, sourceMetadata, formatTimecode, rational } from "./timebase.ts";
import { randomUUID } from "node:crypto";
import {atSequence, derivedSource} from "./sequences.ts";
import {renderRetime} from "./retime-render.ts";
import { masterRGB48, type SignalPipeline } from "./scope-pixels.ts";
import {gradeFilter} from "./grade-render.ts";
import { evaluateTransitions } from "./transitions.ts";
import {
  sourceColor,
  rgbSource,
  normalizeSource,
  compositeColor,
  videoTags,
  videoOutputArgs,
  h264Vui,
  movColor,
  proxyColorVersion,
} from "./color-sdr.ts";
import { clipLookup, evaluateClip } from "./finishing.ts";
import {drawTitle,saveTitle,titleFont} from "./title-raster.ts";
import {characters} from "./title-layout.ts";
import {textStyle} from "./typography.ts";
import {titleParameters} from "./title-style.ts";
import {
  motionBoundaries,
  materializeLookup,
  pictureMotion,
  gainFilter,
} from "./motion-render.ts";
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  endFrame,
  type Clip,
  type Job,
  type Media,
  type Project,
  type Track,
} from "./model.ts";

const sampleRate = 48000;
const maxPixels = 72_000_000;
const containers = [
  "mov",
  "mp4",
  "m4a",
  "3gp",
  "3g2",
  "mj2",
  "matroska",
  "webm",
  "avi",
  "mpeg",
  "mpegts",
  "mxf",
  "flv",
  "wav",
  "aiff",
  "mp3",
  "aac",
  "flac",
  "ogg",
  "ac3",
  "eac3",
  "asf",
  "png_pipe",
  "jpeg_pipe",
  "webp_pipe",
  "bmp_pipe",
  "tiff_pipe",
  "gif",
  "gif_pipe",
  "apng",
].join(",");
const images = new Set([
  "png_pipe",
  "jpeg_pipe",
  "webp_pipe",
  "bmp_pipe",
  "tiff_pipe",
  "gif_pipe",
]);
const seconds = (frames: number, fps: number) => (frames / fps).toFixed(8);
const trackTimescale = (fps:number) => {const r=rateOf(fps);return r.den===1?r.num*1000:r.num};
const microSpan = (start:number,end:number,fps:number) => ((rescale(end,fps,1000000)-rescale(start,fps,1000000))/1000000).toFixed(6);
const decimal = (n: number) => Number(n.toFixed(8)).toString();

function binary(name: string) {
  // GUI-launched macOS processes often inherit a PATH without Homebrew.
  if (process.platform === "darwin") {
    for (const prefix of ["/opt/homebrew/bin", "/usr/local/bin"]) {
      const path = join(prefix, name);
      if (existsSync(path)) return path;
    }
  }
  return name;
}

type RunOptions = {
  cwd?: string;
  files?: string[];
  signal?: AbortSignal;
  timeout?: number;
  onTime?: (s: number) => void;
};

async function run(
  name: string,
  args: string[],
  options: RunOptions = {},
): Promise<string> {
  options.signal?.throwIfAborted();
  const descriptors: number[] = [];
  try {
    for (const file of options.files ?? [])
      descriptors.push(openSync(file, "r"));
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(binary(name), args, {
        cwd: options.cwd,
        stdio: ["ignore", "pipe", "pipe", ...descriptors],
        windowsHide: true,
      });
      let stdout = "",
        stderr = "",
        partial = "";
      let timedOut = false;
      child.stdout!.setEncoding("utf8");
      child.stderr!.setEncoding("utf8");
      child.stdout!.on("data", (chunk: string) => {
        stdout = (stdout + chunk).slice(-1_000_000);
        if (!options.onTime) return;
        const lines = (partial + chunk).split(/\r?\n/);
        partial = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("out_time_us=")) continue;
          const value = Number(line.slice(12));
          if (Number.isFinite(value)) options.onTime(value / 1e6);
        }
      });
      child.stderr!.on("data", (chunk: string) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      const kill = () => {
        child.kill("SIGKILL");
      };
      const timer = options.timeout
        ? setTimeout(() => {
            timedOut = true;
            kill();
          }, options.timeout)
        : undefined;
      options.signal?.addEventListener("abort", kill, { once: true });
      if (options.signal?.aborted) kill();
      child.once("error", (error: NodeJS.ErrnoException) => {
        reject(
          error.code === "ENOENT"
            ? Error(`Не найдена программа ${name}`)
            : error,
        );
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", kill);
        if (options.signal?.aborted) reject(Error("Экспорт отменён"));
        else if (timedOut) reject(Error(`Истекло время ожидания ${name}`));
        else if (code !== 0)
          reject(
            Error(`${name}: ${stderr.trim() || "ошибка обработки медиа"}`),
          );
        else resolve(stdout);
      });
    });
  } finally {
    for (const fd of descriptors) closeSync(fd);
  }
}

// FFmpeg receives seekable descriptors. The media demuxer cannot open network
// protocols, file paths, image sequences, concat lists or playlist references.
function input(index: number, more: string[] = []) {
  return [
    "-protocol_whitelist",
    "fd",
    "-format_whitelist",
    containers,
    "-max_streams",
    "64",
    "-max_pixels",
    String(maxPixels),
    "-threads",
    "2",
    "-fd",
    String(3 + index),
    ...more,
    "-i",
    "fd:",
  ];
}
const ffmpegArgs = [
  "-hide_banner",
  "-nostdin",
  "-v",
  "error",
  "-y",
  "-filter_threads",
  "2",
  "-filter_complex_threads",
  "2",
];

type Stream = {
  codec_type: string;
  r_frame_rate?:string; avg_frame_rate?:string; nb_frames?:string;
  sample_rate?:string; duration_ts?:number; time_base?:string;
  codec_name?: string;
  pix_fmt?: string;
  color_range?: string;
  color_space?: string;
  color_transfer?: string;
  color_primaries?: string;
  tags?: Record<string, string>;
  width?: number;
  height?: number;
  duration?: string;
  sample_aspect_ratio?: string;
  side_data_list?: { rotation?: number }[];
  disposition?: { attached_pic?: number };
};

export async function probe(
  file: string,
  name: string,
  signal?: AbortSignal,
): Promise<Omit<Media, "id">> {
  if (!(await stat(file)).isFile())
    throw Error("Для импорта нужен обычный медиафайл");
  const fields =
    "format=format_name,duration:format_tags=timecode:stream=codec_type,codec_name,pix_fmt,color_space,color_range,color_transfer,color_primaries,width,height,duration,sample_aspect_ratio,r_frame_rate,avg_frame_rate,nb_frames,sample_rate,duration_ts,time_base:stream_tags=alpha_mode,timecode:stream_disposition=attached_pic:stream_side_data=rotation";
  const result = await run(
    "ffprobe",
    ["-v", "error", "-show_entries", fields, "-of", "json", ...input(0)],
    { files: [file], timeout: 60_000, signal },
  );
  const { streams, format } = JSON.parse(result) as {
    streams: Stream[];
    format: { format_name: string; duration?: string; tags?:Record<string,string> };
  };
  const video = streams.find(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  const hasAudio = streams.some((s) => s.codec_type === "audio");
  if (!video && !hasAudio) throw Error("В файле нет изображения или звука");
  let width = video?.width ?? 0,
    height = video?.height ?? 0;
  if (video && (!width || !height || width * height > maxPixels))
    throw Error("Неподдерживаемое разрешение исходника");
  if (video?.sample_aspect_ratio) {
    const [a, b] = video.sample_aspect_ratio.split(":").map(Number);
    if (a > 0 && b > 0) width = Math.max(1, Math.round((width * a) / b));
  }
  const rotation =
    video?.side_data_list?.find((s) => s.rotation != null)?.rotation ?? 0;
  if (Math.abs(Math.round(rotation / 90)) % 2)
    [width, height] = [height, width];
  const duration = Math.max(
    0,
    ...[format.duration, ...streams.map((s) => s.duration)].map(
      (s) => Number(s) || 0,
    ),
  );
  const still =
    !!video &&
    (images.has(format.format_name) ||
      (!hasAudio && !duration && /\.(avif|hei[cf]|gif)$/i.test(name)));
  if (!still && (!Number.isFinite(duration) || duration <= 0))
    throw Error("Не удалось определить длительность файла");
  let alpha: Media["alpha"];
  if (!still && video) {
    const tagged = Object.entries(video.tags ?? {}).some(
      ([key, value]) => key.toLowerCase() === "alpha_mode" && value === "1",
    );
    if (tagged && (video.codec_name === "vp8" || video.codec_name === "vp9"))
      alpha = video.codec_name;
    else if (
      /^(?:yuva|gbrap|rgba|bgra|argb|abgr|ya\d|ayuv|vuya|pal8)/.test(
        video.pix_fmt ?? "",
      )
    )
      alpha = "native";
  }
  const audio=streams.find(s=>s.codec_type==="audio");
  const sourceTag=video?.tags?.timecode??streams.find(s=>s.tags?.timecode)?.tags?.timecode??format.tags?.timecode;
  const sourceTimebase=video && !still? sourceMetadata(video.avg_frame_rate==="0/0"?video.r_frame_rate:video.avg_frame_rate,sourceTag):undefined;
  const variableRate=!!(video && sourceTimebase && rational(video.r_frame_rate) && rateString(sourceTimebase)!==rateString(rational(video.r_frame_rate)!));
  const sampleRate=Number(audio?.sample_rate), audioClock=rational(audio?.time_base);
  const audioSamples=audioClock && sampleRate>0 && Number.isSafeInteger(audio?.duration_ts)?rescale(audio!.duration_ts!,{num:audioClock.den,den:audioClock.num},sampleRate):undefined;
  return {
    ...(video?.codec_name?{codec:video.codec_name}:{}),
    ...(sourceTimebase ? {sourceTimebase,embeddedTimecode:!!sourceTag,variableRate,...(Number(video?.nb_frames)>0?{nativeFrames:Number(video!.nb_frames)}:{})}:{}),
    ...(sampleRate>0?{audioSampleRate:sampleRate,audioSamples}:{}),
    name,
    kind: still ? "image" : video ? "video" : "audio",
    seconds: still ? 0 : duration,
    width,
    height,
    hasAudio,
    ...(alpha ? { alpha } : {}),
    ...(video ? { color: sourceColor(video) } : {}),
  };
}

function decoder(alpha?: Media["alpha"]): string[] {
  // FFmpeg's native VP8/VP9 decoders discard the WebM BlockAdditional alpha plane.
  if (alpha === "vp8" || alpha === "vp9")
    return ["-c:v", alpha === "vp8" ? "libvpx" : "libvpx-vp9"];
  return [];
}

function boundedSize(media: Media, limit: number) {
  const ratio = Math.min(1, limit / Math.max(media.width, media.height));
  return [media.width, media.height]
    .map((n) => Math.max(2, 2 * Math.round((n * ratio) / 2)))
    .join(":");
}

export async function prepareMedia(
  file: string,
  media: Media,
  dir: string,
  signal?: AbortSignal,
  maxDimension = 960,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(join(dir, ".prepare-"));
  try {
    const color =
      media.color ??
      (media.kind !== "audio"
        ? (await probe(file, media.name, signal)).color
        : undefined) ??
      rgbSource;
    const preview =
      media.kind === "image"
        ? "preview.png"
        : media.alpha
          ? "preview.webm"
          : "preview.mp4";
    const output = join(tmp, preview);
    const audio = [
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      "-ar",
      String(sampleRate),
      "-ac",
      "2",
    ];
    const videoProxy = media.alpha
      ? [
          "-vf",
          normalizeSource(color, "yuva420p", boundedSize(media, maxDimension)) +
            ",setsar=1",
          ...videoOutputArgs,
          "-c:v",
          "libvpx-vp9",
          "-b:v",
          "0",
          "-crf",
          "32",
          "-deadline",
          "realtime",
          "-cpu-used",
          "6",
          "-row-mt",
          "1",
          "-c:a",
          "libopus",
          "-b:a",
          "128k",
          "-ar",
          String(sampleRate),
          "-ac",
          "2",
        ]
      : [
          "-vf",
          normalizeSource(color, "yuv420p", boundedSize(media, maxDimension)) +
            ",setsar=1",
          ...videoOutputArgs,
          ...h264Vui,
          "-c:v",
          "libx264",
          "-preset",
          "veryfast",
          "-crf",
          maxDimension>960?"18":"23",
          ...audio,
          "-movflags",
          movColor,
        ];
    const encoding =
      media.kind === "image"
        ? [
            "-map",
            "0:V:0",
            "-frames:v",
            "1",
            "-vf",
            normalizeSource(color, "rgba", boundedSize(media, maxDimension), true) +
              ",setsar=1",
            "-c:v",
            "png",
            "-threads",
            "2",
            "-update",
            "1",
          ]
        : media.kind === "audio"
          ? ["-map", "0:a:0", ...audio, "-movflags", "+faststart"]
          : [
              "-map",
              "0:V:0",
              "-map",
              "0:a:0?",
              ...videoProxy,
              ...(media.sourceTimebase && !media.variableRate ? ["-r",rateString(media.sourceTimebase)] : ["-fps_mode","vfr"]),
              ...(!media.alpha && media.sourceTimebase && !media.variableRate ? ["-video_track_timescale",String(media.sourceTimebase.num),"-movie_timescale",String(sampleRate),...(media.embeddedTimecode??(media.sourceTimebase.startFrame!==0||media.sourceTimebase.dropFrame)?["-timecode",formatTimecode(0,media.sourceTimebase)]:[])] : []),
              "-threads:v",
              "2",
              "-force_key_frames",
              "expr:gte(t,n_forced*1)",
            ];
    await run(
      "ffmpeg",
      [
        ...ffmpegArgs,
        ...input(0, decoder(media.alpha)),
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        ...encoding,
        output,
      ],
      { files: [file], signal },
    );
    const thumb = join(tmp, "thumb.jpg");
    let filters: string[];
    if (media.kind === "audio") {
      // Rectify before downsampling so the thumbnail represents the whole file,
      // including high-frequency content, with bounded waveform memory.
      const envelopeRate = Math.max(
        8,
        Math.min(4000, Math.ceil(1_000_000 / media.seconds)),
      );
      const wave = `[0:a:0]aeval=abs(val(ch)):c=same,aformat=channel_layouts=mono,aresample=${envelopeRate},showwavespic=s=320x160:colors=0x6fdaa9:scale=sqrt:draw=full:filter=peak[wave]`;
      filters = ["-filter_complex", wave, "-map", "[wave]"];
    } else {
      const size = boundedSize(media, 320);
      if (media.alpha || media.kind === "image") {
        const composite = `color=black:s=${size.replace(":", "x")}[bg];[0:V:0]scale=${size}[fg];[bg][fg]overlay=shortest=1[thumb]`;
        filters = ["-filter_complex", composite, "-map", "[thumb]"];
      } else filters = ["-map", "0:V:0", "-vf", `scale=${size}`];
    }
    const thumbnail = (seek: string[]) =>
      run(
        "ffmpeg",
        [
          ...ffmpegArgs,
          ...input(0, [...decoder(media.alpha ? "vp9" : undefined), ...seek]),
          ...filters,
          "-frames:v",
          "1",
          "-c:v",
          "mjpeg",
          "-q:v",
          "3",
          "-update",
          "1",
          thumb,
        ],
        { files: [output], signal },
      );
    const seek =
      media.kind === "video" && media.seconds >= 1
        ? ["-ss", decimal(Math.min(0.5, media.seconds / 4))]
        : [];
    await thumbnail(seek);
    if (seek.length && !existsSync(thumb)) await thumbnail([]);
    await rename(thumb, join(dir, "thumb.jpg"));
    await rename(output, join(dir, preview));
    if (media.kind !== "audio")
      await writeFile(join(dir, "." + proxyColorVersion), "");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

type Layer = {
  clip: Clip;
  kind: Track["kind"];
  order: number;
  media?: Media;
  file: string;
  lut: string[];
  titleSize?: { width: number; height: number };
  titleOrigin?:number;
};
type Section = { start: number; end: number; layers: Layer[] };

function sections(layers: Layer[], end: number, fps: number): Section[] {
  const ordered = [...layers].sort((a, b) => a.clip.start - b.clip.start);
  const cuts = [0];
  let count = 0;
  for (const { clip } of ordered) {
    const prev = cuts[cuts.length - 1];
    if (clip.start > prev && (count >= 8 || clip.start - prev > 30 * fps)) {
      cuts.push(clip.start);
      count = 0;
    }
    count++;
  }
  for (const { clip } of layers)
    for (const frame of motionBoundaries(clip))
      if (frame > 0 && frame < end) cuts.push(frame);
  for(const {clip} of layers){
    for(const node of clip.gradeGraph?.nodes??[])for(const keys of Object.values(node.motion??{})){
      for(let i=64;i<keys.length;i+=64){
        const at=clip.start+keys[i].frame-clip.source-(clip.effectTimeOffset??0);
        if(at>clip.start&&at<clip.start+clip.duration&&at>0&&at<end)cuts.push(at);
      }
    }
  }
  const boundaries = [...new Set([...cuts, end])].sort((a, b) => a - b);
  let active: Layer[] = [],
    next = 0;
  return boundaries.slice(0, -1).map((start, i) => {
    const stop = boundaries[i + 1];
    active = active.filter((l) => l.clip.start + l.clip.duration > start);
    while (next < ordered.length && ordered[next].clip.start < stop)
      active.push(ordered[next++]);
    return {
      start,
      end: stop,
      layers: [...active].sort(
        (a, b) => a.order - b.order || a.clip.start - b.clip.start,
      ),
    };
  });
}

function grade(c: Clip, highDepth: boolean): string[] {
  const filters: string[] = [];
  if (c.brightness || c.contrast !== 1) {
    const curve = `clip((val-maxval/2)*${decimal(c.contrast)}+maxval/2+${decimal(c.brightness)}*maxval,0,maxval)`;
    filters.push(`lutrgb=r='${curve}':g='${curve}':b='${curve}'`);
  }
  if (c.saturation !== 1) {
    const weights = [0.213, 0.715, 0.072].map((w) => (1 - c.saturation) * w);
    const channels = ["r", "g", "b"];
    const matrix = channels.flatMap((out, i) =>
      channels.map(
        (ch, j) =>
          [out + ch, weights[j] + (i === j ? c.saturation : 0)] as const,
      ),
    );
    if (matrix.every(([, n]) => Math.abs(n) <= 2)) {
      filters.push(
        "colorchannelmixer=" +
          matrix.map(([key, n]) => key + "=" + decimal(n)).join(":"),
      );
    } else {
      const luma = "(0.213*r(X,Y)+0.715*g(X,Y)+0.072*b(X,Y))";
      filters.push(
        "geq=" +
          channels
            .map(
              (ch) =>
                `${ch}='clip(${luma}+(${ch}(X,Y)-${luma})*${decimal(c.saturation)},0,${highDepth ? 65535 : 255})'`,
            )
            .join(":") +
          ":a='alpha(X,Y)':interpolation=nearest",
      );
    }
  }
  return filters.length
    ? [highDepth ? "format=gbrap16le" : "format=gbrap", ...filters]
    : filters;
}

export async function interchangeAudio(file:string,out:string,signal:AbortSignal){
  await run("ffmpeg",[...ffmpegArgs,...input(0),"-map","0:a:0","-map_metadata","-1","-c:a","pcm_s24le","-rf64","auto","-f","wav",out],{files:[file],signal});
}

export async function interchangeTitle(
  c: Clip,
  width: number,
  height: number,
  file: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await saveTitle(evaluateClip(c, 0), width, height, file);
}

async function titleAsset(
  c: Clip,
  width: number,
  height: number,
  fps: number,
  parent: string,
  signal: AbortSignal,
  range?: { start: number; end: number },
) {
  const first = Math.max(0, (range?.start ?? c.start) - c.start);
  const count =
    Math.min(c.duration, (range?.end ?? c.start + c.duration) - c.start) -
    first;
  const dir = await mkdtemp(join(parent, "text-")),
    still = join(dir, "first.png");
  const animates = Object.entries(c.curves ?? {}).some(
    ([name, keys]) =>
      keys?.length &&
      (name === "panX" ||
        name === "panY" ||
        Object.hasOwn(titleParameters, name)),
  );
  if (!animates || count <= 1) {
    await saveTitle(evaluateClip(c, first), width, height, still);
    return { file: still };
  }
  const atlas = await titleFont({
      font: c.font ?? "Arial",
      face: c.face ?? "normal",
      text: c.text,
    }),
    graphemes = characters(c.text).length;
  const manifest = ["ffconcat version 1.0"],
    seen = new Map<string, string>();
  let lastKey = "",
    previous = "",
    duration = 0, elapsed = 0;
  const flush = () => {
    if (duration)
      manifest.push(
        "file " + previous,
        "option framerate " + rateString(fps),
        "duration " + microSpan(elapsed,elapsed+duration, fps),
      );
    elapsed+=duration;
  };
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    const pose = evaluateClip(c, first + i),
      style = textStyle(pose);
    const key = JSON.stringify({
      ...style,
      writeStart: Math.floor((style.writeStart ?? 0) * graphemes),
      writeEnd: Math.floor((style.writeEnd ?? 1) * graphemes + 1e-8),
    });
    if (key !== lastKey) {
      flush();
      let file = seen.get(key);
      if (!file) {
        file = "text" + seen.size + ".png";
        await writeFile(
          join(dir, file),
          await drawTitle(pose, width, height, atlas),
        );
        seen.set(key, file);
      }
      lastKey = key;
      previous = file;
      duration = 0;
    }
    duration++;
  }
  flush();
  if (seen.size === 1) return { file: join(dir, previous) };
  manifest.push("file " + previous, "option framerate " + rateString(fps));
  const list = join(dir, "frames.txt"),
    file = join(dir, "text.mov");
  await writeFile(list, manifest.join("\n") + "\n");
  await run(
    "ffmpeg",
    [
      ...ffmpegArgs,
      "-f",
      "concat",
      "-safe",
      "0",
      "-protocol_whitelist",
      "file",
      "-i",
      list,
      "-an",
      "-vf",
      "fps=" + rateString(fps),
      "-frames:v",
      String(count),
      "-c:v",
      "qtrle",
      "-pix_fmt",
      "argb",
      "-video_track_timescale",
      String(trackTimescale(fps)),
      file,
    ],
    { signal },
  );
  return { file, titleOrigin: first };
}

async function encodeSection(
  section: Section,
  project: Project,
  format: Job["format"],
  output: string,
  signal: AbortSignal,
  onTime: (s: number) => void,
  intermediate: boolean,
  pixelSample?: { width: number; height: number; pipeline?: SignalPipeline },
  floatAudio=false,
) {
  const { fps, width, height } = project.timeline;
  const rate=rateOf(project.timeline), tick=rate.den+"/"+rate.num;
  const length = section.end - section.start;
  const video = format !== "wav";
  const cm=managed(project),target=outputOf(project);
  const hdrVideo=cm&&(target==="pq"||target==="hlg");
  const highDepth = format === "mov" || !!cm;
  const inputs: string[] = [],
    files: string[] = [],
    graph: string[] = [];
  const audioStreams = ["[silence]"];
  if (video)
    graph.push(
      `color=c=${project.deliveryAlpha?"black@0":"black"}:s=${width}x${height}:r=${rateString(rate)},format=${project.deliveryAlpha?"yuva444p10le":highDepth?"yuv444p10le":"yuv444p"},trim=end_frame=${length},${videoTags}[base0]`,
    );
  graph.push(
    `anullsrc=r=${sampleRate}:cl=stereo,atrim=end_sample=${samples(section.end, fps) - samples(section.start, fps)}[silence]`,
  );
  let overlays = 0;
  for (const layer of section.layers) {
    const { clip: c, kind, media } = layer;
    const picture = video && kind !== "audio";
    const sound =
      !pixelSample &&
      !c.renderSilent &&
      !c.audioMuted &&
      Boolean(media?.hasAudio) &&
      (c.gain > -60 || !!c.curves?.gain?.length);
    if (!picture && !sound) continue;
    const start = Math.max(c.start, section.start),
      stop = Math.min(c.start + c.duration, section.end);
    const count = stop - start,
      local = start - c.start,
      offset = start - section.start;
    const still = (kind === "title" && layer.titleOrigin===undefined) || media?.kind === "image";
    const index = files.length;
    const sourceSample = sound?audioSourceSample(c,start,rate):0;
    const audioSeek = (Math.max(0,sourceSample)/sampleRate).toFixed(9);
    files.push(layer.file);
    inputs.push(
      ...input(
        index,
        still
          ? []
          : [
              ...decoder(media?.alpha),
              "-ss",
              picture ? seconds(layer.titleOrigin===undefined ? c.source + local : local-layer.titleOrigin, fps) : audioSeek,
              "-noaccurate_seek",
              // Non-accurate seeking exposes preceding GOP frames with negative
              // timestamps. trim/atrim downstream stop at the desired output end;
              // an input -t here would prematurely cut long decoder preroll.
            ],
      ),
    );
    if (picture) {
      const filters: string[] = [];
      const colorProcessing = !c.gradeGraph?.bypass && (layer.lut.length > 0 || !!c.gradeGraph);
      const normalize = cm?await managedInput(project,media,dirname(output)):normalizeSource(
        media?.color ?? rgbSource,
        highDepth || colorProcessing ? "yuva444p10le" : "yuva444p",
      );
      const motion = await pictureMotion(
        c,
        media,
        local,
        count,
        offset,
        index,
        width,
        height,
        fps,
        dirname(output),
        highDepth,
        layer.lut,
        grade,
        layer.titleSize,
      );
      let pictureFilters=motion.filters;
      if(c.gradeGraph){
        const gr=c.gradeGraph;
        const sourceFilters=gr.bypass?motion.sourceGradeFilters.filter(f=>f.startsWith("sendcmd=")):motion.sourceGradeFilters;
        pictureFilters=[...sourceFilters,await gradeFilter(gr,project.timeline.luts??[],dirname(output),index,(media?.width??width)/(media?.height??height),c.source+local+(c.effectTimeOffset??0),count),...motion.geometryFilters];
      }
      if (!c.curves && !c.gradeGraph?.nodes.some(n=>n.motion) && still) filters.push(normalize, ...pictureFilters);
      if (still)
        filters.push(
          "trim=end_frame=1",
          "loop=loop=-1:size=1:start=0",
          `settb=${tick}`,
          "setpts=N",
        );
      else
        filters.push(
          `fps=${rateString(rate)}:start_time=0:round=up`,
          "tpad=stop_mode=clone:stop=-1",
        );
      filters.push(`trim=end_frame=${count}`, `settb=${tick}`, "setpts=N");
      if (c.curves || c.gradeGraph?.nodes.some(n=>n.motion) || !still) filters.push(normalize, ...pictureFilters);
      filters.push(
        compositeColor(highDepth ? "yuva444p10le" : "yuva444p"),
        `setpts=N+${local + 2}`,
      );
      if (c.blackIn)
        filters.push(
          `fade=t=in:st=${seconds(2, fps)}:d=${seconds(c.blackIn, fps)}`,
        );
      if (c.blackOut)
        filters.push(
          `fade=t=out:st=${seconds(c.duration - c.blackOut + 1, fps)}:d=${seconds(c.blackOut, fps)}`,
        );
      // An explicit positive time origin keeps both fades continuous when an
      // editing sequence is partitioned across independently encoded sections.
      if (c.fadeIn)
        filters.push(
          `fade=t=in:st=${seconds(2, fps)}:d=${seconds(c.fadeIn, fps)}:alpha=1`,
        );
      if (c.fadeOut)
        filters.push(
          `fade=t=out:st=${seconds(c.duration - c.fadeOut + 1, fps)}:d=${seconds(c.fadeOut, fps)}:alpha=1`,
        );
      filters.push(`setpts=N+${offset}`);
      graph.push(`[${index}:V:0]${filters.join(",")}[v${index}]`);
      const { x, y } = motion;
      graph.push(
        `[base${overlays}][v${index}]overlay=x='${x}':y='${y}':format=${highDepth ? "yuv444p10" : "yuv444"}:eof_action=pass:repeatlast=0:enable='between(n,${offset},${offset + count - 1})'[base${++overlays}]`,
      );
    }
    if (sound) {
      let soundIndex=index;
      // A subframe audio slip must not move the accompanying picture.
      if(picture && (c.audioOffsetSamples || rate.den!==1)){
        soundIndex=files.length;files.push(layer.file);
        inputs.push(...input(soundIndex,["-ss",audioSeek,"-noaccurate_seek"]));
      }
      const filters = [
        `aresample=${sampleRate}:async=1:first_pts=0`,
        "aformat=sample_fmts=fltp:channel_layouts=stereo",
        ...(c.audioMap==="left"?["pan=stereo|c0=c0|c1=c0"]:c.audioMap==="right"?["pan=stereo|c0=c1|c1=c1"]:c.audioMap==="mono"?["pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1"]:[]),
        `atrim=end_sample=${samples(stop, fps) - samples(start, fps)}`,
        "asettb=1/48000",
        `asetpts=N+${samples(local + 2, fps)}`,
        ...gainFilter(c, local, count, fps),
      ];
      if (c.fadeIn)
        filters.push(
          `afade=t=in:ss=${samples(2, fps)}:ns=${samples(c.fadeIn, fps)}`,
        );
      if (c.fadeOut)
        filters.push(
          `afade=t=out:ss=${samples(c.duration - c.fadeOut + (c.crossAudioOut ? 2 : 1), fps)}:ns=${samples(c.fadeOut, fps)}`,
        );
      filters.push("asetpts=N/SR/TB");
      graph.push(`[${soundIndex}:a:0]${filters.join(",")}[a${index}]`);
      if (offset) {
        const gap = samples(start, fps) - samples(section.start, fps);
        graph.push(
          `anullsrc=r=${sampleRate}:cl=stereo,atrim=end_sample=${gap}[gap${index}]`,
          `[gap${index}][a${index}]concat=n=2:v=0:a=1[delay${index}]`,
        );
        audioStreams.push(`[delay${index}]`);
      } else audioStreams.push(`[a${index}]`);
    }
  }
  graph.push(
    audioStreams.length > 1
      ? audioStreams.join("") +
          `amix=inputs=${audioStreams.length}:duration=first:normalize=0[audio]`
      : "[silence]anull[audio]",
  );
  if (pixelSample) {
    const master = pixelSample.pipeline === "master10";
    if(cm) { const visual=await managedOutput(project,dirname(output),master?"yuv444p10le":"yuv444p","screen");graph.push(`[base${overlays}]${visual}[viewSdr]`); }
    const outputFormat = master
      ? "in_range=tv:out_range=tv,format=yuv444p10le"
      : "in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgb24";
    graph.push(
      `${cm?"[viewSdr]":`[base${overlays}]`}scale=${pixelSample.width}:${pixelSample.height}:flags=neighbor:${outputFormat}[px]`,
      "[audio]anullsink",
    );
    await writeFile(join(dirname(output), "sample-graph.txt"), graph.join(";"));
    await run(
      "ffmpeg",
      [
        ...ffmpegArgs,
        ...inputs,
        "-filter_complex_script",
        "sample-graph.txt",
        "-map",
        "[px]",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        output,
      ],
      { files, signal, cwd: dirname(output) },
    );
    if (master) {
      const sample = await readFile(output);
      await writeFile(output, masterRGB48(sample, pixelSample.width, pixelSample.height));
    }
    return;
  }
  const encoding: string[] = [];
  if (video) {
    graph.push(
      `[base${overlays}]${cm ? await managedOutput(project,dirname(output),project.deliveryAlpha?"yuva444p10le":format==="mov"?"yuv422p10le":hdrVideo?"yuv420p10le":"yuv420p") : compositeColor(project.deliveryAlpha ? "yuva444p10le" : highDepth ? "yuv422p10le" : "yuv420p")}[delivery]`,
    );
    encoding.push("-map", "[delivery]", ...(cm?managedTags(target):videoOutputArgs));
    if(format==="mp4"&&hdrVideo)encoding.push("-c:v","libx265","-pix_fmt","yuv420p10le","-tag:v","hvc1","-x265-params","pools=2:frame-threads=2:log-level=error"+(target==="pq"?hdr265(project.timeline.colorManagement?.hdr??defaultHdr):""),"-crf","18");
    else if (format === "mp4")
      encoding.push(
        "-c:v",
        "libx264",
        ...(cm?[]:h264Vui),
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "18",
        "-preset",
        "veryfast",
        "-bf",
        "0",
      );
    else
      encoding.push(
        "-c:v",
        "prores_ks",
        "-profile:v",
        project.deliveryAlpha ? "4" : "2",
        "-pix_fmt",
        project.deliveryAlpha ? "yuva444p10le" : "yuv422p10le",
      );
    encoding.push(
      "-threads:v",
      "4",
      "-r",
      rateString(rate),
      "-video_track_timescale",
      String(trackTimescale(fps)),
    );
  }
  encoding.push("-map", "[audio]", "-ar", String(sampleRate), "-ac", "2");
  if (!intermediate && format === "mp4")
    encoding.push("-c:a", "aac", "-b:a", "192k");
  else encoding.push("-c:a", floatAudio?"pcm_f32le":"pcm_s24le");
  if(video && !intermediate && project.timeline.timebase) encoding.push("-timecode",formatTimecode(section.start,project.timeline));
  if (video)
    encoding.push("-movie_timescale",String(sampleRate),"-movflags", intermediate || (format==="mov"&&cm) ? "+write_colr" : movColor);
  if (!video) encoding.push("-rf64", "auto");
  const muxer = intermediate && video ? "mov" : format;
  await writeFile(join(dirname(output), "render-graph.txt"), graph.join(";"));
  await run(
    "ffmpeg",
    [
      ...ffmpegArgs,
      "-progress",
      "pipe:1",
      ...inputs,
      "-filter_complex_script",
      "render-graph.txt",
      ...encoding,
      "-f",
      muxer,
      output,
    ],
    { files, signal, onTime, cwd: dirname(output) },
  );
}

export async function buildDerived(project:Project,c:Clip,source:(id:string)=>string,dir:string,signal:AbortSignal) {
  const virtual=derivedSource(project,c);
  if(!virtual)throw Error("Не найден источник составного клипа");
  let file:string;
  let m=c.media?project.media.find(v=>v.id===c.media):undefined;
  if(c.motion){file=join(dir,randomUUID()+".mov");await renderMotion(project,c,source,file,signal);return {file,media:{...await probe(file,virtual.name+".mov",signal),id:virtual.id,alpha:"native" as const}}}
  if(c.composition||c.adjustment){
    file=join(dir,randomUUID()+".mov");
    if(c.composition)await renderComposition(project,source,c.composition,c.source,c.duration,file,signal);
    else{
      const t=project.timeline,index=t.tracks.findIndex(v=>v.id===c.track),lower=new Set(t.tracks.slice(0,index).filter(v=>v.kind!=="audio").map(v=>v.id));
      const underlying=evaluateTransitions({...project,...(managed(project)?{renderColor:"pq" as const}:{}),timeline:{...t,clips:t.clips.filter(v=>lower.has(v.track)),transitions:t.transitions?.filter(v=>[v.left,v.right].every(id=>!id||t.clips.some(v=>v.id===id&&lower.has(v.track))))}});
      const slice=underlying.timeline.clips.filter(v=>v.start<c.start+c.duration&&v.start+v.duration>c.start).map(v=>({...v,audioMuted:true}));
      const layers=await resolveLayers(underlying,source,slice,"mov",dir,signal,{start:c.start,end:c.start+c.duration});
      await encodeSection({start:c.start,end:c.start+c.duration,layers:layers.sort((a,b)=>a.order-b.order)},underlying,"mov",file,signal,()=>{},true);
    }
    return {file,media:{...await probe(file,virtual.name+".mov",signal),id:virtual.id,name:virtual.name,hasAudio:false}};
  }
  if(c.sequence){
    const childTimeline=atSequence(project.timeline,c.sequence);
    // Preserve nested wide-gamut highlights until the outer sequence chooses its output device.
    const child={...project,timeline:childTimeline,renderColor:childTimeline.colorManagement?.enabled&&managed(project)?"pq" as const:undefined};
    file=join(dir,randomUUID()+".mov");
    await exportTimeline(child,source,file,"mov",()=>{},signal);
    m={...await probe(file,"sequence.mov",signal),id:c.sequence};
  }else{
    if(!m)throw Error("Исходник карты скорости отсутствует");
    file=source(m.id);
  }
  if(c.retime){
    const out=join(dir,randomUUID()+".mkv");
    await renderRetime(file,m,project.timeline.fps,c.retime,out,signal,(args,signal)=>{
      const paths:string[]=[],safe:string[]=[];
      for(let i=0;i<args.length;i++){if(args[i]==="-i"){safe.push(...input(paths.length));paths.push(args[++i]);}else safe.push(args[i]);}
      return run("ffmpeg",[...ffmpegArgs,...safe],{signal,files:paths});
    });
    file=out;
  }
  return {file,media:{...await probe(file,"composition.mkv",signal),id:virtual.id,name:virtual.name}};
}

async function resolveLayers(
  project: Project,
  source: (id: string) => string,
  clips: Clip[],
  format: Job["format"],
  dir: string,
  signal: AbortSignal,
  range?:{start:number;end:number},
) {
  const timeline = project.timeline;
  const assets = new Map(project.media.map((m) => [m.id, m]));
  const tracks = new Map(
    timeline.tracks.map((t, i) => [t.id, { ...t, order: i }]),
  );
  const layers: Layer[] = [];
  const titles = new Map<string,{file:string;titleOrigin?:number}>();
  const tables = new Map<string, string[]>();
  for (const storedClip of clips) {
    let clip=storedClip.gradeGraph?{...storedClip,gradeGraph:withWindowTracks(storedClip.gradeGraph,timeline.motionTracks)}:storedClip;
    const track = tracks.get(clip.track);
    if (!track || track.muted) continue;
    let media = clip.media ? assets.get(clip.media) : undefined;
    let derivedFile:string|undefined;
    if(format==="wav"&&(clip.composition||clip.adjustment))continue;
    if(clip.motion||clip.sequence||clip.retime||clip.composition||clip.adjustment){
      const material=await buildDerived(project,clip,source,dir,signal);
      const origin=clip.composition||clip.adjustment?clip.source:clip.retime?.origin??0;media=material.media;derivedFile=material.file;clip={...clip,source:clip.source-origin,effectTimeOffset:(clip.effectTimeOffset??0)+origin};
    }
    if (format === "wav" && !media?.hasAudio) continue;
    let file: string,titleOrigin:number|undefined;
    if(track.kind==="title"){
      const key=JSON.stringify([clip.text,textStyle(clip),clip.layoutMode,clip.curves,clip.curves&&[clip.start,clip.source,clip.duration,clip.effectTimeOffset]]);
      let saved=titles.get(key);
      if(!saved){saved=await titleAsset(clip,timeline.width,timeline.height,timeline.fps,dir,signal,range);titles.set(key,saved);}
      file=saved.file;titleOrigin=saved.titleOrigin;
    } else {
      if (!media) throw Error("Исходник клипа отсутствует");
      file = derivedFile ?? source(media.id);
      if (format !== "wav" && track.kind === "video" && !media.color) {
        media = {
          ...media,
          color: (await probe(file, media.name, signal)).color,
        };
        assets.set(media.id, media);
      }
    }
    const titleSize=track.kind==="title"?{width:timeline.width,height:timeline.height}:undefined;
    const lookup =
      format !== "wav" && track.kind === "video"
        ? clipLookup(timeline, clip)
        : undefined;
    if (lookup && !tables.has(lookup.id))
      tables.set(lookup.id, await materializeLookup(lookup, dir, tables.size));
    layers.push({
      clip,
      kind: track.kind,
      order: track.order,
      media,
      file,
      titleSize, titleOrigin,
      lut: lookup ? tables.get(lookup.id)! : [],
    });
  }
  return layers;
}

export async function programFrame(
  project: Project,
  source: (id: string) => string,
  frame: number,
  signal: AbortSignal,
) {
  if(managed(project))project={...project,renderColor:"screen"};
  project = evaluateTransitions(project);
  if (
    !Number.isInteger(frame) ||
    frame < 0 ||
    frame >= endFrame(project.timeline)
  )
    throw Error("Курсор за пределами монтажа");
  const dir = await mkdtemp(join(tmpdir(), "cha-ve-frame-"));
  try {
    const clips = project.timeline.clips.filter(
      (c) => c.start <= frame && c.start + c.duration > frame,
    );
    const layers = await resolveLayers(
      project,
      source,
      clips,
      "mp4",
      dir,
      signal,
      {start:frame,end:frame+1},
    );
    layers.sort((a, b) => a.order - b.order);
    const video = join(dir, "frame.mp4"),
      image = join(dir, "frame.jpg");
    await encodeSection(
      { start: frame, end: frame + 1, layers },
      project,
      "mp4",
      video,
      signal,
      () => {},
      false,
    );
    await run(
      "ffmpeg",
      [
        ...ffmpegArgs,
        ...input(0),
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-vf",
        "scale=800:800:force_original_aspect_ratio=decrease:in_color_matrix=bt709:out_color_matrix=bt601:out_range=pc",
        "-q:v",
        "3",
        "-update",
        "1",
        image,
      ],
      { files: [video], signal },
    );
    return await readFile(image);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export type RenderRange={start:number;end:number};
export async function exportTimeline(project:Project,source:(id:string)=>string,out:string,format:Job["format"],progress:(fraction:number)=>void,signal:AbortSignal,range?:RenderRange){
  if(!project.timeline.mixer)return exportTimelineRaw(project,source,out,format,progress,signal,false,range);
  const {renderWithMixer}=await import("./mixer-render.ts");
  return renderWithMixer(project,source,out,format,progress,signal,range);
}
export async function exportTimelineRaw(
  project: Project,
  source: (id: string) => string,
  out: string,
  format: Job["format"],
  progress: (fraction: number) => void,
  signal: AbortSignal,
  floatAudio=false,range?:RenderRange,
): Promise<void> {
  signal.throwIfAborted();
  project = evaluateTransitions(project);
  const timeline = project.timeline,
    limit=endFrame(timeline),start=range?.start??0,end=range?.end??limit,total=end-start;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>limit||end<=start)throw Error("Диапазон рендера выходит за секвенцию");
  if (!total) throw Error("На таймлайне нет клипов");
  const dir = await mkdtemp(join(dirname(out), ".render-"));
  try {
    const layers = await resolveLayers(
      project,
      source,
      timeline.clips.filter(c=>c.start<end&&c.start+c.duration>start),
      format,
      dir,
      signal,range,
    );
    const parts = sections(layers,end,timeline.fps).filter(s=>s.end>start).map(s=>({...s,start:Math.max(s.start,start)}));
    const multi = parts.length > 1;
    const result = join(dir, "output." + format);
    const manifest = ["ffconcat version 1.0"];
    progress(0);
    for (const [i, part] of parts.entries()) {
      const name = `part${i}.${format === "wav" ? "wav" : "mov"}`;
      await encodeSection(
        part,
        project,
        format,
        multi ? join(dir, name) : result,
        signal,
        (time) =>
          progress(
            Math.min(
              0.98,
              ((part.start - start +
                Math.min(time * timeline.fps, part.end - part.start)) /
                total) *
                0.98,
            ),
          ),
        multi,undefined,floatAudio,
      );
      manifest.push(
        "file " + name,
        "duration " + microSpan(part.start,part.end, timeline.fps),
      );
    }
    if (multi) {
      const list = join(dir, "parts.txt");
      await writeFile(list, manifest.join("\n") + "\n");
      // The private manifest contains generated filenames only. Continuous PCM
      // is concatenated before AAC encoding so cuts never accumulate AAC delay.
      const args = [
        "-f",
        "concat",
        "-safe",
        "1",
        "-protocol_whitelist",
        "file",
        "-i",
        list,
        "-map",
        "0",
        "-c",
        "copy",
      ];
      if(format!=="wav" && timeline.timebase) args.push("-timecode",formatTimecode(start,timeline));
      if (format === "mp4") args.push("-c:a", "aac", "-b:a", "192k");
      if (format !== "wav")
        args.push(...(managed(project)?managedTags(outputOf(project)):videoOutputArgs),"-movie_timescale",String(sampleRate), "-movflags",format==="mov"&&managed(project)?"+write_colr":movColor);
      else args.push("-rf64", "auto");
      await run(
        "ffmpeg",
        [...ffmpegArgs, "-progress", "pipe:1", ...args, "-f", format, result],
        {
          signal,
          onTime: (time) =>
            progress(0.98 + Math.min(1, (time * timeline.fps) / total) * 0.019),
        },
      );
    }
    signal.throwIfAborted();
    if(format==="mov" && managed(project))await proresMetadata(result,outputOf(project)==="pq"?(project.timeline.colorManagement?.hdr??defaultHdr):undefined);
    await rename(result, out);
    progress(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function programSample(
  project: Project,
  source: (id: string) => string,
  start: number,
  count: number,
  out: string,
  signal: AbortSignal,
  pixels?: { width: number; height: number; pipeline?: SignalPipeline },
) {
  if(project.timeline.mixer && !pixels){
    const dir=await mkdtemp(join(dirname(out),".scope-sound-"));
    try{
      const master=join(dir,"master.wav"),end=Math.min(endFrame(project.timeline),start+count);
      if(start<0||!Number.isInteger(start)||end<=start)throw Error("Измерение за границами программы");
      const {renderMix}=await import("./mixer-render.ts");
      await renderMix(project,source,master,"master",signal);
      await mixerFFmpeg(["-i",master,"-af",`atrim=start_sample=${samples(start,project.timeline)}:end_sample=${samples(end,project.timeline)},asetpts=PTS-STARTPTS`,"-c:a","pcm_s24le","-f","wav",out],signal);
      return;
    }finally{await rm(dir,{recursive:true,force:true})}
  }
  project = evaluateTransitions(project);
  const stop = Math.min(endFrame(project.timeline), start + count);
  if (!Number.isInteger(start) || start < 0 || stop <= start)
    throw Error("Измерение за границами программы");
  const clips = project.timeline.clips.filter(
    (c) => c.start < stop && c.start + c.duration > start,
  );
  const format = pixels ? (pixels.pipeline === "master10" ? "mov" : "mp4") : "wav";
  const layers = await resolveLayers(
    project,
    source,
    clips,
    format,
    dirname(out),
    signal,
    {start,end:stop},
  );
  layers.sort((a, b) => a.order - b.order || a.clip.start - b.clip.start);
  await encodeSection(
    { start, end: stop, layers },
    project,
    format,
    out,
    signal,
    () => {},
    false,
    pixels,
  );
}

export const mixerFFmpeg=(args:string[],signal:AbortSignal)=>run("ffmpeg",[...ffmpegArgs,...args],{signal});
export const audioBinary=()=>binary("ffmpeg");

/** Run FFmpeg against one already generated project intermediate. */
export function processDelivery(args:string[],signal:AbortSignal,onTime?:(s:number)=>void) {
  return run("ffmpeg",[...ffmpegArgs,"-progress","pipe:1",...args],{signal,onTime,timeout:24*3600_000});
}

export async function renderDisplaySegment(project:Project,source:(id:string)=>string,start:number,end:number,out:string,signal:AbortSignal){
 const t=project.timeline,factor=Math.min(1,960/Math.max(t.width,t.height));
 const p=evaluateTransitions({...project,renderColor:"screen",timeline:{...t,width:Math.max(2,2*Math.round(t.width*factor/2)),height:Math.max(2,2*Math.round(t.height*factor/2)),clips:t.clips.map(c=>({...c,audioMuted:true}))}});
 const clips=p.timeline.clips.filter(c=>c.start<end&&c.start+c.duration>start);
 const layers=await resolveLayers(p,source,clips,"mp4",dirname(out),signal,{start,end});layers.sort((a,b)=>a.order-b.order||a.clip.start-b.clip.start);
 await encodeSection({start,end,layers},p,"mp4",out,signal,()=>{},false);
}

/** Read decoded YCbCr codes without applying a viewing transform or converting primaries. */
export async function decodedColorProbe(file:string,frame:number,point:{x:number;y:number},signal:AbortSignal){
  const meta=await probe(file,"color-probe",signal);
  if(meta.kind==='audio')throw Error('Для цветовой пробы требуется изображение');
  const native=meta.sourceTimebase?.num && meta.sourceTimebase.den ? meta.sourceTimebase.num/meta.sourceTimebase.den:25;
  if(!Number.isSafeInteger(frame)||frame<0||(meta.nativeFrames&&frame>=meta.nativeFrames))throw Error('Кадр за пределами оригинала');
  const report=await run('ffprobe',['-v','error','-select_streams','V:0','-read_intervals','%+#3','-show_streams','-show_frames','-show_entries','stream=width,height,pix_fmt,color_range,color_space,color_transfer,color_primaries,bits_per_raw_sample:stream_side_data:frame_side_data','-of','json',...input(0)],{files:[file],signal,timeout:60000});
  const info=JSON.parse(report),stream=info.streams[0],x=Math.min(stream.width-1,Math.floor(point.x*stream.width)),y=Math.min(stream.height-1,Math.floor(point.y*stream.height));
  const full=meta.color?.full??false,range=full?'pc':'tv';
  const dir=await mkdtemp(join(tmpdir(),'cha-native-code-')),out=join(dir,'pixel.bin');
  try{
    const matrix=meta.color?.matrix||1;
    await run('ffmpeg',[...ffmpegArgs,...input(0,[...decoder(meta.alpha),...(frame?['-ss',(frame/native).toFixed(9)]:[])]),'-map','0:V:0','-frames:v','1','-vf',`scale=in_range=${range}:out_range=${range}:out_color_matrix=${matrix}:flags=neighbor,format=yuv444p10le,crop=1:1:${x}:${y}:exact=1`,'-color_range',range,'-pix_fmt','yuv444p10le','-f','rawvideo',out],{files:[file],signal,timeout:60000});
    const data=await readFile(out);if(data.length!==6)throw Error('Кадр недоступен');
    return {frame,x,y,range:full?'full':'video',units:'decoded YCbCr codes on 10-bit scale',Y:data.readUInt16LE(0),Cb:data.readUInt16LE(2),Cr:data.readUInt16LE(4),pixelFormat:stream.pix_fmt,primaries:stream.color_primaries,transfer:stream.color_transfer,matrix:stream.color_space,metadata:[...(stream.side_data_list??[]),...(info.frames??[]).flatMap((f:{side_data_list?:unknown[]})=>f.side_data_list??[])].filter(s=>['Mastering display metadata','Content light level metadata'].includes(s.side_data_type)).slice(0,4)};
  }finally{await rm(dir,{recursive:true,force:true})}
}

/** Media containers and protocols are restricted to the inherited seekable descriptors. */
export function motionMux(files:string[],outputArgs:string[],signal:AbortSignal){
 return run("ffmpeg",[...ffmpegArgs,...files.flatMap((_,i)=>input(i)),...outputArgs],{files,signal});
}
