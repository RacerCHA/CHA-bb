import {motionAudioPlan} from "./motion-audio.ts";
import { join, dirname } from "node:path";
import { mkdtemp, rm, rename, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { mixerFFmpeg, exportTimelineRaw, audioBinary } from "./engine.ts";
import { type Project, type Job, endFrame } from "./model.ts";
import { defaultBus, stems, type Bus, type Strip, type Stem } from "./mixer.ts";
import { frameSamples, formatTimecode } from "./timebase.ts";
const coefficient = (db: number) =>
  db <= -90 ? 0 : Number((10 ** (db / 20)).toFixed(9));
type Source = (id: string) => string;
function filters(strip: Strip, p: Project) {
  const f: string[] = [];
  if (strip.eq) {
    const { low, mid, high } = strip.eq;
    if (low) f.push("bass=f=100:g=" + low);
    if (mid) f.push("equalizer=f=1000:t=q:w=1:g=" + mid);
    if (high) f.push("treble=f=8000:g=" + high);
  }
  if (strip.compressor) {
    const c = strip.compressor;
    f.push(
      `acompressor=threshold=${coefficient(c.threshold)}:ratio=${c.ratio}:attack=${c.attack}:release=${c.release}:makeup=${coefficient(c.makeup)}`,
    );
  }
  const keys = strip.keys;
  if (keys?.length) {
    const loc = keys.map((k) => ({
      n: frameSamples(k.frame, p.timeline),
      db: k.db,
    }));
    const interval = (i: number) => {
      if (i === 0) return String(loc[0].db);
      if (i === loc.length) return String(loc.at(-1)!.db);
      const a = loc[i - 1],
        b = loc[i];
      return `(${a.db}+(${b.db - a.db})*(n-${a.n})/${b.n - a.n})`;
    };
    function expression(lo: number, hi: number): string {
      if (lo === hi) return interval(lo);
      const pivot = (lo + hi) >> 1;
      return `if(lt(n,${loc[pivot].n}),${expression(lo, pivot)},${expression(pivot + 1, hi)})`;
    }
    f.push(
      `aeval='val(ch)*if(lte(st(0,${expression(0, loc.length)}),-90),0,pow(10,ld(0)/20))':c=same`,
    );
  } else if (strip.fader) f.push("volume=" + coefficient(strip.fader));
  if (strip.pan) {
    const l = Math.cos((Math.max(0, strip.pan) * Math.PI) / 2),
      r = Math.cos((Math.max(0, -strip.pan) * Math.PI) / 2);
    f.push(`pan=stereo|c0=${l.toFixed(8)}*c0|c1=${r.toFixed(8)}*c1`);
  }
  if (strip.limiter != null)
    f.push(`alimiter=limit=${coefficient(strip.limiter)}:level=0:latency=1`);
  if (strip.mute) f.push("volume=0");
  return f.length ? f.join(",") : "anull";
}
/** Buses run for the entire sequence, preserving compressor and envelope history across cuts. */
export async function renderMix(
  p: Project,
  source: Source,
  out: string,
  bus: Bus,
  signal: AbortSignal,
  onProgress: (v: number) => void = () => {},
  through?: number,
) {
  const t = p.timeline,
    m = t.mixer ?? { tracks: {}, buses: {} };
  const dir = await mkdtemp(join(dirname(out), ".mix-"));
  try {
    const audible = t.tracks.filter(
      (tr) =>
        !tr.muted &&
        tr.kind !== "title" &&
        t.clips.some(
          (c) =>
            c.track === tr.id &&
            !c.audioMuted &&
            (c.sequence || c.motion && motionAudioPlan(c.motion,t.fps,p.media).length>0 || p.media.some((a) => a.id === c.media && a.hasAudio)),
        ),
    );
    const trackSolo = audible.some((tr) => m.tracks[tr.id]?.solo),
      busSolo = stems.some((b) => m.buses[b]?.solo);
    const active = audible.filter(
      (tr) => !m.tracks[tr.id]?.mute && (!trackSolo || m.tracks[tr.id]?.solo),
    );
    const end = through ?? endFrame(t),
      n = frameSamples(end, t);
    if (!n) throw Error("Секвенция пуста");
    const inputs: string[] = [],
      g: string[] = [],
      parts: Record<Stem, string[]> = { DX: [], MX: [], FX: [] };
    for (const [i, tr] of active.entries()) {
      signal.throwIfAborted();
      const strip = m.tracks[tr.id] ?? {},
        dest = strip.bus ?? defaultBus(tr.kind);
      const dry = join(dir, "track" + i + ".wav");
      const tl = {
        ...t,
        mixer: undefined,
        tracks: t.tracks.map((k) => ({ ...k, muted: k.id !== tr.id })),
      };
      await exportTimelineRaw(
        { ...p, timeline: tl },
        source,
        dry,
        "wav",
        (f) => onProgress(((i + f) / Math.max(1, active.length)) * 0.85),
        signal,
        true,
        { start: 0, end },
      );
      inputs.push("-i", dry);
      const routes = [
        { bus: dest, db: 0 },
        ...stems
          .filter((b) => strip.sends?.[b] != null)
          .map((b) => ({ bus: b, db: strip.sends![b]! })),
      ];
      const sends = routes.map((_, k) => `[s${i}_${k}]`);
      g.push(
        `[${i}:a]${filters(strip, p)},asplit=${routes.length}${sends.join("")}`,
      );
      routes.forEach((r, k) => {
        const label = `[r${i}_${k}]`;
        g.push(sends[k] + "volume=" + coefficient(r.db) + label);
        parts[r.bus].push(label);
      });
    }
    const silence = `anullsrc=r=48000:cl=stereo,atrim=end_sample=${n}`;
    for (const b of stems) {
      const items = parts[b];
      g.push(
        (items.length
          ? items.join("") + `amix=inputs=${items.length}:normalize=0`
          : silence) +
          "," +
          filters(m.buses[b] ?? {}, p) +
          `[raw${b}]`,
      );
    }
    let dx = "[rawDX]",
      mx = "[rawMX]";
    if (m.duck) {
      const d = m.duck;
      g.push(dx + "asplit=2[dxout][key]");
      dx = "[dxout]";
      g.push(
        `${mx}asetnsamples=n=1024:p=1[duckMusic];[key]asetnsamples=n=1024:p=1,apad[duckKey];[duckMusic][duckKey]sidechaincompress=threshold=${coefficient(d.threshold)}:ratio=${d.ratio}:attack=${d.attack}:release=${d.release}:makeup=1[ducked]`,
      );
      mx = "[ducked]";
    }
    const labels = { DX: dx, MX: mx, FX: "[rawFX]" };
    const selected = stems.filter((b) =>
      bus === "master" ? !busSolo || m.buses[b]?.solo : bus === b,
    );
    for (const b of stems)
      if (!selected.includes(b)) g.push(labels[b] + "anullsink");
    g.push(
      selected.map((b) => labels[b]).join("") +
        `amix=inputs=${selected.length}:normalize=0,` +
        (bus === "master" ? filters(m.buses.master ?? {}, p) : "anull") +
        `,apad,atrim=end_sample=${n},asetpts=N/SR/TB[out]`,
    );
    const result = join(dir, "mix.wav");
    const graph = join(dir, "audio.ffgraph");
    await writeFile(graph, g.join(";"));
    await mixerFFmpeg(
      [
        ...inputs,
        "-/filter_complex",
        graph,
        "-map",
        "[out]",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "pcm_s24le",
        "-rf64",
        "auto",
        result,
      ],
      signal,
    );
    await rename(result, out);
    onProgress(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function renderWithMixer(
  p: Project,
  source: Source,
  out: string,
  format: Job["format"],
  progress: (v: number) => void,
  signal: AbortSignal,
  range?: { start: number; end: number },
) {
  if (format === "wav" && !range)
    return renderMix(p, source, out, "master", signal, progress);
  const dir = await mkdtemp(join(dirname(out), ".master-"));
  try {
    const sound = join(dir, "master.wav"),
      picture = join(dir, "silent." + format),
      result = join(dir, "mux." + format);
    await renderMix(
      p,
      source,
      sound,
      "master",
      signal,
      (v) => progress(v * 0.45),
      range?.end,
    );
    const trim = range
      ? [
          "-af",
          "atrim=start_sample=" +
            frameSamples(range.start, p.timeline) +
            ":end_sample=" +
            frameSamples(range.end, p.timeline) +
            ",asetpts=PTS-STARTPTS",
        ]
      : [];
    if (format === "wav") {
      await mixerFFmpeg(
        ["-i", sound, ...trim, "-c:a", "pcm_s24le", "-rf64", "auto", result],
        signal,
      );
      await rename(result, out);
      progress(1);
      return;
    }
    const tl = {
      ...p.timeline,
      mixer: undefined,
      clips: p.timeline.clips.map((c) => ({ ...c, audioMuted: true })),
    };
    await exportTimelineRaw(
      { ...p, timeline: tl },
      source,
      picture,
      format,
      (v) => progress(0.45 + v * 0.5),
      signal,
      false,
      range,
    );
    await mixerFFmpeg(
      [
        "-i",
        picture,
        "-i",
        sound,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        ...trim,
        "-c:v",
        "copy",
        "-c:a",
        format === "mov" ? "pcm_s24le" : "aac",
        ...(format === "mp4" ? ["-b:a", "192k"] : []),
        "-movie_timescale",
        "48000",
        "-timecode",
        formatTimecode(range?.start ?? 0, p.timeline),
        "-movflags",
        "+faststart+write_colr",
        result,
      ],
      signal,
    );
    await rename(result, out);
    progress(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function measureMix(
  file: string,
  signal: AbortSignal,
): Promise<{ integratedLUFS: number | null; truePeakDBTP: number | null }> {
  const stderr = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      audioBinary(),
      [
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-loglevel",
        "info",
        "-i",
        file,
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
      ],
      { signal, stdio: ["ignore", "ignore", "pipe"] },
    );
    let s = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (v) => (s = (s + v).slice(-8000)));
    child.on("error", reject);
    child.on("close", (code) =>
      code
        ? reject(Error("Ошибка анализа громкости " + s.slice(-500)))
        : resolve(s),
    );
  });
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const val = (re: RegExp) => {
    const x = Number(re.exec(summary)?.[1]);
    return Number.isFinite(x) ? x : null;
  };
  return {
    integratedLUFS: val(/I:\s*(-?[\d.]+) LUFS/),
    truePeakDBTP: val(/Peak:\s*(-?[\d.]+) dBFS/),
  };
}
