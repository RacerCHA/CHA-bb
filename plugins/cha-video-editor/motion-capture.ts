import {runtimeBytes,runtimeInfo} from "./motion-runtime.ts";
import { parseRateLane, sourceTimeAt } from "@hyperframes/core/speed-ramp";
import { timedMotionFiles } from "./motion-natural-time.ts";
import { getHyperframeRuntimeScript } from "@hyperframes/core/runtime-script";
import { resolveMotionStarts } from "./motion-start.ts";
import {
  attribute,
  elements,
  escaped,
  resolvePath,
  visibleTemplate,
} from "./motion-source.ts";
import { motionAudioPlan } from "./motion-audio.ts";
import { renderMotionSound } from "./motion-audio-render.ts";
import {
  bootClockJS,
  bootSourceJS,
  seekSceneJS,
} from "./motion-browser-runtime.ts";
import { createHash } from "node:crypto";
import { readFile, stat, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { extname } from "node:path";
import { launchOfflineBrowser } from "./motion-browser.ts";
import type { Frame } from "puppeteer-core";
import type { Clip, Project } from "./model.ts";
import type { MotionDocument, MotionKey } from "./motion-schema.ts";
import { rateString } from "./timebase.ts";
import { audioBinary } from "./engine.ts";

type Resource = { mime: string; data: Buffer };
const origin = "https://composition.invalid/";
const mimes: Record<string, string> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  svg: "image/svg+xml",
  cube: "text/plain",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  json: "application/json",
};
const mime = (name: string) =>
  mimes[extname(name).slice(1).toLowerCase()] ?? "application/octet-stream";
const csp =
  "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self' data:; frame-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-ancestors 'self'";
export type MotionBox = {
  file: string;
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  left: number;
  top: number;
  locked: boolean;
  offsetX: number;
  offsetY: number;
  keys: MotionKey[];
};
export type MotionFrame = {
  width: number;
  height: number;
  layers: MotionBox[];
  png: string;
};
async function assets(doc: MotionDocument, source: (id: string) => string) {
  const files = new Map<string, Resource>();
  let bytes = 0;
  for (const [p, id] of Object.entries(doc.assets)) {
    const file = source(id),
      size = (await stat(file)).size;
    if ((bytes += size) > 160 * 1024 ** 2)
      throw Error("Пакет Motion превышает 160 МБ привязанных материалов");
    files.set(p, { mime: mime(p), data: await readFile(file) });
  }
  for (const [p, b64] of Object.entries(doc.embedded ?? {}))
    files.set(p, { mime: mime(p), data: Buffer.from(b64, "base64") });
  for (const [p, s] of Object.entries(doc.files))
    files.set(p, { mime: mime(p), data: Buffer.from(s) });
  const runtime = await runtimeBytes();
  if (runtime && !files.has("cha-runtime/gsap.js"))
    files.set("cha-runtime/gsap.js", {
      mime: "text/javascript",
      data: runtime,
    });
  return files;
}
async function withCapture<T>(
  doc: MotionDocument,
  source: (id: string) => string,
  fps: number,
  signal: AbortSignal,
  fn: (a: {
    seek: (f: number) => Promise<void>;
    png: () => Promise<Buffer>;
    boxes: () => Promise<MotionBox[]>;
  }) => Promise<T>,
) {
  const resources = await assets(doc, source);
  const graded = Object.entries(doc.files).some(
    ([f, s]) => /\.html?$/i.test(f) && /data-color-grading\s*=/.test(s),
  );
  const rateLanes = Object.values(doc.files).some(
    (s) => s.includes("data-automation") && s.includes("rate"),
  );
  if (graded)
    resources.set("cha-runtime/hf-grade.js", {
      mime: "text/javascript",
      data: Buffer.from(getHyperframeRuntimeScript()),
    });
  // Nested template documents inherit the package's declared head dependencies.
  const headDependencies = elements(doc.files[doc.entry])
    .filter(
      (e) =>
        e.parentNode &&
        "tagName" in e.parentNode &&
        e.parentNode.tagName === "head",
    )
    .flatMap((e) => {
      const script = e.tagName === "script",
        style = e.tagName === "link" && attribute(e, "rel") === "stylesheet";
      if (!script && !style) return [];
      const ref = attribute(e, script ? "src" : "href");
      if (!ref) return [];
      let key: string;
      try {
        key = resolvePath(doc.entry, ref);
      } catch {
        return [];
      }
      if (!resources.has(key)) return [];
      const url = "/" + escaped(key);
      return [
        script
          ? '<script src="' + url + '"></script>'
          : '<link rel="stylesheet" href="' + url + '">',
      ];
    })
    .join("");

  signal.throwIfAborted();
  const { browser, close } = await launchOfflineBrowser({
    signal,
    width: doc.width,
    height: doc.height,
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({
      width: doc.width,
      height: doc.height,
      deviceScaleFactor: 1,
    });
    await page.setRequestInterception(true);
    const errors: string[] = [];
    page.on("pageerror", (e) => {
      if (errors.length < 3) errors.push(String(e).slice(0, 360));
    });
    let first = true;
    page.on("request", async (req) => {
      try {
        const u = new URL(req.url()),
          file = decodeURIComponent(u.pathname.slice(1));
        let r = resources.get(file);
        if (!r && u.origin === new URL(origin).origin) {
          const parentUrl = req.frame()?.url();
          if (parentUrl?.startsWith(origin)) {
            const folder = new URL(".", parentUrl).pathname.slice(1);
            if (folder && file.startsWith(folder))
              r = resources.get(file.slice(folder.length));
          }
        }
        if (
          u.origin !== new URL(origin).origin ||
          !r ||
          req.method() !== "GET" ||
          (req.isNavigationRequest() &&
            req.frame() === page.mainFrame() &&
            (!first || file !== doc.entry))
        ) {
          await req.abort();
          return;
        }
        if (req.isNavigationRequest() && req.frame() === page.mainFrame())
          first = false;
        let data = r.data;
        if (r.mime === "text/html") {
          const head =
            '<meta charset="utf-8"><script>(' +
            bootClockJS +
            ')()</script><meta name="referrer" content="no-referrer"><style>html,body{margin:0;background-color:transparent}[data-cha-inactive],[data-hidden]{visibility:hidden!important}body{overflow:hidden}</style>';
          const grade =
            graded && data.includes(Buffer.from("data-color-grading"));
          const body =
            "<script>(" +
            bootSourceJS +
            ")()</script>" +
            (grade ? '<script src="/cha-runtime/hf-grade.js"></script>' : "");
          const raw = resolveMotionStarts(visibleTemplate(data.toString())),
            nested = file !== doc.entry;
          const shared = nested ? headDependencies : "";
          const runtime =
            resources.has("cha-runtime/gsap.js") &&
            !/src=['"][^'"]*gsap[^'"]*\.js/i.test(raw + shared)
              ? '<script src="/cha-runtime/gsap.js"></script>'
              : "";
          const prefix = head + shared + runtime;
          data = Buffer.from(
            (/<head(?:\s[^>]*)?>/i.test(raw)
              ? raw.replace(/<head(?:\s[^>]*)?>/i, (m) => m + prefix)
              : raw.replace(/^(\s*(?:<!doctype[^>]*>\s*)?(?:<html(?:\s[^>]*)?>)?)/i, (m) => m + "<head>" + prefix + "</head>")
            ).replace(/<\/body\s*>/i, (m) => body + m) +
              (raw.match(/<\/body\s*>/i) ? "" : body),
          );
        }
        const range = req.headers().range?.match(/^bytes=(\d+)-(\d*)$/),
          headers: Record<string, string> = {
            "content-security-policy": graded
              ? csp.replace("connect-src 'none'", "connect-src 'self'")
              : csp,
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "accept-ranges": "bytes",
            "permissions-policy":
              "camera=(), microphone=(), geolocation=(), display-capture=(), usb=()",
          };
        let status = 200;
        if (range) {
          const length = data.length,
            a = Number(range[1]),
            b = range[2] ? Math.min(length - 1, Number(range[2])) : length - 1;
          if (a > b) {
            await req.respond({ status: 416 });
            return;
          }
          data = data.subarray(a, b + 1);
          headers["content-range"] = "bytes " + a + "-" + b + "/" + length;
          status = 206;
        }
        const contentType = /^(text\/|application\/json$|image\/svg\+xml$)/.test(r.mime)
          ? r.mime + "; charset=utf-8"
          : r.mime;
        await req.respond({ status, headers, contentType, body: data });
      } catch {
        await req.abort().catch(() => {});
      }
    });
    await page.goto(origin + doc.entry, { waitUntil: "load", timeout: 45000 });
    const seek = async (frame: number) => {
      const local = new Map<Frame, number>();
      for (const fr of page.frames()) {
        if (!fr.url().startsWith(origin)) continue;
        let time = frame / fps;
        const parent = fr.parentFrame();
        if (parent) {
          const el = await fr.frameElement();
          time = await el!.evaluate(
            (e: Element, t: number) => {
              let time = t;
              const chain: HTMLElement[] = [];
              for (let a = e.parentElement; a; a = a.parentElement)
                chain.push(a);
              for (const a of chain.reverse())
                time =
                  (time - Number(a.dataset.start ?? 0)) *
                    Number(a.dataset.playbackRate ?? 1) +
                  Number(a.dataset.mediaStart ?? a.dataset.playbackStart ?? 0);
              return Math.max(0, time);
            },
            local.get(parent) ?? time,
          );
          await el?.dispose();
        }
        local.set(fr, time);
        const rateTimes: Record<string, number> = {};
        if (rateLanes) {
          const rows = await fr.evaluate(
            (time: number) =>
              Array.from(
                document.querySelectorAll<HTMLElement>(
                  "video[data-automation],audio[data-automation]",
                ),
              ).map((el, i) => {
                let t = time;
                const chain: HTMLElement[] = [];
                for (let p = el.parentElement; p; p = p.parentElement)
                  chain.push(p);
                for (const a of chain.reverse())
                  t =
                    (t - Number(a.dataset.start ?? 0)) *
                      Number(a.dataset.playbackRate ?? 1) +
                    Number(
                      a.dataset.mediaStart ?? a.dataset.playbackStart ?? 0,
                    );
                el.dataset.chaRateIndex = String(i);
                return {
                  index: i,
                  raw: el.dataset.automation,
                  t: Math.max(0, t - Number(el.dataset.start ?? 0)),
                  offset: Number(
                    el.dataset.mediaStart ?? el.dataset.playbackStart ?? 0,
                  ),
                };
              }),
            time,
          );
          for (const row of rows) {
            const lane = parseRateLane(row.raw);
            if (lane)
              rateTimes[row.index] = row.offset + sourceTimeAt(lane, row.t);
          }
        }
        await fr.evaluate(
          "(" +
            seekSceneJS +
            ")(" +
            JSON.stringify(time) +
            "," +
            JSON.stringify(fps) +
            "," +
            JSON.stringify(rateTimes) +
            ")",
        );
      }
      if (errors.length) throw Error("Ошибка JavaScript Motion: " + errors[0]);
    };
    const boxes = async () => {
      const result: MotionBox[] = [];
      for (const fr of page.frames()) {
        if (!fr.url().startsWith(origin)) continue;
        const file = decodeURIComponent(new URL(fr.url()).pathname.slice(1));
        let x = 0,
          y = 0;
        if (fr.parentFrame()) {
          const handle = await fr.frameElement(),
            bounds = await handle?.boundingBox();
          await handle?.dispose();
          if (!bounds) continue;
          x = bounds.x;
          y = bounds.y;
        }
        const b = await fr.evaluate(() =>
          Array.from(
            document.querySelectorAll<HTMLElement>("[id],[data-hf-id]"),
          )
            .filter(
              (el) =>
                !["SCRIPT", "STYLE", "LINK"].includes(el.tagName) &&
                !el.id.startsWith("__hf_") &&
                !!el.offsetWidth &&
                getComputedStyle(el).visibility !== "hidden",
            )
            .slice(0, 1500)
            .map((el) => {
              const r = el.getBoundingClientRect(),
                css = getComputedStyle(el);
              return {
                id: el.dataset.hfId || el.id,
                x: r.x,
                y: r.y,
                w: r.width,
                h: r.height,
                left: parseFloat(css.left) || 0,
                top: parseFloat(css.top) || 0,
                locked: !!el.closest("[data-timeline-locked]"),
                offsetX: parseFloat(css.translate) || 0,
                offsetY: parseFloat(css.translate.split(" ")[1]) || 0,
                keys: (JSON.parse(el.dataset.chaKeys ?? "[]") as MotionKey[])
                  .filter((k) => [k.x, k.y, k.frame].every(Number.isFinite))
                  .slice(0, 256),
              };
            }),
        );
        result.push(...b.map((v) => ({ ...v, file, x: v.x + x, y: v.y + y })));
      }
      return result;
    };
    return await fn({
      seek,
      png: async () =>
        Buffer.from(
          await page.screenshot({
            type: "png",
            omitBackground: true,
            captureBeyondViewport: false,
          }),
        ),
      boxes,
    });
  } finally {
    await close();
  }
}
const frameCache = new Map<string, MotionFrame>();
let frameCacheBytes = 0;
export async function motionFrame(
  project: Project,
  clip: Clip,
  source: (id: string) => string,
  frame: number,
  signal: AbortSignal,
): Promise<MotionFrame> {
  const doc = clip.motion;
  if (
    !doc ||
    !Number.isInteger(frame) ||
    frame < 0 ||
    frame >= doc.durationFrames
  )
    throw Error("Кадр вне Motion");
  const life = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
  const key = createHash("sha256")
      .update(
        JSON.stringify([
          project.id,
          project.revision,
          project.timeline.fps,
          (await runtimeInfo()).sha256,
          doc,
          frame,
        ]),
      )
      .digest("hex"),
    cached = frameCache.get(key);
  if (cached) return cached;
  const value = await withCapture(
    await timedMotionFiles(doc, project.media ?? [], source, life),
    source,
    project.timeline.fps,
    life,
    async (c) => {
      await c.seek(frame);
      return {
        width: doc.width,
        height: doc.height,
        layers: await c.boxes(),
        png: (await c.png()).toString("base64"),
      };
    },
  );
  if (!frameCache.has(key)) {
    frameCache.set(key, value);
    frameCacheBytes += value.png.length;
  }
  while (frameCacheBytes > 24 * 1024 * 1024 || frameCache.size > 24) {
    const first = frameCache.entries().next().value;
    if (!first) break;
    frameCacheBytes -= first[1].png.length;
    frameCache.delete(first[0]);
  }
  return value;
}
export async function renderMotion(
  project: Project,
  clip: Clip,
  source: (id: string) => string,
  out: string,
  signal: AbortSignal,
) {
  const life = AbortSignal.any([signal, AbortSignal.timeout(60 * 60 * 1000)]);
  const doc = await timedMotionFiles(
    clip.motion!,
    project.media ?? [],
    source,
    life,
  );
  const sound = motionAudioPlan(doc, project.timeline.fps, project.media),
    picture = sound.length ? out + ".picture.mov" : out;
  try {
    await withCapture(doc, source, project.timeline.fps, life, async (c) => {
      const enc = spawn(
        audioBinary(),
        [
          "-v",
          "error",
          "-nostdin",
          "-f",
          "image2pipe",
          "-framerate",
          rateString(project.timeline),
          "-c:v",
          "png",
          "-i",
          "pipe:0",
          "-an",
          "-vf",
          "scale=out_color_matrix=bt709:out_range=tv,format=yuva444p10le",
          "-c:v",
          "prores_ks",
          "-profile:v",
          "4",
          "-threads:v",
          "3",
          "-color_range",
          "tv",
          "-colorspace",
          "bt709",
          "-color_primaries",
          "bt709",
          "-color_trc",
          "iec61966-2-1",
          "-movflags",
          "+write_colr",
          "-y",
          picture,
        ],
        { signal: life, stdio: ["pipe", "ignore", "pipe"] },
      );
      let error = "";
      enc.stderr.on("data", (s) => {
        error = (error + s).slice(-2500);
      });
      enc.stdin.on("error", () => {});
      const done = new Promise<void>((yes, no) => {
        enc.once("error", no);
        enc.once("close", (n) =>
          n === 0
            ? yes()
            : no(Error(error || "Не удалось закодировать Motion")),
        );
      });
      const pump = async () => {
        for (let i = 0; i < doc.durationFrames; i++) {
          life.throwIfAborted();
          await c.seek(i);
          if (!enc.stdin.write(await c.png()))
            await once(enc.stdin, "drain", { signal: life });
        }
        enc.stdin.end();
        await done;
      };
      try {
        await Promise.race([pump(), done]);
      } finally {
        if (enc.exitCode === null) enc.kill("SIGKILL");
      }
    });
    if (sound.length)
      await renderMotionSound(project, doc, sound, source, picture, out, life);
  } finally {
    if (sound.length) await rm(picture, { force: true });
  }
}
