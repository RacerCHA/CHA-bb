import { mixMotionStages } from "./motion-audio-mix.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { probe, motionMux } from "./engine.ts";
import type { Project } from "./model.ts";
import type { MotionDocument } from "./motion-schema.ts";
import type { MotionAudioLayer } from "./motion-audio.ts";
import { frameSamples } from "./timebase.ts";
export function motionTempo(rate: number) {
  const ops: string[] = [];
  while (rate < 0.5) {
    ops.push("atempo=0.5");
    rate /= 0.5;
  }
  while (rate > 2) {
    ops.push("atempo=2");
    rate /= 2;
  }
  if (Math.abs(rate - 1) > 1e-8) ops.push("atempo=" + rate);
  return ops;
}
export async function renderMotionSound(
  p: Project,
  doc: MotionDocument,
  layers: MotionAudioLayer[],
  source: (id: string) => string,
  picture: string,
  out: string,
  signal: AbortSignal,
) {
  const scratch = await mkdtemp(join(dirname(out), ".motion-sound-"));
  try {
    const inputs = [picture],
      filters: string[] = [],
      labels: string[] = [],
      samples = (seconds: number) => Math.round(seconds * 48000);
    const cache = new Map<string, { file: string; audio: boolean }>();
    async function resolve(layer: MotionAudioLayer) {
      let item = cache.get(layer.path);
      if (!item) {
        const id = doc.assets[layer.path],
          file = id ? source(id) : join(scratch, String(cache.size) + ".media");
        if (!id)
          await writeFile(
            file,
            Buffer.from(doc.embedded![layer.path], "base64"),
          );
        item = {
          file,
          audio: !!(id
            ? p.media.find((m) => m.id === id)?.hasAudio
            : (await probe(file, layer.path, signal)).hasAudio),
        };
        cache.set(layer.path, item);
      }
      return item.audio ? item.file : null;
    }
    if (layers.some((l) => l.fx || l.automation || l.buses?.length)) {
      await mixMotionStages(
        layers,
        frameSamples(doc.durationFrames, p.timeline),
        resolve,
        scratch,
        picture,
        out,
        signal,
      );
      return;
    }
    for (const layer of layers) {
      const file = await resolve(layer);
      if (!file) continue;
      const i = inputs.push(file) - 1,
        n = samples(layer.start + layer.duration) - samples(layer.start);
      const tail = layer.source + layer.duration * layer.speed;
      const gain = [String(layer.volume)];
      if (layer.fadeIn > 0)
        gain.push(
          "min(1,max(0,(t+" + layer.fadeOffset + ")/" + layer.fadeIn + "))",
        );
      if (layer.fadeOut > 0)
        gain.push(
          "min(1,max(0,(" +
            layer.fullDuration +
            "-t-" +
            layer.fadeOffset +
            ")/" +
            layer.fadeOut +
            "))",
        );
      const envelope = gain.join("*"),
        channel = (i: number) => "val(" + i + ")*" + envelope;
      const f = [
        "aresample=48000",
        "aformat=sample_fmts=fltp:channel_layouts=stereo",
        "atrim=start_sample=" +
          samples(layer.source) +
          ":end_sample=" +
          samples(tail),
        "asetpts=N/SR/TB",
        ...motionTempo(layer.speed),
        "apad",
        "atrim=end_sample=" + n,
        "aeval='" + channel(0) + "|" + channel(1) + "':c=stereo",
        "adelay=" + samples(layer.start) + "S:all=1",
      ];
      filters.push("[" + i + ":a:0]" + f.join(",") + "[m" + i + "]");
      labels.push("[m" + i + "]");
    }
    const n = frameSamples(doc.durationFrames, p.timeline);
    if (labels.length)
      filters.push(
        labels.join("") +
          "amix=inputs=" +
          labels.length +
          ":normalize=0:duration=longest,apad,atrim=end_sample=" +
          n +
          "[audio]",
      );
    await motionMux(
      inputs,
      labels.length
        ? [
            "-filter_complex",
            filters.join(";"),
            "-map",
            "0:v:0",
            "-map",
            "[audio]",
            "-c:v",
            "copy",
            "-c:a",
            "pcm_s24le",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-movie_timescale",
            "48000",
            "-movflags",
            "+write_colr",
            out,
          ]
        : ["-map", "0:v:0", "-c:v", "copy", "-movflags", "+write_colr", out],
      signal,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
