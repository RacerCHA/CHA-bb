import {rateOf,frameSamples} from "./timebase.ts";
import {affineFilters,hasAffine,uniformRenderPose} from "./geometry-render.ts";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  atFrame,
  evaluateClip,
  parameters,
  parseCube,
  type AnimParam,
  type Lookup,
} from "./finishing.ts";
import type { Clip, Media } from "./model.ts";

const num = (x: number) => String(Number(x.toFixed(7)));
export function motionBoundaries(c: Clip) {
  const cuts: number[] = [];
  for (const keys of Object.values(c.curves ?? {})) {
    for (let i = 1; i < keys.length; i++) {
      const from = Math.max(
        0,
        keys[i - 1].frame - c.source - (c.effectTimeOffset ?? 0),
      );
      const to = Math.min(
        c.duration,
        keys[i].frame - c.source - (c.effectTimeOffset ?? 0),
      );
      if (to <= from) continue;
      cuts.push(c.start + from, c.start + to);
      for (let n = from + 120; n < to; n += 120) cuts.push(c.start + n);
    }
  }
  return cuts;
}
function samples(c: Clip, p: AnimParam, local: number, count: number) {
  const keys = c.curves?.[p];
  if (!keys?.length) return [c[p] ?? parameters[p].neutral];
  const first = c.source + local + (c.effectTimeOffset ?? 0);
  if (first >= keys.at(-1)!.frame || first + count <= keys[0].frame)
    return [atFrame(c, p, local)];
  // Render sections are bounded on varying curve spans. Constant tails are never expanded.
  return Array.from({ length: count }, (_, i) => atFrame(c, p, local + i));
}
function piecewise(values: number[], clock: string) {
  const trace = values.map(num);
  function tree(start: number, end: number): string {
    if (end - start === 1) return trace[start];
    const pivot = (start + end) >>> 1,
      l = tree(start, pivot),
      r = tree(pivot, end);
    return l === r ? l : `if(lt(${clock},${pivot}),${l},${r})`;
  }
  return tree(0, trace.length);
}
export function gainFilter(c: Clip, local: number, count: number, fps: number) {
  const gain = samples(c, "gain", local, count).map((v) =>
    v <= -60 ? 0 : 10 ** (v / 20),
  );
  if (gain.every((v) => v === gain[0])) return [`volume=${num(gain[0])}`];
  if(!Number.isInteger(48000/fps)){
    const r=rateOf(fps), frame=c.start+local;
    const clock=`floor((n+${frameSamples(frame,r)}+0.5)*${r.num}/${48000*r.den})-${frame}`;
    return [`aeval='val(ch)*(${piecewise(gain,clock)})':c=same`];
  }
  return [
    `asetnsamples=n=${48000 / fps}:p=0`,
    `volume='${piecewise(gain, "n")}':eval=frame`,
  ];
}
export async function materializeLookup(
  lut: Lookup,
  dir: string,
  index: number,
) {
  const { size, values, min, max } = parseCube(lut.cube);
  // Only generated numeric data enters FFmpeg; user-provided filenames and comments do not.
  const name = `table${index}.cube`,
    rows = ["LUT_3D_SIZE " + size];
  for (let i = 0; i < values.length; i += 3)
    rows.push(`${num(values[i])} ${num(values[i + 1])} ${num(values[i + 2])}`);
  await writeFile(join(dir, name), rows.join("\n") + "\n");
  const norm =
    min.some((n) => n !== 0) || max.some((n) => n !== 1)
      ? [
          "lutrgb=" +
            ["r", "g", "b"]
              .map(
                (ch, i) =>
                  `${ch}='(val/maxval-${num(min[i])})/${num(max[i] - min[i])}*maxval'`,
              )
              .join(":"),
        ]
      : [];
  return ["format=gbrap16le", ...norm, `lut3d=file=${name}:interp=trilinear`];
}
export async function pictureMotion(
  c: Clip,
  media: Media | undefined,
  local: number,
  count: number,
  offset: number,
  index: number,
  width: number,
  height: number,
  fps: number,
  dir: string,
  high: boolean,
  lut: string[],
  staticGrade: (c: Clip, high: boolean) => string[],
  titleSize?: { width: number; height: number },
) {
  c=uniformRenderPose(c);
  const title = !media;
  const pose = evaluateClip(c, local);
  const value = (p: AnimParam, clock = "n") =>
    piecewise(samples(c, p, local, count), clock);
  const px = value("panX"),
    py = value("panY"),
    z = value("zoom");
  let w = titleSize?.width ?? width,
    h = titleSize?.height ?? height;
  const before: string[] = [];
  const advanced=hasAffine(c);
  const fullTitle=title&&titleSize?.width===width&&titleSize?.height===height;
  if (!advanced&&media) {
    const ar = media.width / media.height;
    if (c.fit === "contain") {
      if (ar > width / height) h = Math.max(1, Math.round(width / ar));
      else w = Math.max(1, Math.round(height * ar));
    } else {
      before.push(
        `crop=w='min(iw,ih*${width}/${height}/sar)':h='min(ih,iw*sar*${height}/${width})':x='(iw-ow)*(1+(${px}))/2':y='(ih-oh)*(1+(${py}))/2'`,
      );
    }
  }
  const zoomSamples = samples(c, "zoom", local, count);
  const warp = zoomSamples.some((v) => v !== zoomSamples[0]);
  if(advanced) before.push(...affineFilters(c,media,local,count,width,height,high,piecewise,titleSize));
  else if (warp) {
    // All frames have identical coded dimensions. A transparent one-pixel border
    // supplies the edge color for out-of-frame sampling by FFmpeg's perspective filter.
    const rect = zoomSamples.map((scale, i) => {
      const pose = evaluateClip(c, local + i),
        px = (pose.panX + 1) / 2,
        py = (pose.panY + 1) / 2;
      const left =
        ((title&&!fullTitle ? 0.04 * width : 0) + ((title&&!fullTitle ? 0.92 : 1) * width - w) * px) *
          scale +
        width * ((1 - scale) / 2 + (pose.translateX ?? 0));
      const top =
        ((title&&!fullTitle ? 0.04 * height : 0) + ((title&&!fullTitle ? 0.92 : 1) * height - h) * py) *
          scale +
        height * ((1 - scale) / 2 + (pose.translateY ?? 0));
      return {
        l: left - (w * scale) / (width - 2),
        r: left + (w * scale * (width - 1)) / (width - 2),
        t: top - (h * scale) / (height - 2),
        b: top + (h * scale * (height - 1)) / (height - 2),
      };
    });
    before.push(
      `scale=${width - 2}:${height - 2}`,
      "setsar=1",
      high ? "format=yuva444p10le" : "format=yuva444p",
      `pad=${width}:${height}:1:1:black@0`,
    );
    if (high) {
      // perspective only negotiates 8-bit formats. Sample the same affine inverse
      // in 16-bit planar RGB for ProRes without dropping source precision.
      const coefficients = rect.map((r) => {
        const sx = width / (r.r - r.l),
          sy = height / (r.b - r.t);
        return { sx, sy, dx: -r.l * sx, dy: -r.t * sy };
      });
      const expr = (p: "sx" | "sy" | "dx" | "dy") =>
        piecewise(
          coefficients.map((v) => v[p]),
          "N",
        );
      const sx = `X*(${expr("sx")})+(${expr("dx")})`,
        sy = `Y*(${expr("sy")})+(${expr("dy")})`;
      before.push(
        "format=gbrap16le",
        "geq=" +
          ["r", "g", "b", "a"]
            .map((ch) => `${ch}='${ch === "a" ? "alpha" : ch}(${sx},${sy})'`)
            .join(":"),
      );
    } else {
      const e = (p: "l" | "r" | "t" | "b") =>
        piecewise(
          rect.map((v) => v[p]),
          "(on-1)",
        );
      before.push(
        `perspective=x0='${e("l")}':y0='${e("t")}':x1='${e("r")}':y1='${e("t")}':x2='${e("l")}':y2='${e("b")}':x3='${e("r")}':y3='${e("b")}':sense=destination:eval=frame`,
      );
    }
  } else if (!title || z !== "1")
    before.push(
      `scale=w='max(1,round(${title ? "iw" : w}*(${z})))':h='max(1,round(${title ? "ih" : h}*(${z})))'`,
      "setsar=1",
    );
  const commands: string[] = [];
  const middle = [...lut];
  const varying = (p: AnimParam) => {
    const v = samples(c, p, local, count);
    return v.some((n) => n !== v[0]);
  };
  const changingGrade =
    !title && (["brightness", "contrast", "saturation"] as const).some(varying);
  const target = (f: string) => f + "@m" + index;
  function changes(
    name: string,
    time: number,
    values: Record<string, string>,
    last: Record<string, string>,
  ) {
    const changed: string[] = [];
    for (const [key, val] of Object.entries(values))
      if (last[key] !== val) {
        last[key] = val;
        if (time) changed.push(`${name} ${key} '${val}'`);
      }
    if (changed.length)
      commands.push(`${num((time - 0.25) / fps)} ${changed.join(", ")};`);
  }
  const op = pose.opacity ?? 1;
  if (changingGrade) {
    middle.push(high ? "format=gbrap16le" : "format=gbrap");
    const lastCurve: Record<string, string> = {},
      lastSat: Record<string, string> = {};
    for (let i = 0; i < count; i++) {
      const v = evaluateClip(c, local + i);
      const curve = `val*${num(v.contrast)}+maxval*(${num((1 - v.contrast) / 2 + v.brightness)})`;
      const lines = { r: curve, g: curve, b: curve };
      changes(target("lutrgb"), i, lines, lastCurve);
      const matrix: Record<string, string> = {};
      for (const [a, row] of ["r", "g", "b"].entries())
        for (const [b, col] of ["r", "g", "b"].entries()) {
          matrix[row + col] = num(
            ((1 - v.saturation) * [0.213, 0.715, 0.072][b] +
              (a === b ? v.saturation : 0)) /
              2,
          );
        }
      changes(target("colorchannelmixer"), i, matrix, lastSat);
      if (!i)
        middle.push(
          target("lutrgb") +
            "=" +
            Object.entries(lines)
              .map(([k, q]) => k + "='" + q + "'")
              .join(":"),
          target("colorchannelmixer") +
            "=" +
            Object.entries(matrix)
              .map(([k, q]) => k + "=" + q)
              .join(":"),
          "lutrgb=r=val*2:g=val*2:b=val*2",
        );
    }
  } else if (!title) middle.push(...staticGrade(pose, high));
  const gradeCount=middle.length;
  if (op !== 1 || varying("opacity")) {
    const name = "lutrgb@alpha" + index;
    middle.push(
      high ? "format=gbrap16le" : "format=gbrap",
      name + "=a=val*" + num(op),
    );
    const last = { a: "val*" + num(op) };
    for (const [i, v] of samples(c, "opacity", local, count).entries())
      changes(name, i, { a: "val*" + num(v) }, last);
  }
  if (commands.length) {
    // All frame timestamps start at zero at the input to this filter.
    const file = `commands${index}.txt`;
    commands.sort((a, b) => parseFloat(a) - parseFloat(b));
    await writeFile(join(dir, file), commands.join("\n"));
    before.unshift("sendcmd=f=" + file);
  }
  const oc = offset ? `(n-${offset})` : "n",
    zoom = value("zoom", oc);
  function placement(
    axis: "X" | "Y",
    span: string,
    layer: string,
    nominal: number,
  ) {
    const pan = value(axis === "X" ? "panX" : "panY", oc),
      shift = value(axis === "X" ? "translateX" : "translateY", oc);
    // CSS scales the fitted image around the center of the project frame, then translates it.
    const inner = title&&!fullTitle
      ? `0.04*${span}+(0.92*${span}-${layer}/(${zoom}))*(1+(${pan}))/2`
      : `(${span}-${nominal})*(1+(${pan}))/2`;
    return `(${inner})*(${zoom})+${span}*((1-(${zoom}))/2+(${shift}))`;
  }
  return {
    filters: [...before, ...middle],
    sourceGradeFilters: [...before.filter(f=>f.startsWith("sendcmd=")),...middle.slice(0,gradeCount)],
    geometryFilters: [...before.filter(f=>!f.startsWith("sendcmd=")),...middle.slice(gradeCount)],
    x: advanced||warp ? "0" : placement("X", "W", "w", w),
    y: advanced||warp ? "0" : placement("Y", "H", "h", h),
  };
}
