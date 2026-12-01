import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Brand } from "./creative-library-model.ts";

function publicAddress(address: string) {
  if (isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return (
      a > 0 &&
      a < 224 &&
      ![10, 127].includes(a) &&
      !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) &&
      !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 198 && [18, 19, 51].includes(b)) &&
      !(a === 203 && b === 0 && c === 113)
    );
  }
  return (
    isIP(address) === 6 &&
    /^[23][0-9a-f]{3}:/i.test(address) &&
    !/^2001:(?:0:|db8:|10:|20:|2:)/i.test(address) &&
    !/^2002:/i.test(address)
  );
}
export async function publicResource(
  raw: string,
  signal: AbortSignal,
  limit: number,
  redirects = 0,
): Promise<{ body: Buffer; url: string; type: string }> {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    redirects > 3
  )
    throw Error("Нужен публичный адрес HTTPS");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw Error("Адрес не принадлежит публичной сети");
  const res = await new Promise<import("node:http").IncomingMessage>(
    (resolve, reject) => {
      const req = https.get(
        url,
        {
          agent: false,
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
          headers: {
            "User-Agent": "CHA-Video-Editor/0.5 Brand Library",
            "Accept-Encoding": "identity",
          },
          lookup: (_h, opts, done) => {
            const first = addresses.find((v) => v.family === 4) ?? addresses[0];
            if (opts.all)
              (done as unknown as (error: null, all: typeof addresses) => void)(
                null,
                [first],
              );
            else done(null, first.address, first.family);
          },
        },
        resolve,
      );
      req.on("error", reject);
    },
  );
  if (
    res.statusCode &&
    [301, 302, 303, 307, 308].includes(res.statusCode) &&
    res.headers.location
  ) {
    res.destroy();
    return publicResource(
      new URL(res.headers.location, url).href,
      signal,
      limit,
      redirects + 1,
    );
  }
  if (res.statusCode !== 200) {
    res.destroy();
    throw Error("Сайт вернул HTTP " + res.statusCode);
  }
  const parts: Buffer[] = [];
  let size = 0;
  for await (const bytes of res) {
    size += bytes.length;
    if (size > limit) {
      res.destroy();
      throw Error("Файл превышает лимит скачивания");
    }
    parts.push(bytes);
  }
  return {
    body: Buffer.concat(parts),
    url: url.href,
    type: String(res.headers["content-type"] ?? ""),
  };
}
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export const defaultStyle: Brand["style"] = {
  background: "#161a22",
  foreground: "#ffffff",
  primary: "#ff802e",
  onPrimary: "#17191c",
  surface: "#31343b",
  headingFont: "Arial",
  bodyFont: "Arial",
  radius: "12px",
  gradient: "none",
};
export function makeBrand(id: string, name: string): Brand {
  return {
    id,
    name,
    version: 1,
    style: { ...defaultStyle },
    palette: Object.values(defaultStyle).filter((c) => c.startsWith("#")),
    hierarchy: [],
    spacing: [],
    materials: [],
    components: [],
    rules: [],
    sources: [],
  };
}
function attribute(tag: string, key: string) {
  return tag
    .match(new RegExp("\\b" + key + "\\s*=\\s*[\"']([^\"']+)[\"']", "i"))?.[1]
    ?.replaceAll("&amp;", "&");
}
export async function extractBrand(
  url: string,
  name: string,
  id: string,
  signal: AbortSignal,
) {
  const source = await publicResource(url, signal, 3 * 1024 * 1024);
  const html = source.body.toString("utf8"),
    kit = makeBrand(id, name);
  const css = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(
    (m) => m[1],
  );
  const tags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of tags
    .filter((x) => attribute(x, "rel")?.includes("stylesheet"))
    .slice(0, 4)) {
    const href = attribute(tag, "href");
    if (!href) continue;
    try {
      const remote = await publicResource(
        new URL(href, source.url).href,
        signal,
        1024 * 1024,
      );
      css.push(remote.body.toString());
      kit.sources.push({ label: "CSS", url: remote.url });
    } catch (e) {
      signal.throwIfAborted();
    }
  }
  const cssText = css.join("\n") + "\n" + html;
  const colors = new Map<string, number>();
  for (const v of cssText.matchAll(/#[a-f\d]{6}\b|#[a-f\d]{3}\b/gi)) {
    const c = (
      v[0].length === 4
        ? "#" + [...v[0].slice(1)].map((x) => x + x).join("")
        : v[0]
    ).toLowerCase();
    colors.set(c, (colors.get(c) ?? 0) + 1);
  }
  const list = [...colors]
    .sort((a, b) => b[1] - a[1])
    .map((v) => v[0])
    .slice(0, 32);
  const dark = (c: string) =>
    parseInt(c.slice(1, 3), 16) * 0.299 +
    parseInt(c.slice(3, 5), 16) * 0.587 +
    parseInt(c.slice(5), 16) * 0.114;
  if (list.length) {
    const sorted = list.slice().sort((a, b) => dark(a) - dark(b));
    kit.palette = list;
    kit.style.background = list[0];
    kit.style.foreground = dark(list[0]) > 128 ? sorted[0] : sorted.at(-1)!;
    kit.style.primary =
      list.find((c) => {
        const rgb = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
        return Math.max(...rgb) - Math.min(...rgb) > 55;
      }) ??
      list[1] ??
      list[0];
    kit.style.onPrimary = dark(kit.style.primary) > 155 ? "#121212" : "#ffffff";
    kit.style.surface = list[1] ?? list[0];
  }
  const fonts = [
    ...new Set(
      [...cssText.matchAll(/font-family\s*:\s*([^;}{]{1,130})/gi)]
        .map((m) => m[1].replace(/["']/g, "").trim())
        .filter((v) => !v.includes("var(")),
    ),
  ];
  if (fonts[0]) kit.style.bodyFont = fonts[0];
  kit.style.headingFont = fonts[1] ?? kit.style.bodyFont;
  kit.spacing = [
    ...new Set(
      [
        ...cssText.matchAll(/(?:padding|gap)\s*:\s*([\d.]+(?:px|rem|em))/gi),
      ].map((m) => m[1]),
    ),
  ].slice(0, 20);
  kit.hierarchy = [
    ...new Set(
      [...cssText.matchAll(/font-size\s*:\s*([\d.]+(?:px|rem|em))/gi)].map(
        (m) => m[1],
      ),
    ),
  ].slice(0, 30);
  const logo = [...(html.match(/<img\b[^>]*>/gi) ?? [])].find((s) =>
    /logo/i.test(s),
  );
  const logoUrl =
    (logo && attribute(logo, "src")) ??
    attribute(
      tags.find((t) => /icon/i.test(attribute(t, "rel") ?? "")) ?? "",
      "href",
    );
  if (logoUrl) {
    try {
      const addr = new URL(logoUrl, source.url);
      if (addr.protocol === "https:")
        kit.materials.push({
          name: "Логотип сайта",
          url: addr.href,
          description:
            "Источник изображения. Права принадлежат владельцу сайта.",
        });
    } catch {}
  }
  kit.sources.unshift({
    label: "Сайт",
    url: source.url,
    license: "Права на айдентику принадлежат владельцу сайта",
  });
  kit.rules.push(
    "Роли палитры определены по CSS сайта, проверьте их перед публикацией.",
  );
  return kit;
}
export function brandTokens(b: Brand) {
  const safeFont = (s: string) => s.replace(/[^\p{L}\p{N} ,_-]/gu, "");
  return {
    "--brand-background": b.style.background,
    "--brand-foreground": b.style.foreground,
    "--brand-accent": b.style.primary,
    "--brand-surface": b.style.surface,
    "--brand-heading": safeFont(b.style.headingFont),
    "--brand-body": safeFont(b.style.bodyFont),
    ...Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        "--brand-swatch-" + i,
        b.palette[i] ?? b.style.surface,
      ]),
    ),
  };
}
export function studyLabels(b: Brand) {
  return {
    "identity-name": b.name,
    "font-pair": b.style.headingFont + " · " + b.style.bodyFont,
  };
}
export function brandStudyHTML(brand: Brand, w: number, h: number) {
  const st = brand.style;
  const safeFont = (s: string) => s.replace(/[^\p{L}\p{N} ,_-]/gu, "");
  const css = `:root{--brand-background:${st.background};--brand-foreground:${st.foreground};--brand-accent:${st.primary};--brand-surface:${st.surface};--brand-heading:${safeFont(st.headingFont)};--brand-body:${safeFont(st.bodyFont)}}*{box-sizing:border-box}body{margin:0;background:var(--brand-background);color:var(--brand-foreground);font-family:var(--brand-body)}main{color:var(--brand-foreground);font-family:var(--brand-body);position:relative;width:${w}px;height:${h}px;overflow:hidden}section{position:absolute;inset:0;padding:${Math.round(h * 0.09)}px;display:flex;flex-direction:column;justify-content:center;background:var(--brand-background)}h1{font:700 ${Math.round(h * 0.16)}px/1 var(--brand-heading);margin:0;letter-spacing:-.045em}p{font-size:${Math.round(h * 0.055)}px;margin:0 0 .9em}.rule{background:var(--brand-accent);width:18%;height:${Math.max(3, Math.round(h * 0.014))}px;margin-top:1em}.swatches{display:flex;gap:${Math.round(h * 0.014)}px}.swatches i{width:${Math.round(h * 0.22)}px;height:${Math.round(h * 0.29)}px;border-radius:6px}small{font-size:${Math.round(h * 0.04)}px}`;
  const radius = /^[\d.]+(?:px|rem|%)$/.test(st.radius) ? st.radius : "0px";
  const gradient = /^(?:linear|radial)-gradient\([#a-z0-9., ()%+-]+\)$/i.test(
    st.gradient,
  )
    ? st.gradient
    : "none";
  const logo = brand.logo
    ? '<img id="brand-logo" src="brand-logo.png" alt="" style="position:absolute;right:7%;top:9%;width:19%;height:15%;object-fit:contain">'
    : "";
  const section = (id: string, start: number, content: string) =>
    `<section id="${id}" data-start="${start}" data-duration="4">${content}</section>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}.swatches i{border-radius:${radius}}#brand-title{background-image:${gradient}}</style></head><body><main id="study" data-composition-id="brand-study" data-width="${w}" data-height="${h}" data-duration="12">${section("brand-title", 0, `<p id="identity-kicker">01 / Идентичность</p><h1 id="identity-name">${escape(brand.name)}</h1>${logo}<div class="rule" id="identity-rule"></div>`)}${section("brand-colors", 4, `<p id="palette-title">02 / Палитра</p><div class="swatches" id="palette">${Array.from({ length: 5 }, (_, i) => `<i id="swatch-${i}" style="background:var(--brand-swatch-${i},${brand.palette[i] ?? st.surface})"></i>`).join("")}</div>`)}${section("brand-type", 8, `<p id="type-title">03 / Типографика</p><h1 id="specimen">Аа Бб 0123</h1><small id="font-pair">${escape(st.headingFont)} · ${escape(st.bodyFont)}</small>`)}</main></body></html>`;
}
