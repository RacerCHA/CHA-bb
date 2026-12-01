import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { probe } from "./engine.ts";
import {
  elements,
  attribute,
  resolvePath,
  visibleTemplate,
} from "./motion-source.ts";
import type { MotionDocument } from "./motion-schema.ts";
import type { Media } from "./model.ts";
import { resolveMotionStarts } from "./motion-start.ts";
export async function timedMotionFiles(
  doc: MotionDocument,
  media: readonly Media[],
  source: (id: string) => string,
  signal: AbortSignal,
): Promise<MotionDocument> {
  const files = { ...doc.files },
    lengths = new Map<string, number>();
  let dir = "";
  try {
    for (const [file, raw] of Object.entries(files)) {
      if (
        !/\.html?$/i.test(file) ||
        !/data-start\s*=\s*["']?\s*[a-zA-Z_]/i.test(raw)
      )
        continue;
      const html = visibleTemplate(raw);
      for (const el of elements(html)) {
        if (
          !["video", "audio"].includes(el.tagName) ||
          attribute(el, "data-duration") ||
          attribute(el, "data-end")
        )
          continue;
        const child = el.childNodes.find(
          (n) => "tagName" in n && n.tagName === "source",
        );
        const s =
          attribute(el, "src") ||
          (child && "attrs" in child && attribute(child, "src"));
        if (!s) continue;
        let p: string;
        try {
          p = resolvePath(file, s);
        } catch {
          continue;
        }
        if (lengths.has(p)) continue;
        const id = doc.assets[p],
          m = media.find((m) => m.id === id);
        if (m) {
          lengths.set(p, m.seconds);
          continue;
        }
        if (!id && !doc.embedded?.[p]) continue;
        if (!dir) dir = await mkdtemp(join(tmpdir(), "cha-motion-metadata-"));
        const path = id ? source(id) : join(dir, "asset-" + lengths.size);
        if (!id) await writeFile(path, Buffer.from(doc.embedded![p], "base64"));
        const meta = await probe(path, p, signal);
        lengths.set(p, meta.seconds);
      }
      files[file] = resolveMotionStarts(html, (s) => {
        try {
          return lengths.get(resolvePath(file, s));
        } catch {
          return undefined;
        }
      });
    }
    return { ...doc, files };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
