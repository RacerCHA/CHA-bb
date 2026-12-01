import { access, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { rgbSource, videoTags, compositeColor } from "./color-sdr.ts";
import {
  colorDefaults,
  nativeSpace,
  intoWorking,
  outputRgb,
  logShaper,
  cineTo2020pq,
  type V3,
  type OutputSpace,
  type ColorManagement,
  type HdrMetadata,
} from "./managed-color.ts";
import type { Media, Project } from "./model.ts";
export const managed = (p: Project) =>
  p.timeline.colorManagement?.enabled || p.renderColor !== undefined;
export const outputOf = (p: Project) =>
  p.renderColor ?? p.timeline.colorManagement?.output ?? "sdr709";
type Target = OutputSpace | "screen";
export function profile(s: Target) {
  const hdr = s === "pq" || s === "hlg";
  return {
    matrix: hdr ? "bt2020nc" : "bt709",
    primaries: hdr ? "bt2020" : "bt709",
    transfer:
      s === "pq"
        ? "smpte2084"
        : s === "hlg"
          ? "arib-std-b67"
          : s === "screen"
            ? "iec61966-2-1"
            : "bt709",
  };
}
export function tags(s: Target) {
  const p = profile(s);
  return [
    "-color_range",
    "tv",
    "-colorspace",
    p.matrix,
    "-color_primaries",
    p.primaries,
    "-color_trc",
    p.transfer,
  ];
}
export function hdr265(h: HdrMetadata) {
  return (
    ":colorprim=9:transfer=16:colormatrix=9:hdr10=1:master-display=G(8500,39850)B(6550,2300)R(35400,14600)WP(15635,16450)L(" +
    Math.round(h.maxNits * 10000) +
    "," +
    Math.round(h.minNits * 10000) +
    ")" +
    (h.maxCLL && h.maxFALL ? ":max-cll=" + h.maxCLL + "," + h.maxFALL : "")
  );
}
async function table(dir: string, name: string, transform: (rgb: V3) => V3) {
  const filename = "cm-" + name + ".cube",
    file = join(dir, filename);
  try {
    await access(file);
  } catch {
    const size = 49,
      n = size - 1,
      lines = ["LUT_3D_SIZE " + size];
    for (let b = 0; b < size; b++)
      for (let g = 0; g < size; g++)
        for (let r = 0; r < size; r++)
          lines.push(
            transform([r / n, g / n, b / n])
              .map((x) => Math.max(0, Math.min(1, x)).toFixed(7))
              .join(" "),
          );
    await writeFile(file, lines.join("\n") + "\n");
  }
  return "lut3d=file=" + filename + ":interp=tetrahedral";
}
export async function managedInput(
  p: Project,
  media: Media | undefined,
  dir: string,
) {
  const setting = media && p.timeline.colorManagement?.inputs[media.id],
    c = media?.color ?? rgbSource;
  const space = nativeSpace(setting?.space ?? "auto", media);
  const full =
    setting?.levels === "full"
      ? true
      : setting?.levels === "video"
        ? false
        : space === "slog3cine"
          ? true
          : c.full;
  const id =
    c.matrix === 0
      ? 0
      : setting?.space === "pq" || setting?.space === "hlg"
        ? 9
        : setting?.space === "slog3cine" || setting?.space === "rec709"
          ? 1
          : c.matrix;
  const matrix = id === 0 ? "" : ":in_color_matrix=" + id;
  const f = [
    "scale=in_range=" + (full ? "pc" : "tv") + matrix + ":out_range=pc",
    "format=gbrap16le",
  ];
  if (space === "slog3cine") {
    // A separate 1D shaper resolves the steep log black toe without 3D lattice interpolation.
    const name = "cm-slog3-shaper.cube",
      file = join(dir, name);
    try {
      await access(file);
    } catch {
      const size = 16384,
        lines = ["LUT_1D_SIZE " + size];
      for (let i = 0; i < size; i++) {
        const v = logShaper(i / (size - 1)).toFixed(9);
        lines.push(v + " " + v + " " + v);
      }
      await writeFile(file, lines.join("\n") + "\n");
    }
    f.push(
      "lut1d=file=" + name + ":interp=linear",
      await table(dir, "cine2020pq", cineTo2020pq),
    );
  } else if (space !== "pq")
    f.push(
      await table(dir, space + (full ? "F" : "V"), (rgb) =>
        intoWorking(rgb, space, full),
      ),
    );
  // Geometry and grade filters exchange these wide-gamut code values on the existing 10-bit carrier.
  f.push(
    "setparams=range=full:colorspace=gbr:color_primaries=bt709:color_trc=iec61966-2-1",
    compositeColor("yuva444p10le"),
  );
  return f.join(",");
}
export async function managedOutput(
  p: Project,
  dir: string,
  format: string,
  output: Target = outputOf(p),
) {
  const mode = p.timeline.colorManagement?.toneMap ?? "shoulder",
    c = profile(output);
  const f = [
    "scale=in_color_matrix=bt709:in_range=tv:out_range=pc",
    "format=gbrap16le",
  ];
  if (output !== "pq")
    f.push(
      await table(dir, output + "-" + mode, (rgb) =>
        outputRgb(rgb, output, mode),
      ),
    );
  f.push(
    "setparams=colorspace=gbr:range=full:color_primaries=" +
      c.primaries +
      ":color_trc=" +
      c.transfer,
    "scale=out_color_matrix=" +
      (c.matrix === "bt2020nc" ? "bt2020" : c.matrix) +
      ":in_range=pc:out_range=tv",
    "format=" + format,
    "limiter=min=" +
      (format.includes("10") ? 64 : 16) +
      ":max=" +
      (format.includes("10") ? 940 : 235) +
      ":planes=1",
    "limiter=min=" +
      (format.includes("10") ? 64 : 16) +
      ":max=" +
      (format.includes("10") ? 960 : 240) +
      ":planes=6",
    "setparams=range=limited:colorspace=" +
      c.matrix +
      ":color_primaries=" +
      c.primaries +
      ":color_trc=" +
      c.transfer,
  );
  return f.join(",");
}
