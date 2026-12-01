import {lookRanges,type LookParam} from "./look-model.ts";
// Every connection names a stable node. "input" is the clip's existing LUT + animated base correction.
export const inputNode = "input";
export const channelNames = [
  "y",
  "r",
  "g",
  "b",
  "hueHue",
  "hueSat",
  "hueLum",
  "lumSat",
  "satSat",
] as const;
export type GradeChannel = (typeof channelNames)[number];
export type RGB = [number, number, number];
export type Point = [number, number];
export type Wheel = [number, number, number, number]; // red, green, blue, master; neutral 0
export type Wheels = "lift" | "gamma" | "gain" | "offset";
export type Blend =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "add"
  | "difference";
export const blendModes: Blend[] = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "add",
  "difference",
];
export type Qualifier = {
  hue: number;
  width: number;
  hueSoft: number;
  satMin: number;
  satMax: number;
  lumMin: number;
  lumMax: number;
  soft: number;
  invert: boolean;
};
export type GradeWindow = {
  shape: "ellipse" | "rect";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  feather: number;
  invert: boolean;
};
export type Correction = Partial<Record<Wheels, Wheel>> & {
  temperature?: number;
  tint?: number;
  contrast?: number;
  pivot?: number;
  saturation?: number;
  lut?: string | null;
  curves?: Partial<Record<GradeChannel, Point[]>>;
  pointIds?: Partial<Record<GradeChannel, string[]>>;
  qualifier?: Qualifier | null;
  window?: GradeWindow | null;
};
export type GradeNode = {
  motion?:import("./look-model.ts").NodeMotion;
  windowTrack?:string;
  id: string;
  name: string;
  kind: "serial" | "parallel" | "layer";
  inputs: string[];
  bypass?: boolean;
  strength?: number;
  blend?: Blend;
  correction?: Correction;
  position?: Point;
};
export type GradeGraph = {
  version: 1;
  nodes: GradeNode[];
  output: string;
  bypass?: boolean;
};
export const emptyGraph = (): GradeGraph => ({
  version: 1,
  nodes: [],
  output: inputNode,
});
export const neutralQualifier: Qualifier = {
  hue: 0,
  width: 1,
  hueSoft: 0.04,
  satMin: 0,
  satMax: 1,
  lumMin: 0,
  lumMax: 1,
  soft: 0.05,
  invert: false,
};
export const neutralWindow: GradeWindow = {
  shape: "ellipse",
  x: 0.5,
  y: 0.5,
  width: 0.55,
  height: 0.72,
  rotation: 0,
  feather: 0.15,
  invert: false,
};
export const zeroWheel: Wheel = [0, 0, 0, 0];
export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
export const selective = (ch: GradeChannel) => ch.length > 1;
export const neutralCurve = (ch: GradeChannel): Point[] =>
  selective(ch)
    ? [
        [0, 0.5],
        [1, 0.5],
      ]
    : [
        [0, 0],
        [1, 1],
      ];
// Identifiers are scoped to a node/channel. Legacy and neutral endpoints have deterministic IDs,
// so a read followed by an agent edit works before a snapshot is migrated.
export function gradePointList(node: GradeNode, ch: GradeChannel) {
  const points = node.correction?.curves?.[ch] ?? neutralCurve(ch),
    ids = node.correction?.pointIds?.[ch];
  return points.map(([x, y], i) => ({
    id: ids?.[i] ?? "p-" + ch + "-" + i,
    x,
    y,
  }));
}
export function reconcilePointIds(
  node: GradeNode,
  ch: GradeChannel,
  next: Point[],
) {
  const prev = gradePointList(node, ch),
    result: (string | undefined)[] = new Array(next.length),
    used = new Set<string>();
  const keep = (i: number, id: string) => {
    result[i] = id;
    used.add(id);
  };
  keep(0, prev[0].id);
  keep(next.length - 1, prev.at(-1)!.id);
  for (let i = 1; i < next.length - 1; i++) {
    const unchanged = prev.find((p) => p.x === next[i][0] && !used.has(p.id));
    if (unchanged) keep(i, unchanged.id);
  }
  const old = prev.filter((p) => !used.has(p.id)),
    missing = next.flatMap((_, i) => (result[i] === undefined ? [i] : []));
  if (old.length === missing.length)
    missing.forEach((i, j) => keep(i, old[j].id));
  return next.map((_, i) => result[i] ?? crypto.randomUUID());
}
export function curveValue(points: Point[], x: number, periodic = false) {
  if (!points.length) return x;
  if (x <= points[0][0]) return points[0][1];
  let i = 0;
  while (i + 1 < points.length && x > points[i + 1][0]) i++;
  if (i === points.length - 1) return points[i][1];
  const [a, y] = points[i],
    [b, z] = points[i + 1],
    span = b - a,
    t = (x - a) / span;
  const slope = (k: number) =>
    (points[k + 1][1] - points[k][1]) / (points[k + 1][0] - points[k][0]);
  function tangent(k: number) {
    if (periodic && (k === 0 || k === points.length - 1)) {
      const j = points.length - 2,
        p = slope(j),
        q = slope(0);
      if (p * q <= 0) return 0;
      const l = points[j + 1][0] - points[j][0],
        r = points[1][0] - points[0][0];
      return (3 * (l + r)) / ((l + 2 * r) / p + (2 * l + r) / q);
    }
    if (k === 0) return slope(0);
    if (k === points.length - 1) return slope(k - 1);
    const p = slope(k - 1),
      q = slope(k);
    if (p * q <= 0) return 0;
    const l = points[k][0] - points[k - 1][0],
      r = points[k + 1][0] - points[k][0];
    return (3 * (l + r)) / ((l + 2 * r) / p + (2 * l + r) / q);
  }
  const t2 = t * t,
    t3 = t2 * t;
  return clamp01(
    (2 * t3 - 3 * t2 + 1) * y +
      (t3 - 2 * t2 + t) * span * tangent(i) +
      (-2 * t3 + 3 * t2) * z +
      (t3 - t2) * span * tangent(i + 1),
  );
}
export function nodeOrder(graph: GradeGraph, target = graph.output) {
  const result: GradeNode[] = [],
    done = new Set<string>(),
    visiting = new Set<string>(),
    nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  function visit(id: string) {
    if (id === inputNode || done.has(id)) return;
    if (visiting.has(id)) throw Error("Соединение создаёт цикл в грейде");
    const n = nodes.get(id);
    if (!n) throw Error("Нет узла " + id);
    visiting.add(id);
    for (const link of n.inputs) visit(link);
    visiting.delete(id);
    done.add(id);
    result.push(n);
  }
  visit(target);
  return result;
}
export function validateGradeGraph(graph: GradeGraph) {
  if (graph.nodes.length > 32)
    throw Error("В грейде может быть не более 32 узлов");
  const ids = new Set<string>();
  for (const n of graph.nodes) {
    if (n.id === inputNode || ids.has(n.id))
      throw Error("ID узла должен быть уникальным");
    ids.add(n.id);
    for(const [k,keys] of Object.entries(n.motion??{})){
      const [low,high]=lookRanges[k as LookParam];
      if(!keys.length||keys.some((p,i)=>!Number.isInteger(p.frame)||p.frame<0||p.value<low||p.value>high||(i>0&&keys[i-1].frame>=p.frame)))throw Error("Недопустимая последовательность ключей узла "+n.id);
    }
    if (
      n.inputs.length < (n.kind === "serial" ? 1 : 2) ||
      n.inputs.length > (n.kind === "serial" ? 1 : 9)
    )
      throw Error("Некорректное число входов у узла " + n.name);
    if (new Set(n.inputs).size !== n.inputs.length)
      throw Error("Один вход подключён дважды");
    if (n.kind !== "serial" && n.correction)
      throw Error("Коррекция задаётся в цветовом узле");
    for (const ch of channelNames) {
      const ids = n.correction?.pointIds?.[ch],
        p = n.correction?.curves?.[ch];
      if (
        ids &&
        (ids.length !== (p?.length ?? 2) || new Set(ids).size !== ids.length)
      )
        throw Error("Каждой точке канала нужен уникальный ID");
    }
  }
  for (const n of graph.nodes) nodeOrder(graph, n.id);
  nodeOrder(graph);
  return graph;
}
export function graphAtNode(graph: GradeGraph, id: string): GradeGraph {
  nodeOrder(graph, id);
  return { ...graph, bypass: false, output: id };
}
export function rgbHsl([r, g, b]: RGB): RGB {
  const hi = Math.max(r, g, b),
    lo = Math.min(r, g, b),
    d = hi - lo,
    l = (lo + hi) / 2;
  if (d === 0) return [0, 0, l];
  const h =
    hi === r ? (g - b) / d : hi === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return [(((h / 6) % 1) + 1) % 1, d / (1 - Math.abs(2 * l - 1)), l];
}
export function hslRgb(h: number, s: number, l: number): RGB {
  function channel(n: number) {
    const k = (n + 12 * h) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  }
  return [channel(0), channel(8), channel(4)];
}
const smooth = (x: number) => {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
};
export function keyWeight(q: Qualifier | null | undefined, rgb: RGB) {
  if (!q) return 1;
  const [h, s, l] = rgbHsl(rgb),
    distance = Math.min(Math.abs(h - q.hue), 1 - Math.abs(h - q.hue));
  const ramp = (d: number, soft: number) =>
    d <= 0 ? 1 : soft <= 0 ? 0 : smooth(1 - d / soft);
  const key =
    ramp(distance - q.width / 2, q.hueSoft) *
    ramp(Math.max(q.satMin - s, s - q.satMax), q.soft) *
    ramp(Math.max(q.lumMin - l, l - q.lumMax), q.soft);
  return q.invert ? 1 - key : key;
}
export function windowWeight(
  w: GradeWindow | null | undefined,
  x: number,
  y: number,
  aspect = 1,
) {
  if (!w) return 1;
  const angle = (w.rotation * Math.PI) / 180,
    c = Math.cos(angle),
    s = Math.sin(angle),
    dx = (x - w.x) * aspect,
    dy = y - w.y;
  const px = (2 * (dx * c + dy * s)) / (w.width * aspect),
    py = (2 * (dy * c - dx * s)) / w.height;
  const d =
    w.shape === "ellipse"
      ? Math.hypot(px, py)
      : Math.max(Math.abs(px), Math.abs(py));
  const v = w.feather ? smooth((1 - d) / w.feather) : Number(d <= 1);
  return w.invert ? 1 - v : v;
}
export function blendValue(base: number, top: number, mode: Blend = "normal") {
  switch (mode) {
    case "multiply":
      return base * top;
    case "screen":
      return 1 - (1 - base) * (1 - top);
    case "overlay":
      return base <= 0.5 ? 2 * base * top : 1 - 2 * (1 - base) * (1 - top);
    case "add":
      return Math.min(1, base + top);
    case "difference":
      return Math.abs(base - top);
    default:
      return top;
  }
}
