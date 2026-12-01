export type TrackPoint = [number, number];
export type TrackingKey = {
  frame: number;
  points: TrackPoint[];
  confidence: number;
};
export type MotionTrack = {
  id: string;
  media: string;
  kind: "point" | "planar";
  reference: number;
  keys: TrackingKey[];
  name?: string;
};
export function trackedPoints(track: MotionTrack, frame: number): TrackPoint[] {
  const k = track.keys;
  if (!k.length) return [];
  let lo = 0,
    hi = k.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (k[mid].frame <= frame) lo = mid + 1;
    else hi = mid;
  }
  const a = k[Math.max(0, lo - 1)],
    b = k[Math.min(lo, k.length - 1)],
    amount =
      a === b
        ? 0
        : Math.max(0, Math.min(1, (frame - a.frame) / (b.frame - a.frame)));
  return a.points.map(([x, y], i) => [
    x + (b.points[i][0] - x) * amount,
    y + (b.points[i][1] - y) * amount,
  ]);
}
export function homography(from: TrackPoint[], to: TrackPoint[]) {
  if (from.length !== 4 || to.length !== 4)
    throw Error("Гомографии нужны четыре угла");
  const m: number[][] = [];
  from.forEach(([x, y], i) => {
    const [u, v] = to[i];
    m.push(
      [x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v],
    );
  });
  for (let j = 0; j < 8; j++) {
    let pivot = j;
    for (let i = j + 1; i < 8; i++)
      if (Math.abs(m[i][j]) > Math.abs(m[pivot][j])) pivot = i;
    if (Math.abs(m[pivot][j]) < 1e-10)
      throw Error("Углы плоскости лежат на одной прямой");
    [m[j], m[pivot]] = [m[pivot], m[j]];
    const d = m[j][j];
    for (let n = j; n <= 8; n++) m[j][n] /= d;
    for (let i = 0; i < 8; i++)
      if (i !== j) {
        const v = m[i][j];
        for (let n = j; n <= 8; n++) m[i][n] -= v * m[j][n];
      }
  }
  return [...m.map((row) => row[8]), 1];
}
export function mapTrackedPoint(
  track: MotionTrack,
  frame: number,
  point: TrackPoint,
): TrackPoint {
  const a = trackedPoints(track, track.reference),
    b = trackedPoints(track, frame);
  if (!a.length) return [...point];
  if (track.kind === "point")
    return [point[0] + b[0][0] - a[0][0], point[1] + b[0][1] - a[0][1]];
  const m = homography(a, b),
    [x, y] = point,
    w = m[6] * x + m[7] * y + 1;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
}
