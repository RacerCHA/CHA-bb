import { z } from "zod";
import { type Clip, type Timeline, type Track } from "./model.ts";
import { sourceAt } from "./sequences.ts";
export const captionBinding = z.object({
  sources: z
    .array(
      z.object({
        edition: z.string(),
        media: z.uuid(),
        segments: z
          .array(
            z.object({
              id: z.string(),
              text: z.string().min(1).max(800),
              start: z.number().nonnegative(),
              end: z.number().positive(),
            }),
          )
          .max(20000),
      }),
    )
    .max(100),
  clips: z.array(z.string()).optional(),
});
export type CaptionBinding = z.infer<typeof captionBinding>;
function intervals(c: Clip, lo: number, hi: number): [number, number][] {
  if (!c.retime) {
    const a = Math.max(0, lo - c.source),
      b = Math.min(c.duration, hi - c.source);
    return a < b ? [[a, b]] : [];
  }
  const shift = c.source - c.retime.origin;
  const bounds = [
    0,
    ...c.retime.points
      .map((k) => k.at - shift)
      .filter((f) => f > 0 && f < c.duration),
    c.duration,
  ];
  const out: [number, number][] = [];
  for (let i = 1; i < bounds.length; i++) {
    const l = bounds[i - 1],
      r = bounds[i],
      ascending = sourceAt(c, l) <= sourceAt(c, r - 1);
    function edge(test: (v: number) => boolean) {
      let a = l,
        b = r;
      while (a < b) {
        const mid = Math.floor((a + b) / 2);
        if (test(sourceAt(c, mid))) b = mid;
        else a = mid + 1;
      }
      return a;
    }
    const first = ascending ? edge((x) => x >= lo) : edge((x) => x < hi),
      last = ascending ? edge((x) => x >= hi) : edge((x) => x < lo);
    if (first < last) {
      if (out.at(-1)?.[1] === first) out[out.length - 1][1] = last;
      else out.push([first, last]);
    }
  }
  return out;
}
export function mappedRanges(
  t: Timeline,
  media: string,
  first: number,
  last: number,
  clipIds?: string[],
) {
  const placements = t.clips.filter(
    (c) => c.media === media && (!clipIds || clipIds.includes(c.id)),
  );
  // A linked A/V pair contributes one source placement to the captions.
  const seen = new Set<string>();
  return placements
    .flatMap((c) =>
      intervals(c, Math.round(first * t.fps), Math.round(last * t.fps)).flatMap(
        ([a, b]) => {
          const start = c.start + a,
            end = c.start + b,
            k = start + "/" + end;
          if (seen.has(k)) return [];
          seen.add(k);
          return [{ clip: c.id, start, end }];
        },
      ),
    )
    .sort((a, b) => a.start - b.start);
}
function cueId(key: string) {
  let h1 = 2166136261,
    h2 = 5381;
  for (const ch of key) {
    h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619);
    h2 = Math.imul(h2, 33) ^ ch.charCodeAt(0);
  }
  return "speech-" + (h1 >>> 0).toString(36) + "-" + (h2 >>> 0).toString(36);
}
export function refreshCaptions(t: Timeline, track: Track) {
  const binding = track.captionBinding;
  if (!binding || track.locked) return;
  const prev = new Map(
    t.clips
      .filter(
        (c) =>
          c.track === track.id &&
          c.subtitleCue?.identifier?.startsWith("bound/"),
      )
      .map((c) => [c.id, c]),
  );
  const manual = t.clips.filter((c) => c.track === track.id && !prev.has(c.id));
  const next: Clip[] = [];
  for (const s of binding.sources)
    for (const seg of s.segments) {
      for (const [index, span] of mappedRanges(
        t,
        s.media,
        seg.start,
        seg.end,
        binding.clips,
      ).entries()) {
        // The key follows the placement and its retime branch when the timeline moves.
        const branch = mappedRanges(t, s.media, seg.start, seg.end, [
          span.clip,
        ]).findIndex((r) => r.start === span.start);
        const key = [
            track.id,
            s.edition,
            seg.id,
            span.clip,
            branch < 0 ? index : branch,
          ].join("/"),
          id = cueId(key),
          old = prev.get(id);
        const text =
          old && old.text !== old.subtitleCue?.plain ? old.text : seg.text;
        next.push({
          media: null,
          track: track.id,
          gain: 0,
          fadeIn: 0,
          fadeOut: 0,
          brightness: 0,
          contrast: 1,
          saturation: 1,
          fit: "contain",
          panX: 0,
          panY: 0.75,
          size: 5,
          color: "#ffffff",
          ...old,
          id,
          start: span.start,
          source: 0,
          duration: span.end - span.start,
          text,
          subtitleCue: { identifier: "bound/" + key, plain: seg.text },
        });
      }
    }
  const intervals = [...manual, ...next].sort((a, b) => a.start - b.start);
  for (let i = 1; i < intervals.length; i++)
    if (intervals[i].start < intervals[i - 1].start + intervals[i - 1].duration)
      throw Error(
        "Реплики накладываются. Выберите отдельные размещения или другую языковую дорожку.",
      );
  t.clips = t.clips.filter((c) => !prev.has(c.id)).concat(next);
}
