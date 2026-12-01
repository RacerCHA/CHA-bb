import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import * as opentype from "opentype.js";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { z } from "zod";
import type { Clip } from "./model.ts";
import { fonts } from "./typography.ts";
import { faces } from "./title-style.ts";
import {
  characters,
  kernKey,
  titleLayout,
  type TitleAtlas,
} from "./title-layout.ts";

const execute = promisify(execFile);
const fc =
  ["/opt/homebrew/bin/fc-match", "/usr/local/bin/fc-match"].find(existsSync) ??
  "fc-match";
const styles = {
  normal: "Regular",
  bold: "Bold",
  italic: "Italic",
  boldItalic: "Bold Italic",
} as const;
export const titleFontInput = z.strictObject({
  font: z.enum(fonts),
  face: z.enum(faces),
  text: z.string().max(800),
});
type FontInput = z.infer<typeof titleFontInput>;
const faceCache = new Map<string, Promise<opentype.Font>>();
async function loadFont(family: string, face: FontInput["face"]) {
  const key = family + ":" + face;
  let p = faceCache.get(key);
  if (!p) {
    p = (async () => {
      const { stdout } = await execute(
        fc,
        ["-f", "%{file}", family + ":style=" + styles[face]],
        { timeout: 8000 },
      );
      const bytes = await readFile(stdout.trim());
      return opentype.parse(
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
      );
    })();
    faceCache.set(key, p);
    void p.catch(() => faceCache.delete(key));
  }
  return p;
}
const common =
  Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("") +
  Array.from({ length: 96 }, (_, i) => String.fromCharCode(0x400 + i)).join(
    "",
  ) +
  "Ёё№–—«»…“”„‘’×°−•�";
const atlasCache = new Map<string, TitleAtlas>();
export async function titleFont(raw: unknown) {
  const input = titleFontInput.parse(raw),
    font = await loadFont(input.font, input.face);
  const alphabet = Array.from(
    new Set([...characters(common), ...characters(input.text)]),
  )
    .filter((g) => g !== "\n" && g !== "\t")
    .sort();
  const key = input.font + ":" + input.face + ":" + alphabet.join("\n"),
    cached = atlasCache.get(key);
  if (cached) return cached;
  const factor = 1000 / font.unitsPerEm;
  const atlas: TitleAtlas = {
    ascent: font.ascender * factor,
    descent: font.descender * factor,
    glyphs: Object.create(null),
    kern: Object.create(null),
  };
  const ids = new Map<string, opentype.Glyph>();
  for (const ch of alphabet) {
    atlas.glyphs[ch] = {
      path: font.getPath(ch, 0, 0, 1000).toPathData(2),
      advance: font.getAdvanceWidth(ch, 1000),
    };
    ids.set(ch, font.charToGlyph(ch));
  }
  for (const [a, ga] of ids)
    for (const [b, gb] of ids) {
      const k = font.getKerningValue(ga, gb);
      if (k) atlas.kern[kernKey(a, b)] = k * factor;
    }
  if (atlasCache.size >= 24) atlasCache.delete(atlasCache.keys().next().value!);
  atlasCache.set(key, atlas);
  return atlas;
}
let sourceRoot: (() => Promise<string | undefined>) | undefined;
export function setTitleRoot(fn: () => Promise<string | undefined>) {
  sourceRoot = fn;
}
let initialized: Promise<void> | undefined;
async function wasm() {
  if (!initialized) {
    const run = async () => {
      const spec = "@resvg/resvg-wasm/index_bg.wasm";
      let file: string;
      try {
        file = createRequire(import.meta.url).resolve(spec);
      } catch {
        const root = await sourceRoot?.();
        if (!root) throw Error("Не найден модуль растеризации титров resvg");
        file = createRequire(join(root, "package.json")).resolve(spec);
      }
      await initWasm(await readFile(file));
    };
    initialized = run().catch((e) => {
      initialized = undefined;
      throw e;
    });
  }
  return initialized;
}
export async function drawTitle(
  c: Clip,
  width: number,
  height: number,
  atlas?: TitleAtlas,
) {
  atlas ??= await titleFont({
    font: c.font ?? "Arial",
    face: c.face ?? "normal",
    text: c.text,
  });
  const { svg } = titleLayout(c, width, height, atlas);
  await wasm();
  const doc = new Resvg(svg, { font: { fontBuffers: [] } });
  try {
    const img = doc.render();
    try {
      return Buffer.from(img.asPng());
    } finally {
      img.free();
    }
  } finally {
    doc.free();
  }
}
export async function saveTitle(
  c: Clip,
  width: number,
  height: number,
  file: string,
) {
  await writeFile(file, await drawTitle(c, width, height));
}
