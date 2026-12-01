// Browser-side projection of the persisted v1 beat file. The upstream aggregate
// also imports Node-only authoring tools, so keep the UI decoder independent.
function parseBeats(raw: string) {
  try {
    const data = JSON.parse(raw);
    if (data.version !== 1 || !Array.isArray(data.beats)) return null;
    const beats = data.beats.filter(
      (b: { time: number; strength: number }) =>
        Number.isFinite(b?.time) && b.time >= 0 && Number.isFinite(b.strength),
    );
    return {
      times: beats.map((b: { time: number }) => b.time) as number[],
      strengths: beats.map((b: { strength: number }) => b.strength) as number[],
    };
  } catch {
    return null;
  }
}
import { motionAudioPlan } from "./motion-audio.ts";
import type { MotionDocument } from "./motion-schema.ts";
export function recordedBeats(doc: MotionDocument, fps: number) {
  const result = new Map<number, number>();
  if (!Object.keys(doc.files).some((f) => f.startsWith("beats/")))
    return { times: [], strengths: [] };
  for (const layer of motionAudioPlan(doc, fps)) {
    const grid = parseBeats(doc.files["beats/" + layer.path + ".json"] ?? "");
    if (!grid) continue;
    grid.times.forEach((time, i) => {
      const local = (time - layer.source) / layer.speed;
      if (local < 0 || local >= layer.duration) return;
      const frame = Math.round((layer.start + local) * fps);
      result.set(
        frame,
        Math.max(result.get(frame) ?? 0, grid.strengths[i] ?? 0.5),
      );
    });
  }
  const rows = [...result.entries()].sort((a, b) => a[0] - b[0]);
  return {
    times: rows.map((x) => x[0] / fps),
    strengths: rows.map((x) => x[1]),
  };
}
