import { proresMetadata } from "./hdr-boxes.ts";
import { tags, hdr265 } from "./managed-render.ts";
import { colorDefaults, defaultHdr } from "./managed-color.ts";
import { captionsForRender } from "./subtitles.ts";
import {
  checkCaptionDelivery,
  finalizeCaptionOutput,
} from "./subtitle-delivery.ts";
import { basename, dirname, join } from "node:path";
import { mkdtemp, rm, rename, stat, statfs } from "node:fs/promises";
import { exportTimeline, processDelivery } from "./engine.ts";
import { type DeliverySpec, planDeliver, presets } from "./delivery.ts";
import { sequenceMap } from "./sequences.ts";
import { endFrame, type Project, type Timeline } from "./model.ts";
import {
  formatTimecode,
  frameSamples,
  rateString,
  rescale,
} from "./timebase.ts";

export async function preflight(
  p: Project,
  s: DeliverySpec,
  pathFor: (id: string) => string,
  workDir: string,
) {
  const plan = planDeliver(p, s),
    required = new Set<string>(),
    seqs = sequenceMap(p.timeline);
  checkCaptionDelivery(p.timeline, s.captions, plan.format);
  function collect(t: Timeline, first: number, last: number) {
    for (const c of t.clips) {
      if (
        c.start >= last ||
        c.start + c.duration <= first ||
        t.tracks.find((tr) => tr.id === c.track)?.muted
      )
        continue;
      if (c.media) required.add(c.media);
      for (const node of c.composition?.nodes ?? [])
        if (node.type === "source") required.add(node.media);
      if (c.sequence) {
        const child = seqs[c.sequence];
        if (child) collect(child, 0, endFrame(child));
      }
    }
  }
  collect(plan.project.timeline, plan.first, plan.last);
  if (plan.project.timeline.mixer || s.stem !== "master") {
    // Dynamics and fader automation use the earlier audible signal as their history.
    const pt = plan.project.timeline;
    for (const c of pt.clips.filter(
      (c) =>
        c.start < plan.first &&
        !c.audioMuted &&
        !pt.tracks.find((tr) => tr.id === c.track)?.muted,
    )) {
      if (c.media && p.media.find((m) => m.id === c.media)?.hasAudio)
        required.add(c.media);
      if (c.sequence && seqs[c.sequence])
        collect(seqs[c.sequence], 0, endFrame(seqs[c.sequence]));
    }
  }
  const missing: string[] = [];
  for (const id of required) {
    try {
      if (!(await stat(pathFor(id))).isFile()) missing.push(id);
    } catch {
      missing.push(id);
    }
  }
  const storage = await statfs(workDir),
    available = storage.bavail * storage.bsize;
  const seconds = (plan.last - plan.first) / plan.project.timeline.fps;
  const staging =
    s.preset === "audio"
      ? 48000 * 6
      : plan.width *
          plan.height *
          plan.project.timeline.fps *
          (s.preset === "alpha" ? 0.3 : 0.17) +
        288000;
  const mixTemp =
    plan.project.timeline.mixer || s.stem !== "master"
      ? (plan.last / plan.project.timeline.fps) *
        48000 *
        8 *
        (plan.project.timeline.tracks.length + 2)
      : 0;
  const estimate = Math.ceil((seconds * staging + mixTemp) * 1.4);
  const managedColor =
    s.colorOutput && s.colorOutput !== "sequence"
      ? s.colorOutput
      : p.timeline.colorManagement?.enabled
        ? p.timeline.colorManagement.output
        : undefined;
  return {
    colorOutput: managedColor ?? "legacy-srgb",
    working: managedColor ? "BT.2020/PQ" : undefined,
    ok: !missing.length && available >= estimate,
    missing,
    availableBytes: available,
    estimatedBytes: estimate,
    estimateMethod:
      "Intermediate and final file size estimate; actual codec bitrate depends on content",
    revision: p.revision,
    format: plan.format,
    preset: presets[s.preset].name,
    first: plan.first,
    last: plan.last,
    handles: plan.handles,
    width: plan.width,
    height: plan.height,
    frames: plan.count,
    rate: plan.rate,
    codec: presets[s.preset].codec,
    channels: s.channels,
    audioRate: s.audioRate,
    alpha: s.preset === "alpha",
  };
}
export async function renderDelivery(
  p: Project,
  s: DeliverySpec,
  source: (id: string) => string,
  file: string,
  signal: AbortSignal,
  progress: (v: number) => void,
) {
  const plan = planDeliver(p, s),
    dir = await mkdtemp(join(dirname(file), ".delivery-"));
  try {
    const audio = s.preset === "audio",
      tmp = join(dir, audio ? "mix.wav" : "master.mov");
    checkCaptionDelivery(p.timeline, s.captions, plan.format);
    const target =
      s.colorOutput && s.colorOutput !== "sequence"
        ? s.colorOutput
        : p.timeline.colorManagement?.enabled
          ? p.timeline.colorManagement.output
          : undefined;
    const project = {
      ...(target ? { renderColor: target } : {}),
      ...captionsForRender(plan.project, s.captions),
      deliveryAlpha: s.preset === "alpha",
    };
    const isolated =
      s.range.type === "clip"
        ? p.timeline.clips.find(
            (c) => s.range.type === "clip" && c.id === s.range.id,
          )
        : undefined;
    const originalStart = isolated
      ? isolated.start - (plan.handles?.before ?? 0)
      : plan.first;
    if (isolated && s.captions?.mode === "burn") {
      const ids = new Set(s.captions.tracks);
      for (const cue of p.timeline.clips.filter(
        (c) => ids.has(c.track) && c.id !== isolated.id,
      )) {
        const a = Math.max(cue.start, originalStart),
          b = Math.min(cue.start + cue.duration, originalStart + plan.last);
        if (a < b)
          project.timeline = {
            ...project.timeline,
            clips: [
              ...project.timeline.clips,
              {
                ...cue,
                start: a - originalStart,
                duration: b - a,
                source: cue.source + a - cue.start,
              },
            ],
          };
      }
    }
    if (s.stem !== "master") {
      const { renderMix } = await import("./mixer-render.ts");
      await renderMix(
        project,
        source,
        tmp,
        s.stem,
        signal,
        (v) => progress(v * 0.72),
        plan.last,
      );
    } else
      await exportTimeline(
        project,
        source,
        tmp,
        audio ? "wav" : "mov",
        (v) => progress(v * 0.72),
        signal,
        { start: plan.first, end: plan.last },
      );
    const fps = rateString(plan.rate),
      startSample = frameSamples(plan.first, project.timeline),
      a0 = s.stem === "master" ? 0 : startSample,
      a1 = a0 + frameSamples(plan.last, project.timeline) - startSample;
    const args = ["-i", tmp];
    if (!audio) {
      const filt = `trim=end_frame=${plan.last - plan.first},setpts=PTS-STARTPTS,fps=${fps}:round=up,tpad=stop_mode=clone:stop=2,trim=end_frame=${plan.count}`;
      args.push("-map", "0:v:0", "-vf", filt);
      if (s.preset === "web" || s.preset === "hevc") {
        args.push(
          "-c:v",
          s.preset === "hevc" ? "libx265" : "libx264",
          "-preset",
          "fast",
          "-pix_fmt",
          s.preset === "hevc" ? "yuv420p10le" : "yuv420p",
        );
        if (s.preset === "hevc")
          args.push(
            "-tag:v",
            "hvc1",
            "-x265-params",
            "pools=2:frame-threads=2:log-level=error" +
              (target === "pq"
                ? hdr265(project.timeline.colorManagement?.hdr ?? defaultHdr)
                : ""),
          );
        if (s.bitrateKbps) args.push("-b:v", s.bitrateKbps + "k");
        else args.push("-crf", "18");
      } else
        args.push(
          "-c:v",
          "prores_ks",
          "-profile:v",
          s.preset === "alpha" ? "4" : "3",
          "-pix_fmt",
          s.preset === "alpha" ? "yuva444p10le" : "yuv422p10le",
        );
      if (target) args.push(...tags(target));
      const base = {
        ...plan.rate,
        dropFrame:
          !!project.timeline.timebase?.dropFrame &&
          plan.rate.den === 1001 &&
          [30000, 60000].includes(plan.rate.num),
        startFrame: rescale(
          (project.timeline.timebase?.startFrame ?? 0) + plan.first,
          project.timeline,
          plan.rate,
        ),
      };
      args.push(
        "-timecode",
        formatTimecode(0, base),
        "-r",
        fps,
        "-threads",
        "3",
        "-movflags",
        target && plan.format === "mov"
          ? "+write_colr"
          : "+faststart+write_colr",
        "-movie_timescale",
        "48000",
      );
    }
    args.push(
      "-map",
      "0:a:0",
      "-af",
      `atrim=start_sample=${a0}:end_sample=${a1},asetpts=PTS-STARTPTS,aresample=${s.audioRate}`,
      "-ar",
      String(s.audioRate),
      "-ac",
      s.channels === "stereo" ? "2" : "1",
    );
    if (plan.format === "mp4") args.push("-c:a", "aac", "-b:a", "192k");
    else args.push("-c:a", s.pcm === "16" ? "pcm_s16le" : "pcm_s24le");
    const out = join(dir, basename(file));
    await processDelivery([...args, out], signal, (t) =>
      progress(
        0.72 +
          0.27 *
            Math.min(1, t / ((plan.last - plan.first) / project.timeline.fps)),
      ),
    );
    const captions = await finalizeCaptionOutput(p, s.captions, out, signal, {
      start: originalStart,
      end: originalStart + plan.last - plan.first,
    });
    if (target && plan.format === "mov") {
      await proresMetadata(out, target === "pq" ? project.timeline.colorManagement?.hdr ?? defaultHdr : undefined);
    }
    const published: string[] = [];
    try {
      for(const caption of captions) {
        signal.throwIfAborted();
        const destination=join(dirname(file),caption.filename);
        await rename(caption.path,destination);
        caption.path=destination;
        published.push(destination);
      }
      signal.throwIfAborted();
      await rename(out,file);
      progress(1);
      return captions;
    } catch(error) {
      await Promise.all(published.map(path=>rm(path,{force:true})));
      throw error;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
