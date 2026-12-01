import type { ExternalResource } from "./creative-library-rights.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { gunzipSync, inflateSync } from "node:zlib";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Brand } from "./creative-library-model.ts";

export const digest = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
export type CatalogItem = {
  id: string;
  group: string;
  name: string;
  description: string;
  mode: string;
  version: string;
  origin: string;
  tags: string[];
  files: string[];
  notices: string[];
  external?: ExternalResource[];
  shared?: Record<string, string>;
  entry?: string;
  guide?: string;
  previewSource?: string;
  poster?: string;
  posterUrl?: string;
  guideUrl?: string;
  reference?: string;
  preview?: string;
  colors?: string[];
  filmstrips?: { file: string; templateId: string }[];
  remote?: {
    path?: string;
    name?: string;
    url: string;
    sha256?: string;
    size?: number;
    type?: string;
  }[];
  fontLicense?: { url: string; sha256: string };
  brand?: {
    name: string;
    style: Brand["style"];
    colors: unknown[];
    typography: unknown[];
    spacing: unknown[];
    components: unknown[];
    gradients: unknown[];
  };
  licenseName?: string;
  width?: number;
  height?: number;
};
type CatalogIndex = {
  revision: string;
  items: CatalogItem[];
  files: Record<string, string>;
  blobs: Record<string, [number, number, number] | string>;
};
export async function creativeRoot(bb: BbPluginApi) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const roots = [here, path.dirname(here), process.cwd()];
  for (const dir of roots) {
    try {
      await fs.access(
        path.join(dir, "assets/openmotion-library/index.json.gz"),
      );
      return dir;
    } catch {}
  }
  const meta = await bb.sdk.plugins.getSource({ pluginId: bb.pluginId });
  if (typeof meta.resolved === "string" && meta.resolved.startsWith("path:"))
    return meta.resolved.slice(5);
  throw Error("Каталог OpenMotion отсутствует в установленном плагине");
}
export async function openCatalog(bb: BbPluginApi) {
  const root = await creativeRoot(bb),
    dir = path.join(root, "assets/openmotion-library");
  const index: CatalogIndex = JSON.parse(
    gunzipSync(await fs.readFile(path.join(dir, "index.json.gz"))).toString(),
  );

  async function bytes(file: string) {
    const hash = index.files[file],
      entry = hash && index.blobs[hash];
    if (!entry) throw Error("Файл отсутствует в каталоге");
    let buf: Buffer;
    if (typeof entry === "string")
      buf = await fs.readFile(path.resolve(dir, entry));
    else {
      const [offset, count, size] = entry;
      const stream = await fs.open(path.join(dir, "sources.bin"), "r");
      try {
        const packed = Buffer.allocUnsafe(count);
        let n = 0;
        while (n < count) {
          const result = await stream.read(packed, n, count - n, offset + n);
          if (!result.bytesRead) throw Error("Файл каталога оборван");
          n += result.bytesRead;
        }
        buf = inflateSync(packed, { maxOutputLength: Math.max(1, size) });
      } finally {
        await stream.close();
      }
    }
    if (digest(buf) !== hash)
      throw Error("Контрольная сумма файла каталога не совпала: " + file);
    return buf;
  }
  return catalogWith(root, index, bytes);
}
export function catalogWith(
  root: string,
  index: CatalogIndex,
  bytes: (file: string) => Promise<Buffer>,
) {
  const items = new Map(index.items.map((v) => [v.id, v]));
  const get = (id: string, version?: string) => {
    const v = items.get(id);
    if (!v || (version && v.version !== version))
      throw Error("Запрошенная версия отсутствует в каталоге");
    return v;
  };
  function brief(v: CatalogItem) {
    return {
      id: v.id,
      group: v.group,
      name: v.name,
      description: v.description.slice(0, 360),
      mode: v.mode,
      version: v.version,
      tags: v.tags,
      origin: v.origin,
      colors: v.colors,
      poster: v.poster,
      filmstrips: v.filmstrips,
      posterUrl: v.posterUrl,
      license: v.licenseName,
    };
  }
  function search(
    query: string,
    group?: string,
    mode?: string,
    collection?: string,
    similar?: CatalogItem,
  ) {
    const synonyms: Record<string, string[]> = {
      бренд: ["brand"],
      титр: ["title", "caption"],
      шрифт: ["font"],
      музыка: ["music", "sound"],
      игра: ["game"],
      логотип: ["logo"],
      запуск: ["launch"],
      авто: ["car", "race", "racing"],
      компонент: ["component"],
    };
    const tokens = query
      .normalize("NFKC")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => [t, ...(synonyms[t] ?? [])]);
    const by = (v: CatalogItem) =>
      [v.id, v.name, v.description, ...v.tags]
        .join(" ")
        .normalize("NFKC")
        .toLowerCase();
    const selected = collection?.replace(/^collection:/, "");
    return index.items
      .flatMap((v) => {
        if (
          (group && v.group !== group) ||
          (mode && v.mode !== mode) ||
          similar?.id === v.id
        )
          return [];
        const hay = by(v);
        if (selected) {
          const match =
            selected === "builtin"
              ? v.group === "builtin"
              : selected === "top-100-brands"
                ? v.group === "brand"
                : selected === "ai-technology"
                  ? /\bai\b|intelligence/i.test(hay)
                  : selected === "short-form"
                    ? /vertical|short.?form|shorts|9:16/i.test(hay)
                    : selected === "ads"
                      ? /promo|commercial|\bads?\b/i.test(hay)
                      : selected === "purposes" || selected === "industries"
                        ? v.group === "motion"
                        : hay.includes(
                            selected
                              .replace(/^(purpose|industry):/, "")
                              .replaceAll("-", " "),
                          );
          if (!match) return [];
        }
        if (!tokens.every((choices) => choices.some((k) => hay.includes(k))))
          return [];
        const score =
          tokens.reduce(
            (n, ts) =>
              n +
              Math.max(
                ...ts.map((t) =>
                  v.name.toLowerCase().includes(t)
                    ? 5
                    : v.tags.join(" ").toLowerCase().includes(t)
                      ? 2
                      : 1,
                ),
              ),
            0,
          ) +
          (similar
            ? v.tags.filter((x) => similar.tags.includes(x)).length * 3 +
              Number(v.group === similar.group)
            : 0);
        return [{ v, score }];
      })
      .sort(
        (a, b) => b.score - a.score || a.v.name.localeCompare(b.v.name, "ru"),
      )
      .map((x) => brief(x.v));
  }
  return { root, index, bytes, get, brief, search };
}
