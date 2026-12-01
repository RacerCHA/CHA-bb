import { rateString } from "./timebase.ts";
import type { Media } from "./model.ts";
import { mapLength, type Retime } from "./sequences.ts";
import { rgbSource } from "./color-sdr.ts";

// Segment endpoints are source sample centers. A plateau holds the current frame and inserts silence.
export async function renderRetime(
  file: string,
  media: Media,
  rate: number,
  map: Retime,
  out: string,
  signal: AbortSignal,
  ff: (args: string[], signal: AbortSignal) => Promise<unknown>,
) {
  const hasVideo = media.kind !== "audio",
    hasAudio = media.hasAudio;
  const color = media.color ?? rgbSource,
    format =
      color.matrix === 0
        ? media.alpha
          ? "gbrap16le"
          : "gbrp16le"
        : media.alpha
          ? "yuva444p16le"
          : "yuv444p16le";
  const range = color.full ? "pc" : "tv",
    tags = [
      "-color_range",
      range,
      "-colorspace",
      String(color.matrix),
      "-color_primaries",
      String(color.primaries),
      "-color_trc",
      String(color.transfer),
    ];
  const pts = map.points,
    filters: string[] = [],
    video: string[] = [],
    audio: string[] = [];
  const fps = rateString(rate),
    fmt = (v: number) => v.toFixed(10);
  const parts = pts.map((a, i) => {
    const b = pts[i + 1],
      count = b ? b.at - a.at : 1;
    return {
      s: a.source,
      at: a.at,
      count,
      speed: b
        ? (b.source - a.source) / count
        : i
          ? (a.source - pts[i - 1].source) / (a.at - pts[i - 1].at)
          : 0,
    };
  });
  // Keeping the terminal frame in the preceding segment also preserves the last audio interval.
  if (parts.length > 1) {
    parts.at(-2)!.count++;
    parts.pop();
  }
  const inputs: string[] = [];
  for (const [i, p] of parts.entries()) {
    const s2 = p.s + p.speed * (p.count - 1),
      lo = Math.floor(Math.min(p.s, s2)),
      hi = Math.ceil(Math.max(p.s, s2));
    const speed = Math.abs(p.speed),
      reverse = p.speed < 0;
    const start = Math.max(0, lo - 2),
      length = hi - start + 4;
    inputs.push("-ss", fmt(start / rate), "-t", fmt(length / rate), "-i", file);
    if (hasVideo) {
      const order = reverse ? "reverse," : "",
        first = reverse ? hi - p.s : p.s - lo;
      const setClock = speed
        ? `settb=1/1000000,setpts=(PTS-STARTPTS-${fmt((first / rate) * 1000000)})/${fmt(speed)}`
        : "setpts=PTS-STARTPTS";
      const normalize =
        "scale=in_range=" + range + ":out_range=" + range + ",format=" + format;
      const interpolate =
        map.interpolation === "blend" && speed > 0
          ? `framerate=fps=${fps}:interp_start=0:interp_end=255:flags=0,`
          : "";
      filters.push(
        `[${i}:V:0]fps=${fps}:round=up,${normalize},trim=start_frame=${lo - start}:end_frame=${hi - start + 1},${order}${setClock},tpad=stop_mode=clone:stop_duration=${fmt(p.count / rate + 1)},${interpolate}fps=${fps}:round=near,trim=end_frame=${p.count},setpts=N/((${fps})*TB)[v${i}]`,
      );
      video.push(`[v${i}]`);
    }
    if (hasAudio) {
      const samples =
        Math.round(((p.at + p.count) * 48000) / rate) -
        Math.round((p.at * 48000) / rate);
      if (!speed || map.audio === "mute")
        filters.push(
          `anullsrc=r=48000:cl=stereo,atrim=end_sample=${samples}[a${i}]`,
        );
      else {
        const tempo: string[] = [];
        if (map.audio === "varispeed")
          tempo.push(
            `asetrate=${Math.max(1, Math.round(48000 * speed))}`,
            "aresample=48000",
          );
        else {
          let v = speed;
          while (v > 2) {
            tempo.push("atempo=2");
            v /= 2;
          }
          while (v < 0.5) {
            tempo.push("atempo=0.5");
            v *= 2;
          }
          tempo.push("atempo=" + fmt(v));
        }
        const low = Math.max(0, (reverse ? s2 : p.s) - start),
          high = low + speed * p.count;
        filters.push(
          `[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo,atrim=start_sample=${Math.round((low * 48000) / rate)}:end_sample=${Math.round((high * 48000) / rate)},asetpts=PTS-STARTPTS,${reverse ? "areverse," : ""}${tempo.join(",")},apad,atrim=end_sample=${samples},asetpts=PTS-STARTPTS[a${i}]`,
        );
      }
      audio.push(`[a${i}]`);
    }
  }
  if (!video.length && !audio.length)
    throw Error(
      "Беззвучный аудиоклип не содержит потока для изменения скорости",
    );
  const args = [...inputs];
  if (hasVideo)
    filters.push(
      video.join("") +
        `concat=n=${parts.length}:v=1:a=0,setpts=N/((${fps})*TB)[picture]`,
    );
  if (hasAudio)
    filters.push(audio.join("") + `concat=n=${parts.length}:v=0:a=1[sound]`);
  args.push("-filter_complex", filters.join(";"));
  if (hasVideo)
    args.push(
      "-map",
      "[picture]",
      "-frames:v",
      String(mapLength(map)),
      "-c:v",
      "ffv1",
      "-pix_fmt",
      format,
      "-r",
      fps,
      ...tags,
    );
  if (hasAudio) args.push("-map", "[sound]", "-c:a", "pcm_s24le");
  await ff([...args, out], signal);
}
