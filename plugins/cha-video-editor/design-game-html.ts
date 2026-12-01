import { posix } from "node:path";
import { createRequire } from "node:module";
import { parse, serialize } from "parse5";
import type {
  StudioObject,
  StudioVersion,
  InteractiveWorkspace,
} from "./design-game.ts";
import { isStudioText, studioMime } from "./design-game.ts";
import type { Plugin } from "esbuild";

export type StudioFiles = Map<string, Buffer>;
export const decodeFiles = (
  w: InteractiveWorkspace,
  v: StudioVersion,
): StudioFiles =>
  new Map(
    Object.entries(v.files).map(([path, hash]) => {
      const b = w.blobs[hash];
      return [
        path,
        Buffer.from(b.content, b.encoding === "text" ? "utf8" : "base64"),
      ];
    }),
  );
const normalized = (base: string, ref: string) => {
  if (!ref || /^[a-z][\w+.-]*:|^\/\/|^#/i.test(ref)) return;
  let decoded;
  try {
    decoded = decodeURIComponent(ref.split(/[?#]/)[0]);
  } catch {
    return;
  }
  const p = posix.normalize(
    posix.join(
      ref.startsWith("/") ? "" : posix.dirname(base),
      decoded.replace(/^\/+/, ""),
    ),
  );
  return !p.startsWith("../") ? p : undefined;
};
const uri = (p: string, b: Buffer) =>
  "data:" + studioMime(p) + ";base64," + b.toString("base64");
const jsQuote = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");
function textNode(value: string, parentNode: any) {
  return { nodeName: "#text", value, parentNode };
}
function element(
  tag: string,
  attrs: Record<string, string>,
  body: string,
  parentNode: any,
) {
  const n: any = {
    nodeName: tag,
    tagName: tag,
    attrs: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    namespaceURI: "http://www.w3.org/1999/xhtml",
    childNodes: [],
    parentNode,
  };
  if (body) n.childNodes = [textNode(body, n)];
  return n;
}
function loadCss(
  files: StudioFiles,
  path: string,
  css: string,
  seen = new Set<string>(),
): string {
  if (seen.has(path)) return "";
  const next = new Set(seen).add(path);
  return css
    .replace(/@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?\s*;/gi, (_m, u) => {
      const p = normalized(path, u),
        f = p && files.get(p);
      return p && f ? loadCss(files, p, f.toString(), next) : "";
    })
    .replace(/url\(\s*(['"]?)([^)'"\s]+)\1\s*\)/gi, (m, _q, u) => {
      const path2 = normalized(path, u),
        f = path2 && files.get(path2);
      return path2 && f ? 'url("' + uri(path2, f) + '")' : m;
    });
}
export async function bundleModule(
  root: string,
  files: StudioFiles,
  path: string,
  contents: string,
  globalName?: string,
) {
  const esbuild = createRequire(root + "/package.json")(
    "esbuild",
  ) as typeof import("esbuild");
  const plugin: Plugin = {
    name: "owned-project-files",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        let p;
        if (args.kind === "entry-point") p = path;
        else if (args.path.startsWith(".") || args.path.startsWith("/"))
          p = normalized(args.importer, args.path);
        else if (args.path === "three") p = "vendor/three.module.min.js";
        if (!p || (!files.has(p) && p !== path))
          return {
            errors: [
              { text: "Модуль отсутствует в исходном пакете: " + args.path },
            ],
          };
        return { path: p, namespace: "studio" };
      });
      build.onLoad({ filter: /.*/, namespace: "studio" }, (args) => ({
        contents: args.path === path ? contents : files.get(args.path)!,
        loader: args.path.endsWith(".json")
          ? "json"
          : args.path.endsWith(".ts")
            ? "ts"
            : "js",
      }));
    },
  };
  const result = await esbuild.build({
    entryPoints: [path],
    format: "iife",
    globalName,
    bundle: true,
    write: false,
    logLevel: "silent",
    target: "es2022",
    plugins: [plugin],
    minify: false,
  });
  return result.outputFiles[0].text;
}
export const staticCsp =
  "default-src 'none'; script-src 'unsafe-inline' data: blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src data: blob:; worker-src blob: data:; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
export async function studioHtml(
  root: string,
  files: StudioFiles,
  entry: string,
) {
  const bytes = files.get(entry);
  if (!bytes) throw Error("Нет входного HTML");
  const doc: any = parse(bytes.toString()),
    html = doc.childNodes.find((n: any) => n.tagName === "html"),
    head = html.childNodes.find((n: any) => n.tagName === "head");
  let inline = 0;
  async function rewrite(n: any) {
    if (!n.childNodes) return;
    const children = [];
    for (const el of n.childNodes) {
      if (!el.tagName) {
        children.push(el);
        continue;
      }
      const tag = el.tagName,
        attrs = el.attrs as { name: string; value: string }[],
        attr = (key: string) => attrs.find((a) => a.name === key),
        value = (key: string) => attr(key)?.value;
      if (
        tag === "base" ||
        (tag === "meta" && value("http-equiv")) ||
        tag === "iframe" ||
        tag === "object" ||
        tag === "embed"
      )
        continue;
      if (tag === "script") {
        const type = value("type")?.toLowerCase(),
          source = value("src"),
          path = source
            ? normalized(entry, source)
            : entry.replace(/[^/]+$/, "__inline" + ++inline + ".js");
        if (type === "importmap") continue;
        if (
          !type ||
          /^(module|text\/javascript|application\/javascript)$/.test(type)
        ) {
          if (!path || (source && !files.has(path))) {
            continue;
          }
          let code = source
            ? files.get(path)!.toString()
            : el.childNodes.map((v: any) => v.value ?? "").join("");
          if (type === "module")
            code = await bundleModule(root, files, path, code);
          // Data scripts cannot close their enclosing HTML element. Modules keep DEFER semantics.
          el.attrs = [
            { name: "src", value: uri("source.js", Buffer.from(code)) },
            ...(type === "module" || attr("defer")
              ? [{ name: "defer", value: "" }]
              : []),
          ];
          el.childNodes = [];
        }
      } else if (tag === "link" && value("rel")?.includes("stylesheet")) {
        const path = normalized(entry, value("href") ?? "");
        if (path && files.has(path))
          children.push(
            element(
              "style",
              {},
              loadCss(files, path, files.get(path)!.toString()).replace(
                /<\/style/gi,
                "<\\/style",
              ),
              n,
            ),
          );
        continue;
      } else if (tag === "style")
        el.childNodes = [
          textNode(
            loadCss(
              files,
              entry,
              el.childNodes.map((v: any) => v.value ?? "").join(""),
            ),
            el,
          ),
        ];
      else {
        for (const a of attrs) {
          if (a.name === "style") a.value = loadCss(files, entry, a.value);
          if (["src", "poster", "href", "xlink:href"].includes(a.name)) {
            const p = normalized(entry, a.value);
            if (p && files.has(p) && tag !== "a")
              a.value = uri(p, files.get(p)!);
          }
          if (a.name === "srcset")
            a.value = a.value
              .split(",")
              .map((item) => {
                const [u, descriptor] = item.trim().split(/\s+/),
                  p = normalized(entry, u);
                return p && files.has(p)
                  ? uri(p, files.get(p)!) + (descriptor ? " " + descriptor : "")
                  : "";
              })
              .filter(Boolean)
              .join(", ");
        }
      }
      await rewrite(el);
      children.push(el);
    }
    n.childNodes = children;
  }
  await rewrite(html);
  const fileMap = Object.fromEntries(
    [...files]
      .filter(
        ([name]) => name !== entry && !/\.(js|mjs|html?|css)$/i.test(name),
      )
      .map(([p, b]) => [p, uri(p, b)]),
  );
  const bootstrap = `(()=>{const files=${jsQuote(fileMap)},entry=${jsQuote(entry)},BaseRequest=Request,nativeFetch=fetch.bind(window);function local(u){const raw=String(u);if(/^(data|blob):/i.test(raw))return raw;try{let p=decodeURIComponent(new URL(raw,'https://studio.invalid/'+entry).pathname).replace(/^\\/+/, '');return files[p]||Object.keys(files).find(k=>p.endsWith('/'+k))&&files[Object.keys(files).find(k=>p.endsWith('/'+k))];}catch{return undefined;}}window.fetch=(v,opts)=>{const target=local(v instanceof BaseRequest?v.url:v);return target?nativeFetch(target,opts):Promise.reject(Error('Файл отсутствует в автономном пакете'));};window.Request=class extends BaseRequest{constructor(v,opts){super(local(v instanceof BaseRequest?v.url:v)||'data:,',opts);}};document.addEventListener('click',e=>{let a=e.target.closest?.('a');if(a&&a.getAttribute('href')&&!a.getAttribute('href').startsWith('#'))e.preventDefault();},true);})();`;
  head.childNodes.unshift(
    element(
      "meta",
      { "http-equiv": "Content-Security-Policy", content: staticCsp },
      "",
      head,
    ),
    element("meta", { name: "referrer", content: "no-referrer" }, "", head),
    element("script", {}, bootstrap, head),
  );
  return serialize(doc);
}
