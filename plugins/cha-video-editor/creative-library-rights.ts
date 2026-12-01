import refData from "./assets/openmotion-library/external-resources.json" with { type: "json" };
import { createHash } from "node:crypto";
import path from "node:path";
export type ExternalResource = {
  path: string;
  kind: string;
  author: string;
  license: string;
  terms: string;
  url: string;
  sha256: string;
  bytes?: number;
  replacement?: string;
};
export const externalResources: ExternalResource[] = refData;
const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const byHash = new Map(externalResources.map((v) => [v.sha256, v]));
const runtimeName =
  /(?:^|\/)(?:gsap(?:-core)?|tween(?:max|lite)|timeline(?:max|lite))(?:[.-][0-9.]+)?(?:\.min)?\.(?:m?js|cjs)$/i;
const signature =
  /\/\*!?\s*\*?\s*GSAP\s+\d+\.\d+(?:\.\d+)?\b[\s\S]{0,550}?Copyright[^\n]{0,80}(?:GreenSock|Webflow)/i;
export const sha256Bytes = hash;
const terms = "https://gsap.com/community/standard-license/";

export function resourcePolicy(
  file: string,
  sha256?: string,
  url?: string,
  b?: Buffer,
  remoteReference = false,
): ExternalResource | undefined {
  const known = sha256 && byHash.get(sha256);
  if (known) return { ...known, path: file, url: url ?? known.url };
  const mark =
    /(?:^|[/_.-])(?:original-soundtrack|reference-audio|source-video|brand-mark|hyperframes-logo|figma-logo|openmotion-logo)(?:[./_-]|$)/i;
  const body = b?.subarray(0, 6400).toString("utf8") ?? "";
  const gsap = runtimeName.test(file) || signature.test(body);
  if (
    !gsap &&
    !(
      remoteReference &&
      (mark.test(file) ||
        /\.(?:avif|webp|png|jpe?g|m4a|wav|mp3|mp4|mov|webm|ogg|gif|hdr)$/i.test(
          file,
        ))
    )
  )
    return;
  const upstream = url ?? (gsap ? "https://gsap.com/" : "");
  return {
    path: file,
    kind: gsap ? "runtime" : "reference",
    author: gsap
      ? "GreenSock / Webflow"
      : "Original asset owner · identified by the publisher",
    license: gsap
      ? "GSAP Standard No Charge License"
      : "Reference media; independent redistribution permission is not documented",
    terms: gsap ? terms : (url ?? upstream),
    url: upstream,
    sha256: sha256 ?? (b ? hash(b) : ""),
    bytes: b?.length,
  };
}
export function externalScripts(source: string) {
  return source.replace(
    /(<script\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
    (tag, prefix: string, quote: string, src: string) =>
      runtimeName.test(src.split(/[?#]/)[0])
        ? prefix + quote + "/cha-runtime/gsap.js" + quote
        : tag,
  );
}
export const rightsFilename = "EXTERNAL-RESOURCES.json";
const poster =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"><defs><linearGradient id="d" x2="1" y2="1"><stop stop-color="#11202d"/><stop offset="1" stop-color="#3a6571"/></linearGradient></defs><rect width="1280" height="720" fill="url(#d)"/><path d="M0 525Q300 420 620 491T1280 380V720H0Z" fill="#193544"/></svg>';
const mark =
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><rect x="11" y="11" width="78" height="78" rx="15" fill="#568692"/><circle cx="50" cy="50" r="17" fill="#f1f5f3"/></svg>';
function silence() {
  const b = Buffer.alloc(44 + 1600);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(16000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(b.length - 44, 40);
  return b;
}
export function substitute(file: string, r: ExternalResource) {
  if (r.kind === "runtime") return { target: "/cha-runtime/gsap.js" };
  if (/\.svg$/i.test(file))
    return {
      target: file + ".cha.svg",
      bytes: Buffer.from(/(?:mark|logo|cursor)/i.test(file) ? mark : poster),
    };
  if (/\.(?:png|jpe?g|webp|avif|gif)$/i.test(file))
    return {
      target: file + ".cha.png",
      bytes: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAACAAAAASCAIAAAC1qksFAAAATklEQVR4nGNUsfdnoCVgoqnpDKMWEAFGLRh4C1hoYeiHN8+pbMEHJBPRAAstDCXTgg/EmUiaBR/IMhSfBZSbiMUCqhvKgASYaGo6PTIaAANHFvwurbWAAAAAAElFTkSuQmCC",
        "base64",
      ),
    };
  if (/\.(?:wav|mp3|m4a|aac|ogg)$/i.test(file))
    return { target: file + ".cha.wav", bytes: silence() };
  return { target: "" };
}
export function normalizeComposition(
  files: Record<string, string>,
  external: ExternalResource[],
  embedded: Record<string, string>,
) {
  const onDisk = external.filter(
    (r) =>
      !r.path.startsWith("template-library/filmstrips/") &&
      !/^(?:poster|cover)\./i.test(r.path),
  );
  for (const r of onDisk) {
    const replacement = substitute(r.path, r);
    r.replacement = replacement.target || "external original";
    if (replacement.bytes && replacement.target)
      embedded[replacement.target] = replacement.bytes.toString("base64");
  }
  for (const [file, src] of Object.entries(files)) {
    if (!/\.(?:html?|css|js|mjs)$/i.test(file)) continue;
    let out = externalScripts(src);
    for (const r of onDisk) {
      if (
        r.kind === "runtime" ||
        !r.replacement ||
        r.replacement === "external original"
      )
        continue;
      const paths = new Set([
        r.path,
        path.posix.relative(path.posix.dirname(file), r.path),
      ]);
      for (const key of [...paths].sort((a, b) => b.length - a.length)) {
        if (!key) continue;
        const dest = key + r.replacement.slice(r.path.length);
        out = out.replace(
          new RegExp(
            key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?!\\.cha\\.)",
            "g",
          ),
          () => dest,
        );
      }
    }
    files[file] = out;
  }
  if (external.length)
    files[rightsFilename] = JSON.stringify(
      {
        policy:
          "External originals are referenced by SHA-256. The local visual and silent audio replacements are original CHA assets. To use GSAP, supply a licensed runtime to CHA_GSAP_RUNTIME on the render host; for standalone HTML mount it at /cha-runtime/gsap.js.",
        resources: external,
      },
      null,
      2,
    );
}
export function assertPortableBytes(file: string, b: Buffer) {
  const forbidden = resourcePolicy(file, hash(b), undefined, b);
  if (forbidden)
    throw Error(
      "Для передачи вынесите внешний ресурс " +
        file +
        " в " +
        rightsFilename +
        ". SHA-256 " +
        forbidden.sha256 +
        " · " +
        forbidden.terms,
    );
  if (!/\.(?:html?|js|mjs|ts|css|json|svg)$/i.test(file)) return;
  const s = b.toString("utf8");
  if (signature.test(s))
    throw Error(
      "В " +
        file +
        " встроен GSAP. Укажите /cha-runtime/gsap.js и внешний runtime",
    );
  if (
    /\.json$/i.test(file) &&
    (s.includes('"hyperframes"') || s.includes('"embedded"'))
  ) {
    let obj: unknown;
    try {
      obj = JSON.parse(s);
    } catch {
      return;
    }
    function inspect(v: unknown) {
      if (!v || typeof v !== "object") return;
      if (Array.isArray(v)) {
        v.forEach(inspect);
        return;
      }
      const o = v as Record<string, unknown>;
      if (o.format === "hyperframes" || (o.embedded && o.files)) {
        for (const [name, b64] of Object.entries(
          (o.embedded ?? {}) as Record<string, unknown>,
        ))
          if (typeof b64 === "string")
            assertPortableBytes(name, Buffer.from(b64, "base64"));
        for (const [name, raw] of Object.entries(
          (o.files ?? {}) as Record<string, unknown>,
        ))
          if (typeof raw === "string" && !name.endsWith(".json"))
            assertPortableBytes(name, Buffer.from(raw));
      }
      Object.values(o).forEach(inspect);
    }
    inspect(obj);
  }
}

/** Convert a legacy Motion source without altering the owner's stored document. */
export function externalizeMotion(doc: {
  files: Record<string, string>;
  embedded?: Record<string, string>;
  history?: unknown;
  conflict?: unknown;
}) {
  const refs: ExternalResource[] = [],
    embedded = { ...doc.embedded };
  for (const [name, base64] of Object.entries(embedded)) {
    const b = Buffer.from(base64, "base64"),
      r = resourcePolicy(name, hash(b), undefined, b);
    if (r) {
      refs.push(r);
      delete embedded[name];
    }
  }
  for (const [name, text] of Object.entries(doc.files)) {
    const b = Buffer.from(text),
      r = resourcePolicy(name, hash(b), undefined, b);
    if (r) {
      refs.push(r);
      delete doc.files[name];
    }
  }
  if (refs.length) {
    normalizeComposition(doc.files, refs, embedded);
    doc.embedded = embedded;
    delete doc.history;
    delete doc.conflict;
  }
  return refs;
}
