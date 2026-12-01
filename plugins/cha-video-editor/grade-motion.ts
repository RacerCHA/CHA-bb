import { mapTrackedPoint, type MotionTrack } from "./motion-track.ts";
import type { GradeGraph } from "./grade-graph.ts";
import { linearKey, type LookKey } from "./look-model.ts";
// Eval uses a binary tree so a long run of keyframes does not overflow FFmpeg's expression parser.
export function keyExpression(
  keys: LookKey[] | undefined,
  offset: number,
  fallback: number,
  count?: number,
) {
  if (!keys?.length) return String(fallback);
  if (count === 1) return String(linearKey(keys, offset));
  const end = count ? offset + count - 1 : undefined;
  const table =
    end === undefined
      ? keys
      : [
          { frame: offset, value: linearKey(keys, offset) },
          ...keys.filter((k) => k.frame > offset && k.frame < end),
          { frame: end, value: linearKey(keys, end) },
        ];
  if (table.every((k) => k.value === table[0].value))
    return String(table[0].value);
  const clock = offset === 0 ? "N" : "(N+" + offset + ")";
  const num = (n: number) => String(Number(n.toFixed(8)));
  function branch(lo: number, hi: number): string {
    if (lo === hi) {
      if (!lo) return num(table[0].value);
      if (lo === table.length) return num(table.at(-1)!.value);
      const a = table[lo - 1],
        b = table[lo];
      return a.value === b.value
        ? num(a.value)
        : "(" +
            num(a.value) +
            "+(" +
            clock +
            "-" +
            a.frame +
            ")*" +
            num((b.value - a.value) / (b.frame - a.frame)) +
            ")";
    }
    const mid = (lo + hi) >>> 1;
    return (
      "if(lt(" +
      clock +
      "," +
      table[mid].frame +
      ")," +
      branch(lo, mid) +
      "," +
      branch(mid + 1, hi) +
      ")"
    );
  }
  return branch(0, table.length);
}
export function withWindowTracks(
  g: GradeGraph,
  tracks: MotionTrack[] | undefined,
): GradeGraph {
  if (!tracks?.length || !g.nodes.some((n) => n.windowTrack)) return g;
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      const tr = tracks.find((t) => t.id === n.windowTrack),
        window = n.correction?.window;
      if (!tr || !window) return n;
      const motion = { ...n.motion },
        frames = [
          ...new Set([
            ...tr.keys.map((k) => k.frame),
            ...(motion.windowX ?? []).map((k) => k.frame),
            ...(motion.windowY ?? []).map((k) => k.frame),
          ]),
        ].sort((a, b) => a - b);
      const xy = frames.map((frame) =>
        mapTrackedPoint(tr, frame, [
          motion.windowX?.length ? linearKey(motion.windowX, frame) : window.x,
          motion.windowY?.length ? linearKey(motion.windowY, frame) : window.y,
        ]),
      );
      return {
        ...n,
        motion: {
          ...motion,
          windowX: frames.map((frame, i) => ({ frame, value: xy[i][0] })),
          windowY: frames.map((frame, i) => ({ frame, value: xy[i][1] })),
        },
      };
    }),
  };
}
