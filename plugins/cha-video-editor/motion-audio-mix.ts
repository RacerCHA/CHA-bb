import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseAutomation,
  sampleAutomationLane,
} from "@hyperframes/core/audio-automation";
import { parseRateLane, sourceTimeAt } from "@hyperframes/core/speed-ramp";
import type { MotionAudioLayer, MotionBus } from "./motion-audio.ts";
import { motionMux } from "./engine.ts";
import { motionTempo } from "./motion-audio-render.ts";
import { motionDSP } from "./motion-audio-dsp.ts";
const sr = 48000;
const samples = (s: number) => Math.round(s * sr);
const maxSamples = sr * 900;
type BusNode = {
  bus?: MotionBus;
  children: Map<string, BusNode>;
  layers: MotionAudioLayer[];
};
// Curved automation is evaluated by the pinned HyperFrames core. A trimmed or
// stretched bus maps its local automation time onto the offline render's clock.
function fxAutomation(
  raw: string | undefined,
  scale: number,
  bias: number,
  duration: number,
) {
  if (!raw || (scale === 1 && bias === 0)) return raw;
  const a = parseAutomation(raw);
  for (const l of a.lanes) {
    if (!l.points.length) continue;
    const first = sampleAutomationLane(l, bias);
    const next = l.points
      .map((p) => ({ ...p, t: (p.t - bias) / scale }))
      .filter((p) => p.t >= 0);
    if (l.points[0].t < bias && next[0]?.t !== 0) {
      // Preserve shaped or via-point interpolation when a cut enters the segment.
      const end = Math.min(next[0]?.t ?? duration, duration);
      const count = Math.min(
        64,
        Math.max(1, Math.ceil(end * 60)),
        Math.max(1, 512 - next.length),
      );
      next.unshift(
        ...Array.from({ length: count }, (_, i) => ({
          t: (end * i) / count,
          v: i
            ? sampleAutomationLane(l, bias + ((end * i) / count) * scale)
            : first,
        })),
      );
    }
    l.points = next;
  }
  return JSON.stringify(a);
}

export async function mixMotionStages(
  layers: MotionAudioLayer[],
  samplesTotal: number,
  resolve: (layer: MotionAudioLayer) => Promise<string | null>,
  scratch: string,
  picture: string,
  out: string,
  signal: AbortSignal,
) {
  if (samplesTotal > maxSamples)
    throw Error(
      "Для композиции со звуковыми FX предел длительности — 15 минут",
    );
  const root: BusNode = { children: new Map(), layers: [] };
  for (const layer of layers) {
    let node = root;
    for (const bus of [...(layer.buses ?? [])].reverse()) {
      let child = node.children.get(bus.key);
      if (!child) {
        child = { bus, children: new Map(), layers: [] };
        node.children.set(bus.key, child);
      }
      node = child;
    }
    node.layers.push(layer);
  }
  const hasFx = layers.some((l) => l.fx || l.buses?.some((b) => b.fx));
  const dsp = hasFx ? await motionDSP(signal) : null;
  let fileCount = 0;
  function volume(raw?: string) {
    return raw
      ? parseAutomation(raw).lanes.find(
          (l) => l.target === "volume" && l.points.length,
        )
      : undefined;
  }
  function add(target: Float32Array, source: Float32Array, start = 0) {
    const n = Math.min(target.length - start * 2, source.length);
    for (let i = 0; i < n; i++) target[start * 2 + i] += source[i];
  }
  async function clip(l: MotionAudioLayer) {
    const file = await resolve(l);
    if (!file) return null;
    const start = samples(l.start),
      length = samples(l.start + l.duration) - start;
    const scale = l.clockScale ?? 1,
      bias = l.fadeOffset * scale;
    const ramp = parseRateLane(l.automation);
    const sourceAt = (t: number) =>
      ramp
        ? (l.sourceOrigin ?? 0) + sourceTimeAt(ramp, (t + l.fadeOffset) * scale)
        : l.source + t * l.speed;
    const from = Math.max(0, Math.floor(sourceAt(0) * sr)),
      to = Math.max(from + 2, Math.ceil(sourceAt(l.duration) * sr) + 2);
    if (to - from > maxSamples * 2)
      throw Error("Слишком длинный исходный интервал Motion для автоматизации");
    const path = join(scratch, "decode-" + ++fileCount + ".f32");
    const filters = [
      "aresample=48000",
      "aformat=channel_layouts=stereo",
      "atrim=start_sample=" + from + ":end_sample=" + to,
      ...(ramp ? [] : ["asetpts=N/SR/TB", ...motionTempo(l.speed)]),
    ];
    await motionMux(
      [file],
      [
        "-map",
        "0:a:0",
        "-af",
        filters.join(","),
        "-c:a",
        "pcm_f32le",
        "-f",
        "f32le",
        path,
      ],
      signal,
    );
    const raw = await readFile(path);
    const data = new Float32Array(
      raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
    );
    const input = new Float32Array(length * 2),
      vLane = volume(l.automation);
    for (let i = 0; i < length; ) {
      const end = Math.min(i + 32, length),
        s0 = ramp ? sourceAt(i / sr) * sr - from : i,
        step = ramp ? (sourceAt(end / sr) * sr - from - s0) / (end - i) : 1;
      let pos = s0;
      for (; i < end; i++, pos += step) {
        const at = Math.max(0, Math.floor(pos)),
          f = pos - at;
        const t = i / sr + l.fadeOffset,
          g =
            (vLane
              ? (l.inheritedVolume ?? 1) *
                sampleAutomationLane(vLane, t * scale)
              : l.volume) *
            (l.fadeIn ? Math.min(1, t / l.fadeIn) : 1) *
            (l.fadeOut
              ? Math.max(0, Math.min(1, (l.fullDuration - t) / l.fadeOut))
              : 1);
        for (let ch = 0; ch < 2; ch++) {
          const a = data[2 * at + ch] ?? 0,
            b = data[2 * at + 2 + ch] ?? 0;
          input[i * 2 + ch] = (a + (b - a) * f) * g;
        }
      }
    }
    return l.fx
      ? await dsp!.run(
          input,
          l.fx,
          fxAutomation(l.automation, scale, bias, l.duration),
          l.start,
        )
      : input;
  }
  async function sum(node: BusNode): Promise<Float32Array> {
    const a = new Float32Array(samplesTotal * 2);
    for (const child of node.children.values()) {
      signal.throwIfAborted();
      add(a, await sum(child));
    }
    for (const l of node.layers) {
      signal.throwIfAborted();
      const input = await clip(l);
      if (input) add(a, input, samples(l.start));
    }
    const b = node.bus;
    if (!b) return a;
    const lane = volume(b.automation);
    if (lane || b.volume !== 1)
      for (let i = 0; i < samplesTotal; i++) {
        const g = lane
          ? sampleAutomationLane(lane, (i / sr) * b.scale + b.bias)
          : b.volume;
        a[i * 2] *= g;
        a[i * 2 + 1] *= g;
      }
    return b.fx
      ? await dsp!.run(
          a,
          b.fx,
          fxAutomation(b.automation, b.scale, b.bias, samplesTotal / sr),
        )
      : a;
  }
  try {
    const mixed = await sum(root),
      path = join(scratch, "mix.wav"),
      header = Buffer.alloc(44),
      n = samplesTotal * 8;
    header.write("RIFF");
    header.writeUInt32LE(n + 36, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(3, 20);
    header.writeUInt16LE(2, 22);
    header.writeUInt32LE(sr, 24);
    header.writeUInt32LE(sr * 8, 28);
    header.writeUInt16LE(8, 32);
    header.writeUInt16LE(32, 34);
    header.write("data", 36);
    header.writeUInt32LE(n, 40);
    const { appendFile } = await import("node:fs/promises");
    await writeFile(path, header);
    await appendFile(path, Buffer.from(mixed.buffer, mixed.byteOffset, n));
    await motionMux(
      [picture, path],
      [
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "pcm_s24le",
        "-movie_timescale",
        "48000",
        "-movflags",
        "+write_colr",
        out,
      ],
      signal,
    );
  } finally {
    await dsp?.close();
  }
}
