import { z } from "zod";
import { gzipSync, gunzipSync } from "node:zlib";
import { digest, type CatalogItem } from "./creative-library-catalog.ts";
import { publicResource } from "./creative-library-brand.ts";
export const officialFeed =
  "https://r.open-design.ai/resources/1500c9af-186b-457f-b74d-a58113f657d8/channels/default/main.json";
const url = z
    .string()
    .url()
    .regex(/^https:\/\//)
    .max(2500),
  file = z
    .string()
    .min(1)
    .max(500)
    .refine(
      (s) =>
        !s.startsWith("/") &&
        !s.includes("\\") &&
        !s.split("/").some((k) => k === ".." || k === "."),
    );
const card = z.object({
  id: z.string().regex(/^remote:[a-f0-9]{12}:[\w-]{1,140}$/),
  group: z.literal("remote-motion"),
  name: z.string().max(300),
  description: z.string().max(2300),
  version: z.string().max(150),
  origin: url,
  tags: z.array(z.string().max(400)).max(36),
  files: z.array(z.never()).max(0),
  notices: z.array(z.never()).max(0),
  mode: z.enum(["recipe", "remote-source"]),
  reference: url.optional(),
  posterUrl: url.optional(),
  guideUrl: url.optional(),
  remote: z
    .array(
      z.object({
        path: file,
        url,
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        size: z.number().int().nonnegative(),
      }),
    )
    .max(1200),
  width: z.number().int().positive().max(8192).optional(),
  height: z.number().int().positive().max(8192).optional(),
  licenseName: z.string(),
});
const rows = z.array(card).max(1000);
type Snapshot = { version: string; sha256: string; data: string };
const cache = new Map<string, CatalogItem[]>();
export function readRemote(s: Snapshot) {
  const packed = Buffer.from(s.data, "base64");
  const hash = digest(packed);
  if (hash !== s.sha256) throw Error("Каталог повреждён");
  const existing = cache.get(hash);
  if (existing) return existing;
  const items = rows.parse(
    JSON.parse(
      gunzipSync(packed, { maxOutputLength: 10 * 1024 * 1024 }).toString(),
    ),
  );
  if (cache.size >= 4) cache.delete(cache.keys().next().value!);
  cache.set(hash, items);
  return items;
}
export async function fetchRemote(signal: AbortSignal) {
  const raw = await publicResource(officialFeed, signal, 48 * 1024 * 1024),
    parsed = JSON.parse(raw.body.toString());
  const locale = parsed.content?.ru ?? parsed.content?.en;
  if (
    typeof parsed.version !== "string" ||
    !Array.isArray(locale?.templates) ||
    locale.templates.length > 1000
  )
    throw Error("Схема каталога OpenDesign изменилась");
  const id = digest(raw.body),
    cards = locale.templates.map((r: Record<string, any>) => {
      const safe = (v: unknown) =>
        typeof v === "string" && /^https:\/\//.test(v) ? v : undefined;
      const o = r.original ?? {},
        sources = (Array.isArray(r.files) ? r.files : [])
          .filter(
            (f: Record<string, unknown>) =>
              typeof f.path === "string" &&
              safe(f.url) &&
              typeof f.sha256 === "string" &&
              Number.isSafeInteger(f.bytes),
          )
          .map((f: Record<string, unknown>) => ({
            path: f.path,
            url: f.url,
            sha256: f.sha256,
            size: f.bytes,
          }));
      const ready = sources.some((f) => f.path === "index.html");
      return {
        id: "remote:" + id.slice(0, 12) + ":" + r.templateId,
        group: "remote-motion",
        name: String(o.templateName || r.templateId).slice(0, 300),
        description: String(o.summary || r.conversionNotes || "").slice(
          0,
          2300,
        ),
        version: parsed.version,
        origin: officialFeed,
        mode: ready ? "remote-source" : "recipe",
        tags: [
          r.brand,
          ...(r.industries ?? []),
          o.promotionalUseCases,
          o.styleDescription,
          o.attributionNickname,
        ]
          .filter((v): v is string => typeof v === "string" && !!v)
          .slice(0, 36)
          .map((v) => v.slice(0, 400)),
        reference: safe(r.previewUrl),
        posterUrl: safe(r.coverUrl),
        guideUrl: safe(r.motionDocumentUrl),
        files: [],
        notices: [],
        remote: sources,
        width: Number.isInteger(r.width) && r.width > 0 ? r.width : undefined,
        height:
          Number.isInteger(r.height) && r.height > 0 ? r.height : undefined,
        licenseName:
          "Ссылки опубликованы OpenDesign. Права на референсы, шрифты и бренды сохраняют владельцы.",
      };
    });
  const packed = gzipSync(JSON.stringify(rows.parse(cards)));
  if (packed.length > 2 * 1024 * 1024)
    throw Error("Сжатый индекс превышает 2 МиБ");
  return {
    version: parsed.version,
    sourceSha256: id,
    sha256: digest(packed),
    data: packed.toString("base64"),
    count: cards.length,
    origin: officialFeed,
  };
}
