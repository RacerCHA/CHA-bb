import type { Clip } from "./model.ts";
import { textStyle } from "./typography.ts";
import { titleDefaults } from "./title-style.ts";
export type GlyphShape = { path: string; advance: number };
export type TitleAtlas = {
  ascent: number;
  descent: number;
  glyphs: Record<string, GlyphShape>;
  kern: Record<string, number>;
};
export type TitleRect = { x: number; y: number; width: number; height: number };
const breaker = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const characters = (text: string) =>
  Array.from(
    breaker.segment(text.replace(/\r\n?/g, "\n").normalize("NFC")),
    (v) => v.segment,
  );
const round = (v: number) => Number(v.toFixed(4));
const attrs = (r: TitleRect) =>
  `x="${round(r.x)}" y="${round(r.y)}" width="${round(r.width)}" height="${round(r.height)}"`;
const pair = (a: string, b: string) => a + "\0" + b;
export const kernKey = pair;
type Character = { text: string; n: number; shape: GlyphShape };
export function titleLayout(
  clip: Clip,
  width: number,
  height: number,
  font: TitleAtlas,
) {
  const style = { ...titleDefaults, ...textStyle(clip) };
  const letters = characters(clip.text),
    size = Math.max(1, (height * style.size) / 100),
    scale = size / 1000;
  const advance = (v: Character, previous: string) =>
    v.shape.advance * scale +
    (previous
      ? (font.kern[pair(previous, v.text)] ?? 0) * scale + style.tracking * size
      : 0);
  const safeW = 0.92 * width,
    box = style.layoutMode === "box";
  const limit = box
    ? width * style.boxWidth
    : clip.layoutMode === undefined
      ? safeW
      : Infinity;
  const lines: Character[][] = [];
  let line: Character[] = [],
    lineWidth = 0;
  const measure = (row: Character[]) =>
    row.reduce((sum, v, i) => sum + advance(v, row[i - 1]?.text ?? ""), 0);
  for (let n = 0; n < letters.length; n++) {
    let text = letters[n];
    if (text === "\n") {
      lines.push(line);
      line = [];
      lineWidth = 0;
      continue;
    }
    if (text === "\t") text = " ";
    const shape = font.glyphs[text] ?? font.glyphs["�"];
    if (!shape) continue;
    const glyph = { text, shape, n },
      delta = advance(glyph, line.at(-1)?.text ?? "");
    if (line.length && lineWidth + delta > limit) {
      let br = line.length - 1;
      while (br >= 0 && !/^\s+$/.test(line[br].text)) br--;
      if (br > 0) {
        lines.push(line.slice(0, br));
        line = line.slice(br + 1);
      } else {
        lines.push(line);
        line = [];
      }
      while (line.length && /^\s+$/.test(line[0].text)) line.shift();
      lineWidth = measure(line);
      if (
        line.length &&
        lineWidth + advance(glyph, line.at(-1)!.text) > limit
      ) {
        lines.push(line);
        line = [];
        lineWidth = 0;
      }
      if (!line.length && /^\s+$/.test(text)) continue;
    }
    lineWidth += advance(glyph, line.at(-1)?.text ?? "");
    line.push(glyph);
  }
  lines.push(line);
  const rowWidths = lines.map(measure),
    natural = Math.max(0, ...rowWidths),
    lineStep = size * style.leading;
  const emHeight = (font.ascent - font.descent) * scale;
  const blockH = emHeight + Math.max(0, lines.length - 1) * lineStep;
  const w = box ? width * style.boxWidth : natural,
    h = box ? height * style.boxHeight : blockH;
  const margin = (dimension: number, span: number) =>
    Math.max(0, Math.min(0.04 * dimension, (dimension - span) / 2));
  const mx = margin(width, w),
    my = margin(height, h);
  const rect = {
    x: mx + ((width - 2 * mx - w) * (style.panX + 1)) / 2,
    y: my + ((height - 2 * my - h) * (style.panY + 1)) / 2,
    width: w,
    height: h,
  };
  const align = style.align === "left" ? 0 : style.align === "right" ? 1 : 0.5;
  const yStart =
    rect.y +
    (box
      ? (h - blockH) *
        (style.verticalAlign === "top"
          ? 0
          : style.verticalAlign === "bottom"
            ? 1
            : 0.5)
      : 0) +
    font.ascent * scale;
  const from = Math.floor(letters.length * style.writeStart),
    to = Math.floor(letters.length * style.writeEnd + 1e-8);
  const defs = new Map<string, string>(),
    uses: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const row = lines[i],
      baseline = yStart + i * lineStep;
    let x = rect.x + (w - rowWidths[i]) * align,
      previous = "";
    for (const g of row) {
      if (previous)
        x +=
          (font.kern[pair(previous, g.text)] ?? 0) * scale +
          style.tracking * size;
      if (g.n >= from && g.n < to && g.shape.path) {
        let id = defs.get(g.text);
        if (!id) {
          id = "g" + defs.size;
          defs.set(g.text, id);
        }
        uses.push(
          `<use xlink:href="#${id}" transform="translate(${round(x)} ${round(baseline)}) scale(${round(scale)})"/>`,
        );
      }
      x += g.shape.advance * scale;
      previous = g.text;
    }
  }
  const paths = Array.from(
    defs,
    ([g, id]) =>
      `<path id="${id}" d="${font.glyphs[g]?.path ?? font.glyphs["�"].path}"/>`,
  ).join("");
  const unit = height / 100,
    sw = style.outlineEnabled ? (2 * style.outlineWidth * unit) / scale : 0;
  const stroke = sw
    ? `stroke-width="${round(sw)}" stroke-linejoin="round" stroke-linecap="round"`
    : "";
  const pad = style.panelPadding * unit,
    panel = {
      x: rect.x - pad,
      y: rect.y - pad,
      width: w + pad * 2,
      height: h + pad * 2,
    };
  const bg = style.panelEnabled
    ? `<rect ${attrs(panel)} rx="${round(style.panelRadius * unit)}" fill="${style.panelColor}" opacity="${style.panelOpacity}"/>`
    : "";
  const use = (a: string) => `<use xlink:href="#letters" ${a}/>`;
  const blur =
    style.shadowEnabled && style.shadowBlur > 0 ? style.shadowBlur * unit : 0;
  const shadow = style.shadowEnabled
    ? use(
        `fill="${style.shadowColor}" stroke="${sw ? style.shadowColor : "none"}" ${stroke} opacity="${style.shadowOpacity}" transform="translate(${round(style.shadowX * unit)} ${round(style.shadowY * unit)})" ${blur ? 'filter="url(#soft)"' : ""}`,
      )
    : "";
  const outline =
    style.outlineEnabled && sw
      ? use(
          `fill="none" stroke="${style.outlineColor}" ${stroke} opacity="${style.outlineOpacity}"`,
        )
      : "";
  const fill = style.fillEnabled
    ? use(`fill="${style.color}" opacity="${style.fillOpacity}"`)
    : "";
  const clipBox = box ? ' clip-path="url(#box)"' : "";
  const filter = blur
    ? `<filter id="soft" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${round(blur)}"/></filter>`
    : "";
  const geometry = `<defs>${paths}<g id="letters">${uses.join("")}</g><clipPath id="box"><rect ${attrs(rect)}/></clipPath>${filter}</defs>${bg}<g${clipBox}>${shadow}${outline}${fill}</g>`;
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${geometry}</svg>`,
    rect,
    lines: lines.map((row) => row.map((g) => g.text).join("")),
  };
}
