/** Frames are zero-based sequence positions. End boundaries are exclusive. */
export type Rational = { num: number; den: number };
export type Timebase = Rational & { dropFrame: boolean; startFrame: number };
export type Clock =
  | number
  | Rational
  | Timebase
  | { fps: number; timebase?: Timebase };
export const audioHz = 48000;
export const sequenceRates: Rational[] = [
  { num: 24000, den: 1001 },
  { num: 24, den: 1 },
  { num: 25, den: 1 },
  { num: 30000, den: 1001 },
  { num: 30, den: 1 },
  { num: 50, den: 1 },
  { num: 60000, den: 1001 },
  { num: 60, den: 1 },
];
export function rational(text?: string): Rational | undefined {
  const [num, den] = (text ?? "").split("/").map(Number);
  if (![num, den].every((v) => Number.isSafeInteger(v) && v > 0)) return;
  let a = num,
    b = den;
  while (b) [a, b] = [b, a % b];
  return { num: num / a, den: den / a };
}
export function rateOf(clock: Clock): Rational {
  if (typeof clock === "object")
    return "fps" in clock ? (clock.timebase ?? rateOf(clock.fps)) : clock;
  const known = sequenceRates.find(
    (r) => Math.abs(clock - r.num / r.den) < 0.0001,
  );
  if (known) return known;
  if (Number.isSafeInteger(clock) && clock > 0) return { num: clock, den: 1 };
  throw Error("Неизвестная частота кадров");
}
export const rateString = (clock: Clock) => {
  const r = rateOf(clock);
  return r.num + "/" + r.den;
};
export const rateLabel = (clock: Clock) => {
  const r = rateOf(clock);
  return r.den === 1
    ? String(r.num)
    : (r.num / r.den).toFixed(3).replace(/0+$/, "");
};
export function timebase(clock: Clock): Timebase {
  if (typeof clock === "object" && "fps" in clock && clock.timebase)
    return clock.timebase;
  if (typeof clock === "object" && "startFrame" in clock) return clock;
  return { ...rateOf(clock), dropFrame: false, startFrame: 0 };
}
export function allowsDrop(clock: Clock) {
  const r = rateOf(clock);
  return r.den === 1001 && (r.num === 30000 || r.num === 60000);
}
export function rescale(
  value: number,
  from: Clock,
  to: Clock,
  round: "floor" | "nearest" | "ceil" = "nearest",
): number {
  if (!Number.isSafeInteger(value))
    throw Error("Позиция должна быть целым числом");
  const a = rateOf(from),
    b = rateOf(to);
  const n = BigInt(value) * BigInt(a.den) * BigInt(b.num),
    d = BigInt(a.num) * BigInt(b.den);
  const floor = n >= 0n ? n / d : -((-n + d - 1n) / d);
  const rem = n - floor * d;
  return Number(
    floor +
      ((round === "ceil" && rem > 0n) || (round === "nearest" && 2n * rem >= d)
        ? 1n
        : 0n),
  );
}
export const frameSamples = (frame: number, r: Clock) =>
  rescale(frame, r, audioHz);
export function audioSourceSample(
  c: { source: number; start: number; audioOffsetSamples?: number },
  frame: number,
  r: Clock,
) {
  return (
    frameSamples(c.source, r) +
    (c.audioOffsetSamples ?? 0) +
    frameSamples(frame, r) -
    frameSamples(c.start, r)
  );
}
/** Inverse of rounded frame boundaries on the audio sample lattice. */
export function frameAtSample(sample: number, r: Clock) {
  let f = rescale(sample, audioHz, r, "floor");
  if (frameSamples(f + 1, r) <= sample) f++;
  return f;
}
export function splitAudioOffset(
  c: { start: number; source: number; audioOffsetSamples?: number },
  cut: number,
  r: Clock,
) {
  return (
    audioSourceSample(c, cut, r) - frameSamples(c.source + cut - c.start, r)
  );
}
export const sampleSpan = (start: number, end: number, r: Clock) =>
  frameSamples(end, r) - frameSamples(start, r);
function tcParts(clock: Clock) {
  const base = timebase(clock),
    nom = Math.round(base.num / base.den);
  const skip = base.dropFrame ? nom / 15 : 0;
  if (skip && !allowsDrop(base))
    throw Error("DF применяется только при 30000/1001 или 60000/1001");
  return { base, nom, skip, day: nom * 86400 - skip * 54 * 24 };
}
export function formatTimecode(frame: number, clock: Clock): string {
  const { base, nom, skip, day } = tcParts(clock);
  let n = (((Math.round(frame) + base.startFrame) % day) + day) % day;
  if (skip) {
    const ten = nom * 600 - skip * 9,
      rem = n % ten;
    n +=
      skip *
      (9 * Math.floor(n / ten) +
        Math.max(0, Math.floor((rem - skip) / (nom * 60 - skip))));
  }
  const p = (v: number) => String(v).padStart(2, "0");
  return (
    [
      p(Math.floor(n / nom / 3600)),
      p(Math.floor(n / nom / 60) % 60),
      p(Math.floor(n / nom) % 60),
    ].join(":") +
    (skip ? ";" : ":") +
    p(n % nom)
  );
}
export function parseTimecode(text: string, clock: Clock): number {
  const { base, nom, skip, day } = tcParts(clock);
  const m = /^(\d{2}):(\d{2}):(\d{2})([:;])(\d{2,3})$/.exec(text.trim());
  if (!m) throw Error("Введите TC в формате ЧЧ:ММ:СС:КК или ЧЧ:ММ:СС;КК");
  const [h, min, s, f] = [m[1], m[2], m[3], m[5]].map(Number);
  if (
    h > 23 ||
    min > 59 ||
    s > 59 ||
    f >= nom ||
    m[4] !== (skip ? ";" : ":") ||
    (skip && min % 10 && s === 0 && f < skip)
  )
    throw Error("Такого таймкода нет при выбранной частоте и режиме DF/NDF");
  const minutes = h * 60 + min,
    n =
      (minutes * 60 + s) * nom +
      f -
      skip * (minutes - Math.floor(minutes / 10));
  return (n - base.startFrame + day) % day;
}
export function sourceTimecode(
  frame: number,
  m: { sourceTimebase?: Timebase } | null | undefined,
  sequence: Clock,
) {
  const r = m?.sourceTimebase ?? {
    ...rateOf(sequence),
    dropFrame: false,
    startFrame: 0,
  };
  return formatTimecode(rescale(frame, sequence, r, "floor"), r);
}
export function mediaFrameCount(
  m: {
    seconds: number;
    nativeFrames?: number;
    sourceTimebase?: Timebase;
    variableRate?: boolean;
  },
  clock: Clock,
) {
  return m.nativeFrames &&
    m.sourceTimebase &&
    !m.variableRate &&
    Math.abs(
      m.seconds -
        (m.nativeFrames * m.sourceTimebase.den) / m.sourceTimebase.num,
    ) < 0.001
    ? rescale(m.nativeFrames, m.sourceTimebase, clock, "ceil")
    : Math.ceil((m.seconds * rateOf(clock).num) / rateOf(clock).den - 1e-7);
}
export function sourceMetadata(rate: string | undefined, tag?: string) {
  const r = rational(rate);
  if (!r) return;
  const b: Timebase = {
    ...r,
    dropFrame: !!tag?.includes(";") && allowsDrop(r),
    startFrame: 0,
  };
  if (tag) {
    try {
      b.startFrame = parseTimecode(tag, b);
    } catch {
      /* Non-SMPTE metadata remains available in the original. */
    }
  }
  return b;
}

export const durationTimecode = (frame: number, clock: Clock) =>
  formatTimecode(frame, { ...timebase(clock), startFrame: 0 });
