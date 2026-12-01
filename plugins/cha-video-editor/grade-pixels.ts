import {
  clamp01,
  curveValue,
  keyWeight,
  windowWeight,
  blendValue,
  nodeOrder,
  rgbHsl,
  hslRgb,
  zeroWheel,
  inputNode,
  type GradeGraph,
  type GradeNode,
  type Correction,
  type RGB,
} from "./grade-graph.ts";
import { parseCube, type Cube, type Lookup } from "./finishing.ts";

export const luma = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
export function interpolateTable(
  data: Float32Array,
  size: number,
  stride: number,
  rgb: RGB,
  channel: number,
) {
  const x = clamp01(rgb[0]) * (size - 1),
    y = clamp01(rgb[1]) * (size - 1),
    z = clamp01(rgb[2]) * (size - 1);
  const a = Math.min(size - 2, Math.floor(x)),
    b = Math.min(size - 2, Math.floor(y)),
    c = Math.min(size - 2, Math.floor(z));
  const fx = x - a,
    fy = y - b,
    fz = z - c,
    i = (a + size * (b + c * size)) * stride + channel,
    row = size * stride,
    plane = size * row;
  const line = (p: number) => data[p] + fx * (data[p + stride] - data[p]);
  const lo = (1 - fy) * line(i) + fy * line(i + row),
    hi = (1 - fy) * line(i + plane) + fy * line(i + row + plane);
  return (1 - fz) * lo + fz * hi;
}
export function applyCube(cube: Cube, rgb: RGB): RGB {
  const c = rgb.map(
    (v, i) => (v - cube.min[i]) / (cube.max[i] - cube.min[i]),
  ) as RGB;
  return [0, 1, 2].map((i) =>
    clamp01(interpolateTable(cube.values, cube.size, 3, c, i)),
  ) as RGB;
}
const clampRGB = (c: RGB) => c.map(clamp01) as RGB;
function primaryChannel(x: number, i: number, c: Correction) {
  const lift = c.lift ?? zeroWheel,
    gamma = c.gamma ?? zeroWheel,
    gain = c.gain ?? zeroWheel,
    offset = c.offset ?? zeroWheel;
  const temp = (c.temperature ?? 0) * 0.2,
    tint = (c.tint ?? 0) * 0.14,
    warm = i === 0 ? temp + tint * 0.5 : i === 1 ? -tint : -temp + tint * 0.5;
  const shadows = lift[i] + lift[3],
    high = 2 ** (gain[i] + gain[3]),
    pivot = c.pivot ?? 0.5;
  const balanced = clamp01((x + warm) * (1 - shadows) + shadows);
  return clamp01(
    (balanced ** (2 ** (-gamma[i] - gamma[3])) * high +
      offset[i] +
      offset[3] -
      pivot) *
      (c.contrast ?? 1) +
      pivot,
  );
}
export function correctRGB(v: RGB, c: Correction, cube?: Cube): RGB {
  let rgb = v.map((x, i) => primaryChannel(x, i, c)) as RGB;
  let y = luma(rgb);
  rgb = clampRGB(rgb.map((x) => y + (x - y) * (c.saturation ?? 1)) as RGB);
  const curves = c.curves;
  if (curves) {
    if (curves.y) {
      y = luma(rgb);
      const delta = curveValue(curves.y, y) - y;
      rgb = clampRGB(rgb.map((x) => x + delta) as RGB);
    }
    (["r", "g", "b"] as const).forEach((ch, i) => {
      if (curves[ch]) rgb[i] = curveValue(curves[ch], rgb[i]);
    });
    if (
      curves.hueHue ||
      curves.hueSat ||
      curves.hueLum ||
      curves.lumSat ||
      curves.satSat
    ) {
      const [h, s, l] = rgbHsl(rgb),
        Y = luma(rgb);
      const hue =
        h + (curves.hueHue ? curveValue(curves.hueHue, h, true) - 0.5 : 0);
      const sat =
        s *
        (curves.hueSat ? 2 * curveValue(curves.hueSat, h, true) : 1) *
        (curves.lumSat ? 2 * curveValue(curves.lumSat, Y) : 1) *
        (curves.satSat ? 2 * curveValue(curves.satSat, s) : 1);
      rgb = hslRgb(
        (hue + 1) % 1,
        clamp01(sat),
        clamp01(
          l * (curves.hueLum ? 2 * curveValue(curves.hueLum, h, true) : 1),
        ),
      );
    }
  }
  return cube ? applyCube(cube, rgb) : rgb;
}
export type NodeTable = { size: number; data: Float32Array };
export type GradePlan = {
  graph: GradeGraph;
  order: GradeNode[];
  tables: Map<string, NodeTable>;
};
const tableCache = new Map<string, { table: NodeTable; cube?: string }>();
export function prepareGrade(
  graph: GradeGraph,
  luts: Lookup[] = [],
): GradePlan {
  const order = nodeOrder(graph),
    tables = new Map<string, NodeTable>();
  for (const n of order) {
    if (n.kind !== "serial" || n.bypass) continue;
    const {
      window: _window,
      qualifier: _qualifier,
      pointIds: _pointIds,
      ...correction
    } = n.correction ?? {};
    const look = luts.find((l) => l.id === correction.lut);
    const key = JSON.stringify(correction),
      cached = tableCache.get(key);
    if (cached && cached.cube === look?.cube) {
      tables.set(n.id, cached.table);
      continue;
    }
    const cube = look ? parseCube(look.cube) : undefined,
      size = Math.max(33, cube?.size ?? 0),
      data = new Float32Array(4 * size ** 3),
      m = size - 1;
    // RGB primaries are separable up to the saturation stage. Precompute each
    // axis once per knob gesture instead of recalculating three powers for every lattice point.
    const primary = [0, 1, 2].map((ch) =>
      Array.from({ length: size }, (_, i) =>
        primaryChannel(i / m, ch, correction),
      ),
    );
    const curves = correction.curves ?? {},
      sat = correction.saturation ?? 1;
    const selective = !!(
      curves.hueHue ||
      curves.hueSat ||
      curves.hueLum ||
      curves.lumSat ||
      curves.satSat
    );
    // A high-resolution 1D table keeps arbitrary smooth channel curves cheap while dragging.
    // Extremely narrow segments keep the exact evaluator to preserve deliberate discontinuities.
    function response(
      points: import("./grade-graph.ts").Point[] | undefined,
      neutral: (x: number) => number,
      periodic = false,
    ) {
      if (!points) return neutral;
      if (points.some((p, i) => i > 0 && p[0] - points[i - 1][0] < 1 / 1024))
        return (x: number) => curveValue(points, x, periodic);
      const lut = Float64Array.from({ length: 4097 }, (_, i) =>
        curveValue(points, i / 4096, periodic),
      );
      return (x: number) => {
        const at = clamp01(x) * 4096,
          ix = Math.min(4095, Math.floor(at));
        return lut[ix] + (at - ix) * (lut[ix + 1] - lut[ix]);
      };
    }
    const identity = (x: number) => x,
      flat = () => 0.5;
    const ry = response(curves.y, identity),
      rr = response(curves.r, identity),
      gg = response(curves.g, identity),
      bb = response(curves.b, identity);
    const hh = response(curves.hueHue, flat, true),
      hs = response(curves.hueSat, flat, true),
      hl = response(curves.hueLum, flat, true),
      ls = response(curves.lumSat, flat),
      ss = response(curves.satSat, flat);
    let i = 0;
    for (let b = 0; b < size; b++)
      for (let g = 0; g < size; g++)
        for (let r = 0; r < size; r++) {
          const R = primary[0][r],
            G = primary[1][g],
            B = primary[2][b],
            Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
          let red = clamp01(Y + (R - Y) * sat),
            green = clamp01(Y + (G - Y) * sat),
            blue = clamp01(Y + (B - Y) * sat);
          const yy = 0.2126 * red + 0.7152 * green + 0.0722 * blue,
            dy = ry(yy) - yy;
          red = rr(clamp01(red + dy));
          green = gg(clamp01(green + dy));
          blue = bb(clamp01(blue + dy));
          if (selective) {
            const [h, s, l] = rgbHsl([red, green, blue]);
            [red, green, blue] = hslRgb(
              (h + hh(h) + 0.5) % 1,
              clamp01(
                s *
                  8 *
                  hs(h) *
                  ls(0.2126 * red + 0.7152 * green + 0.0722 * blue) *
                  ss(s),
              ),
              clamp01(2 * l * hl(h)),
            );
          }
          if (cube) [red, green, blue] = applyCube(cube, [red, green, blue]);
          data[i++] = red;
          data[i++] = green;
          data[i++] = blue;
          data[i++] = 1;
        }
    const table = { size, data };
    tables.set(n.id, table);
    tableCache.set(key, { table, cube: look?.cube });
    // Up to 16 MB of tables for typical 33³ nodes. Larger source LUTs use fewer cache slots.
    let bytes = 0;
    for (const e of tableCache.values()) bytes += e.table.data.byteLength;
    while (bytes > 16_000_000 && tableCache.size > 1) {
      const oldest = tableCache.keys().next().value!;
      bytes -= tableCache.get(oldest)!.table.data.byteLength;
      tableCache.delete(oldest);
    }
  }
  return { graph, order, tables };
}
export type Result = { rgb: RGB; top: RGB; key: number };
const mix = (a: RGB, b: RGB, t: number) =>
  a.map((x, i) => x + (b[i] - x) * t) as RGB;
export function evaluatePlan(
  plan: GradePlan,
  input: RGB,
  x = 0.5,
  y = 0.5,
  aspect = 1,
  matte?: string,
): RGB {
  if (plan.graph.bypass) return input;
  const source: Result = { rgb: input, top: input, key: 1 },
    results = new Map([[inputNode, source]]);
  for (const n of plan.order) {
    const base = results.get(n.inputs[0])!,
      strength = n.strength ?? 1;
    if (n.bypass) {
      results.set(n.id, { rgb: base.rgb, top: base.rgb, key: 0 });
      continue;
    }
    let top: RGB,
      key = strength;
    if (n.kind === "serial") {
      const t = plan.tables.get(n.id)!;
      top = [0, 1, 2].map((ch) =>
        interpolateTable(t.data, t.size, 4, base.rgb, ch),
      ) as RGB;
      key *=
        keyWeight(n.correction?.qualifier, base.rgb) *
        windowWeight(n.correction?.window, x, y, aspect);
    } else {
      const branches = n.inputs.slice(1).map((id) => results.get(id)!);
      if (n.kind === "parallel") {
        const active = branches.filter(
          (_, i) => !plan.order.find((q) => q.id === n.inputs[i + 1])?.bypass,
        );
        top = active.length
          ? ([0, 1, 2].map(
              (ch) => active.reduce((s, v) => s + v.rgb[ch], 0) / active.length,
            ) as RGB)
          : base.rgb;
      } else {
        top = base.rgb;
        for (let i = 0; i < branches.length; i++) {
          const branch = branches[i],
            mode = plan.order.find((q) => q.id === n.inputs[i + 1])?.blend;
          top = mix(
            top,
            top.map((v, ch) => blendValue(v, branch.top[ch], mode)) as RGB,
            branch.key,
          );
        }
      }
    }
    results.set(n.id, { rgb: mix(base.rgb, top, key), top, key });
  }
  if (matte) {
    const k = results.get(matte)?.key ?? 0;
    return [k, k, k];
  }
  return results.get(plan.graph.output)?.rgb ?? input;
}
export function evaluateGradePixel(
  graph: GradeGraph,
  rgb: RGB,
  position = { x: 0.5, y: 0.5, aspect: 1 },
  luts: Lookup[] = [],
) {
  return evaluatePlan(
    prepareGrade(graph, luts),
    rgb,
    position.x,
    position.y,
    position.aspect,
  );
}
