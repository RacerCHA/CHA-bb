import {
  assertPortableBytes,
  externalizeMotion,
  externalScripts,
  resourcePolicy,
  rightsFilename,
  substitute,
  type ExternalResource,
} from "./creative-library-rights.ts";
import JSZip from "jszip";
import { z } from "zod";
import { digest } from "./creative-library-catalog.ts";
import type { MotionPackage } from "./creative-library-model.ts";

const maxArchive = 16 * 1024 * 1024,
  maxContent = 40 * 1024 * 1024;
export const packageName = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60) || "motion-study";
const filePath = z
  .string()
  .min(1)
  .max(760)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\:#?%\s\x00-\x1f]+$/)
  .refine((v) => !v.includes("//") && !v.endsWith("/"));
const version = z
  .string()
  .regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[A-Za-z0-9.-]+)?$/);
const role = z.enum([
  "motion",
  "design",
  "skill",
  "inputs",
  "source",
  "asset",
  "material",
  "script",
  "preset",
  "reference",
  "preview",
  "evidence",
  "license",
  "documentation",
  "dependency",
]);
const manifestSchema = z.strictObject({
  $schema: z.string().optional(),
  specVersion: z.literal("0.2"),
  name: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
  version,
  description: z.string().min(1).max(1024),
  license: z.string().min(1),
  licenseFile: filePath,
  motion: filePath,
  design: z.strictObject({
    path: filePath,
    format: z.enum(["design-md", "markdown"]),
    specVersion: z.string().optional(),
  }),
  skill: filePath.optional(),
  inputs: filePath.optional(),
  extends: z.array(filePath).max(48).optional(),
  tags: z.array(z.string().max(160)).max(96).optional(),
  dependencies: z
    .array(
      z.strictObject({
        name: z.string(),
        kind: z.enum(["tool", "library", "motion-package"]),
        version,
        source: z
          .string()
          .url()
          .regex(/^https:\/\//),
        path: filePath.optional(),
      }),
    )
    .max(128)
    .optional(),
  files: z
    .array(
      z.strictObject({
        path: filePath,
        role,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        license: z.string().optional(),
        source: z.string().url().optional(),
      }),
    )
    .min(3)
    .max(1800),
  extensions: z
    .record(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/), z.unknown())
    .optional(),
});
export type PackageManifest = z.infer<typeof manifestSchema>;
export const extKey = "org.cha.video";
export async function readPackage(buf: Buffer, materializeExternal = false) {
  if (buf.length > maxArchive || buf.length < 22)
    throw Error("ZIP Motion Package должен быть не больше 16 МиБ");
  const zip = await JSZip.loadAsync(buf);
  const contents = new Map<string, Buffer>();
  let total = 0;
  const entries = Object.values(zip.files);
  if (entries.length > 2000) throw Error("Слишком много файлов в пакете");
  for (const e of entries) {
    if (e.dir) continue;
    const key = filePath.parse(e.name);
    if (e.unsafeOriginalName && e.unsafeOriginalName !== key)
      throw Error("Непереносимый путь в пакете");
    const parts: Buffer[] = [];
    await new Promise<void>((done, fail) => {
      const reader = (
        e as JSZip.JSZipObject & {
          internalStream(
            type: "uint8array",
          ): JSZip.JSZipStreamHelper<Uint8Array>;
        }
      ).internalStream("uint8array");
      reader
        .on("data", (raw) => {
          const b = Buffer.from(raw);
          total += b.length;
          if (total > maxContent) {
            reader.pause();
            fail(Error("Распакованный пакет превышает 40 МиБ"));
            return;
          }
          parts.push(b);
        })
        .on("error", fail)
        .on("end", done)
        .resume();
    });
    contents.set(key, Buffer.concat(parts));
  }
  const manifest = manifestSchema.parse(
    JSON.parse(contents.get("motion-package.json")?.toString() ?? "null"),
  );
  const names = new Map<string, string>([
      ["motion-package.json", "motion-package.json"],
    ]),
    rows = new Map<string, string>();
  for (const e of manifest.files) {
    const pieces = e.path.split("/");
    for (let i = 1; i <= pieces.length; i++) {
      const prefix = pieces.slice(0, i).join("/"),
        key = prefix.normalize("NFC").toLowerCase();
      const prior = names.get(key);
      if (prior && (prior !== prefix || i === pieces.length))
        throw Error("Дублирующийся путь " + e.path);
      names.set(key, prefix);
    }
    const b = contents.get(e.path);
    if (!b || digest(b) !== e.sha256)
      throw Error("Контрольная сумма SHA-256 не совпала: " + e.path);
    rows.set(e.path, e.role);
  }
  if (contents.size !== rows.size + 1)
    throw Error("ZIP содержит незаявленные файлы");
  const requireFile = (n: string, k?: string) => {
    if (!rows.has(n) || (k && rows.get(n) !== k))
      throw Error("Неверная ссылка в пакете: " + n);
  };
  requireFile(manifest.motion, "motion");
  requireFile(manifest.design.path, "design");
  requireFile(manifest.licenseFile, "license");
  if (manifest.skill) requireFile(manifest.skill, "skill");
  if (manifest.inputs) requireFile(manifest.inputs, "inputs");
  for (const f of manifest.extends ?? []) requireFile(f, "reference");
  for (const dep of manifest.dependencies ?? []) {
    if (dep.kind === "motion-package" && !dep.path)
      throw Error("Не указан источник зависимости");
    if (dep.path) requireFile(dep.path);
  }
  if (manifest.design.format === "design-md" && !manifest.design.specVersion)
    throw Error("Не указана версия DESIGN.md");
  if (!materializeExternal)
    for (const [name, bytes] of contents) assertPortableBytes(name, bytes);
  return { manifest, contents };
}
export async function zipFiles(files: Map<string, Buffer>) {
  const zip = new JSZip();
  let total = 0;
  for (const [k, b] of [...files].sort(([a], [c]) => a.localeCompare(c))) {
    filePath.parse(k);
    total += b.length;
    if (total > maxContent) throw Error("Исходники превышают 40 МиБ");
    zip.file(k, b, { createFolders: false, date: new Date(2000, 0, 1) });
  }
  const result = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  if (result.length > maxArchive) throw Error("ZIP превышает 16 МиБ");
  return result;
}
export async function imported(
  buf: Buffer,
  origin: string,
  parent?: string,
): Promise<MotionPackage> {
  const { manifest: m, contents } = await readPackage(buf, true);
  const refs: ExternalResource[] = [],
    renames = new Map<string, string>();
  const candidates = [...m.files];
  for (const f of candidates) {
    const b = contents.get(f.path)!,
      r = resourcePolicy(f.path, f.sha256, f.source, b);
    if (!r) continue;
    const { target, bytes } = substitute(f.path, r);
    refs.push({ ...r, replacement: target || "external original" });
    renames.set(f.path, target);
    contents.delete(f.path);
    m.files = m.files.filter((v) => v.path !== f.path);
    if (target && bytes) {
      contents.set(target, bytes);
      m.files.push({
        path: target,
        role: f.role,
        sha256: digest(bytes),
        license: "Apache-2.0",
      });
    }
  }
  for (const f of m.files) {
    const b = contents.get(f.path)!;
    if (!/\.(?:json|html?|m?js|css)$/i.test(f.path)) continue;
    let text = b.toString();
    if (/\.json$/i.test(f.path) && text.includes('"hyperframes"')) {
      let v: unknown;
      try {
        v = JSON.parse(text);
      } catch {}
      const before = refs.length;
      const visit = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          node.forEach(visit);
          return;
        }
        const o = node as Record<string, unknown>;
        if (
          o.format === "hyperframes" &&
          o.files &&
          typeof o.files === "object"
        )
          refs.push(
            ...externalizeMotion(o as Parameters<typeof externalizeMotion>[0]),
          );
        else Object.values(o).forEach(visit);
      };
      visit(v);
      if (refs.length > before) text = JSON.stringify(v);
    }
    if (refs.length && /\.html?$/i.test(f.path)) text = externalScripts(text);
    for (const [from, to] of renames)
      if (to && to !== "/cha-runtime/gsap.js") text = text.split(from).join(to);
    if (text !== b.toString()) {
      const changed = Buffer.from(text);
      f.sha256 = digest(changed);
      contents.set(f.path, changed);
    }
  }
  if (refs.length) {
    const ext = m.extensions?.[extKey] as
      | { media?: Record<string, { file: string; name: string }> }
      | undefined;
    for (const asset of Object.values(ext?.media ?? {})) {
      const replaced = renames.get(asset.file);
      if (replaced) {
        asset.file = replaced;
        asset.name = replaced.split("/").at(-1)!;
      }
    }
    const name = contents.has(rightsFilename)
      ? "CHA-EXTERNAL-RESOURCES.json"
      : rightsFilename;
    const bytes = Buffer.from(
      JSON.stringify(
        { originalPackageSha256: digest(buf), resources: refs },
        null,
        2,
      ),
    );
    contents.set(name, bytes);
    m.files.push({ path: name, role: "reference", sha256: digest(bytes) });
    contents.set(
      "motion-package.json",
      Buffer.from(JSON.stringify(m, null, 2)),
    );
    buf = await zipFiles(contents);
  }
  for (const [name, b] of contents) assertPortableBytes(name, b);

  return {
    id: m.name + "@" + m.version,
    name: m.name,
    version: m.version,
    digest: digest(buf),
    archive: buf.toString("base64"),
    origin,
    parent,
  };
}
export async function createPackage(
  meta: {
    name: string;
    version: string;
    description: string;
    license: string;
    origin: string;
  },
  parts: Map<string, { b: Buffer; role: z.infer<typeof role> }>,
  extension: Record<string, unknown>,
  parent?: MotionPackage,
) {
  const files = new Map([...parts].map(([k, v]) => [k, v.b]));
  const m: PackageManifest = {
    specVersion: "0.2",
    name: packageName(meta.name),
    version: meta.version,
    description: meta.description.slice(0, 1024),
    license: meta.license,
    licenseFile: "LICENSE",
    motion: "MOTION.md",
    design: { path: "DESIGN.md", format: "markdown" },
    files: [...parts].map(([path, v]) => ({
      path,
      role: v.role,
      sha256: digest(v.b),
    })),
    extensions: { [extKey]: extension },
  };
  if (parent) {
    m.extensions![extKey] = {
      ...extension,
      parent: { id: parent.id, sha256: parent.digest, origin: parent.origin },
    };
    m.extends = ["parents/MOTION.md"];
    m.dependencies = [
      {
        kind: "motion-package",
        name: parent.name,
        version: parent.version,
        path: "parents/motion-package.json",
        source: /^https:\/\//.test(parent.origin)
          ? parent.origin
          : "https://github.com/nexu-io/openmotion/tree/05a28737dc8e12da3909219b81eda812c99a112e/packages/motion-package",
      },
    ];
  }
  files.set("motion-package.json", Buffer.from(JSON.stringify(m, null, 2)));
  return imported(await zipFiles(files), meta.origin, parent?.id);
}
