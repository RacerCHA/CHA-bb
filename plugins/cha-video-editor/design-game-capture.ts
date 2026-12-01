import { launchOfflineBrowser } from "./motion-browser.ts";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import type { Frame, Page, KeyInput } from "puppeteer-core";
import type { StudioFiles } from "./design-game-html.ts";
import { bundleModule } from "./design-game-html.ts";
import { z } from "zod";
import { audioBinary } from "./engine.ts";
export const testAction = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("wait"),
    ms: z.number().int().min(0).max(8000),
  }),
  z.strictObject({
    type: z.literal("key"),
    key: z.string().min(1).max(30),
    ms: z.number().int().min(0).max(5000).default(200),
  }),
  z.strictObject({
    type: z.literal("click"),
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
  }),
  z.strictObject({
    type: z.literal("input"),
    action: z.record(
      z.string().max(40),
      z.union([z.number(), z.string().max(80), z.boolean()]),
    ),
  }),
]);
export type TestAction = z.infer<typeof testAction>;
const keyRoute = z.strictObject({
  fromTick: z.number().int().min(0).max(10000),
  toTick: z.number().int().min(0).max(10000),
  action: z.record(
    z.string(),
    z.union([z.string().max(150), z.number(), z.boolean()]),
  ),
});
export const simScripts = z.union([
  z.enum(["idle", "reference"]),
  z.array(z.array(keyRoute).max(1600)).max(4),
]);
const safe = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const sleep = (ms: number, signal: AbortSignal) =>
  delay(ms, undefined, { signal });
async function withPage<T>(
  signal: AbortSignal,
  width: number,
  height: number,
  use: (p: Page) => Promise<T>,
) {
  const abort = AbortSignal.any([signal, AbortSignal.timeout(150000)]),
    host = await launchOfflineBrowser({ signal: abort, width, height });
  try {
    const p = await host.browser.newPage();
    p.setDefaultTimeout(10000);
    await p.setViewport({ width, height, deviceScaleFactor: 1 });
    await p.setRequestInterception(true);
    p.on("request", (r) => {
      void (
        /^(?:about:|data:|blob:)/.test(r.url()) ? r.continue() : r.abort()
      ).catch(() => {});
    });
    return await use(p);
  } finally {
    await host.close();
  }
}
export function roomsHtml(html: string, count: number) {
  const js =
    "addEventListener('message',e=>{const fs=[...document.querySelectorAll('iframe')],index=fs.findIndex(f=>f.contentWindow===e.source),p=e.data?.packet;if(index<0||e.data.type!=='cha-room-relay'||!p||!['start','input','state'].includes(p.type)||p.type==='state'&&index!==0)return;if(p.type!=='state')p.seat=index;for(const f of fs)f.contentWindow.postMessage({type:'cha-room-packet',packet:p},'*');});";
  return (
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#11151a}body{display:grid;grid-template-columns:repeat(' +
    Math.min(2, count) +
    ",minmax(0,1fr))}iframe{border:0;width:100%;height:100%;min-height:0}</style><script>" +
    js +
    "</script>" +
    Array.from(
      { length: count },
      (_, i) =>
        '<iframe title="Игрок ' +
        (i + 1) +
        '" name="cha-seat-' +
        i +
        "-" +
        count +
        '" sandbox="allow-scripts" srcdoc="' +
        safe(html) +
        '"></iframe>',
    ).join("")
  );
}
async function openPage(page: Page, html: string, count = 1) {
  await page.setContent(roomsHtml(html, count), { waitUntil: "load" });
  const frames = page
    .frames()
    .filter((f) => f !== page.mainFrame())
    .sort((a, b) => a.name().localeCompare(b.name()));
  await Promise.all(
    frames.map((f) =>
      f.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        );
      }),
    ),
  );
  return frames;
}
const crop = (page: Page) =>
  page.screenshot({ type: "png", captureBeyondViewport: false });
export async function designRender(
  root: string,
  html: string,
  format: "png" | "pdf" | "pptx",
  width: number,
  height: number,
  signal: AbortSignal,
) {
  return withPage(signal, width, height, async (p) => {
    const [f] = await openPage(p, html);
    if (format === "png") return Buffer.from(await crop(p));
    // All calculations happen in the isolated rendered document; notes accompany each raster slide.
    const slides = await f.evaluate(() => {
      const els = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".slide,[data-screen-label],.deck-slide,.ppt-slide,.slide-frame",
        ),
      );
      let notes: string[] = [];
      try {
        const val = JSON.parse(
          document.getElementById("speaker-notes")?.textContent ?? "[]",
        );
        notes = Array.isArray(val) ? val : (val.notes ?? []);
      } catch {}
      return els.map((el, i) => ({
        title:
          el.dataset.screenLabel ??
          el.querySelector("h1,h2")?.textContent ??
          String(i + 1),
        notes:
          notes[i] ?? el.querySelector(".notes,aside.notes")?.textContent ?? "",
      }));
    });
    if (slides.length > 160)
      throw Error("Для экспорта выберите до 160 слайдов");
    if (format === "pdf") {
      await p.setContent(html, { waitUntil: "load" });
      await p.evaluate(() => document.fonts.ready);
      const session = await p.createCDPSession();
      try {
        const result = await session.send("Page.printToPDF", {
          printBackground: true,
          preferCSSPageSize: true,
          paperWidth: 8.27,
          paperHeight: 11.69,
          transferMode: "ReturnAsBase64",
        });
        return Buffer.from(result.data, "base64");
      } finally {
        await session.detach();
      }
    }
    if (!slides.length) throw Error("Нет слайдов для PPTX");
    const Pptx = createRequire(root + "/package.json")("pptxgenjs"),
      deck = new Pptx();
    deck.defineLayout({
      name: "CHA",
      width: 10,
      height: (10 * height) / width,
    });
    deck.layout = "CHA";
    deck.author = "CHA-ve";
    deck.subject = "Растровые слайды с заметками";
    for (let i = 0; i < slides.length; i++) {
      await f.evaluate((index) => {
        const els = [
          ...document.querySelectorAll<HTMLElement>(
            ".slide,[data-screen-label],.deck-slide,.ppt-slide,.slide-frame",
          ),
        ];
        els.forEach((el, j) => {
          el.classList.toggle("active", j === index);
          el.style.setProperty(
            "display",
            j === index
              ? getComputedStyle(el).display === "none"
                ? "flex"
                : getComputedStyle(el).display
              : "none",
            "important",
          );
        });
      }, i);
      const png = Buffer.from(await crop(p)),
        slide = deck.addSlide();
      slide.addImage({
        data: "image/png;base64," + png.toString("base64"),
        x: 0,
        y: 0,
        w: 10,
        h: (10 * height) / width,
      });
      slide.addNotes(String(slides[i].notes));
    }
    return Buffer.from(await deck.write({ outputType: "nodebuffer" }));
  });
}
export async function simulateGame(
  root: string,
  files: StudioFiles,
  players: number,
  scripts: z.infer<typeof simScripts>,
  maxTicks: number,
  signal: AbortSignal,
) {
  const logic = files.get("logic.js");
  if (!logic) throw Error("Для симуляции нужен logic.js");
  const code = await bundleModule(
    root,
    files,
    "logic.js",
    logic.toString(),
    "GameRules",
  );
  return withPage(signal, 320, 200, async (p) => {
    await p.setContent("<!doctype html>");
    await p.addScriptTag({
      url:
        "data:text/javascript;base64," + Buffer.from(code).toString("base64"),
    });
    return await p.evaluate(
      ({ players, scripts, maxTicks }) => {
        const L = (window as any).GameRules;
        for (const fn of [
          "setup",
          "validateAction",
          "applyAction",
          "isGameOver",
          "viewFor",
        ])
          if (typeof L[fn] !== "function") throw Error("logic.js: нет " + fn);
        if (
          players > (L.meta?.maxPlayers ?? 1) ||
          players < (L.meta?.minPlayers ?? 1)
        )
          throw Error("Неподдерживаемое число игроков");
        const ids = Array.from(
          { length: players },
          (_, i) => "player-" + (i + 1),
        );
        let seed = 42;
        const ctx = {
          tick: 0,
          now: 0,
          random: () =>
            (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296,
        };
        let state = L.setup(ctx, ids),
          end = L.isGameOver(state, ctx);
        const timeline = [],
          routes = ids.map((_, i) =>
            scripts === "reference"
              ? (L.referenceRoute?.(i) ?? [])
              : scripts === "idle"
                ? []
                : (scripts[i] ?? []),
          );
        for (let tick = 1; tick <= maxTicks && !end.over; tick++) {
          ctx.tick = tick;
          ctx.now = (tick * 1000) / (L.meta?.tickRate ?? 30);
          for (const [i, id] of ids.entries())
            for (const a of routes[i])
              if (
                tick >= a.fromTick &&
                tick <= a.toTick &&
                L.validateAction(state, id, a.action, ctx)
              )
                state = L.applyAction(state, id, a.action, ctx) ?? state;
          state = L.applyAction(state, null, { type: "tick" }, ctx) ?? state;
          end = L.isGameOver(state, ctx);
          if (
            tick === 1 ||
            tick % Math.max(1, Math.ceil(maxTicks / 96)) === 0 ||
            end.over
          )
            timeline.push({
              tick,
              summary: L.summarize?.(state) ?? {
                phase: state.phase ?? state.result,
              },
            });
        }
        return {
          tick: ctx.tick,
          players,
          over: end.over,
          winners: end.winners,
          summary: L.summarize?.(state) ?? { phase: state.phase },
          timeline,
        };
      },
      { players, scripts, maxTicks },
    );
  });
}
async function start(frame: Frame) {
  await frame.evaluate(() => {
    const b = document.querySelector<HTMLElement>("#start");
    if (b && getComputedStyle(b).display !== "none") b.click();
  });
}
const snapshot = (f: Frame) =>
  f.evaluate(() => {
    const a = (window as any).__omGame,
      s = a?.getState?.(),
      stats = a?.getStats?.(),
      id = s?.selfId ?? s?.playerId,
      p = s?.players?.[id];
    return {
      hook: !!a,
      phase: s?.result ?? s?.phase,
      tick: stats?.tick ?? s?.tick ?? 0,
      player: id,
      x: p?.x,
      z: p?.z,
      count: Object.keys(s?.players ?? {}).length,
      overflow: document.documentElement.scrollWidth > innerWidth + 1,
      fps: stats?.fps ?? 0,
    };
  });
async function perform(
  p: Page,
  f: Frame,
  actions: TestAction[],
  signal: AbortSignal,
  singleClient: boolean,
) {
  for (const a of actions) {
    signal.throwIfAborted();
    if (a.type === "wait") await sleep(a.ms, signal);
    else if (a.type === "input")
      await f.evaluate(
        (v) => (window as any).__omGame?.sendAction?.(v),
        a.action,
      );
    else if (a.type === "click") {
      const handle = await f.frameElement();
      if (!handle) throw Error("Игровое окно закрыто");
      try {
        const box = await handle.boundingBox();
        if (!box) throw Error("Игровое окно скрыто");
        await p.mouse.click(box.x + a.x * box.width, box.y + a.y * box.height);
      } finally {
        await handle.dispose();
      }
    } else if (singleClient) {
      await f.evaluate(() => window.focus());
      const key = (a.key === " " ? "Space" : a.key) as KeyInput;
      await p.keyboard.down(key);
      try {
        await sleep(a.ms, signal);
      } finally {
        await p.keyboard.up(key);
      }
    } else {
      const code =
        a.key === " "
          ? "Space"
          : a.key.length === 1
            ? "Key" + a.key.toUpperCase()
            : a.key;
      await f.evaluate(
        (c) =>
          window.dispatchEvent(
            new KeyboardEvent("keydown", { key: c, code: c, bubbles: true }),
          ),
        code,
      );
      await sleep(a.ms, signal);
      await f.evaluate(
        (c) =>
          window.dispatchEvent(
            new KeyboardEvent("keyup", { key: c, code: c, bubbles: true }),
          ),
        code,
      );
    }
  }
}
export async function playtest(
  html: string,
  opts: {
    width: number;
    height: number;
    clients: number;
    durationMs: number;
    scripts: TestAction[][];
    movementThreshold: number;
    phase?: string;
  },
  signal: AbortSignal,
) {
  return withPage(
    signal,
    opts.width * Math.min(2, opts.clients),
    opts.height * Math.ceil(opts.clients / 2),
    async (p) => {
      const errors: string[] = [];
      p.on("pageerror", (e) => errors.push(String(e).slice(0, 400)));
      p.on("requestfailed", (r) => errors.push(r.url().slice(0, 250)));
      const frames = await openPage(p, html, opts.clients);
      await Promise.all(frames.map(start));
      await sleep(250, signal);
      const before = await Promise.all(frames.map(snapshot));
      await Promise.all([
        sleep(opts.durationMs, signal),
        ...frames.map((f, i) =>
          perform(
            p,
            f,
            opts.scripts[i] ?? [
              {
                type: "key",
                key: opts.clients > 1 ? "w" : "ArrowRight",
                ms: 320,
              },
            ],
            signal,
            opts.clients === 1,
          ),
        ),
      ]);
      const after = await Promise.all(frames.map(snapshot));
      const clients = after.map((v, i) => ({
        ...v,
        movement: Math.hypot(
          (v.x ?? 0) - (before[i].x ?? 0),
          (v.z ?? 0) - (before[i].z ?? 0),
        ),
      }));
      return {
        passed:
          !errors.length &&
          clients.length === opts.clients &&
          clients.every(
            (c) =>
              c.hook &&
              !c.overflow &&
              c.count === opts.clients &&
              c.movement >= opts.movementThreshold &&
              (!opts.phase || opts.phase === c.phase),
          ),
        clients,
        errors,
        screenshot: Buffer.from(await crop(p)),
      };
    },
  );
}
export async function captureTrailer(
  html: string,
  width: number,
  height: number,
  dir: string,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  await mkdir(dir, { recursive: true });
  const paths: string[] = [];
  return withPage(signal, width, height, async (p) => {
    for (let take = 0; take < 3; take++) {
      const [f] = await openPage(p, html);
      await start(f);
      const path = join(dir, "take-" + take + ".mp4"),
        ff = spawn(
          await audioBinary(),
          [
            "-v",
            "error",
            "-y",
            "-f",
            "image2pipe",
            "-framerate",
            "12",
            "-i",
            "pipe:0",
            "-t",
            "5",
            "-threads",
            "2",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            path,
          ],
          { stdio: ["pipe", "ignore", "pipe"] },
        );
      let error = "";
      ff.stderr.on("data", (c) => (error = (error + c).slice(-800)));
      ff.stdin.on("error", () => {});
      const done = new Promise<void>((r, j) => {
        ff.on("error", j);
        ff.on("close", (c) =>
          c === 0 ? r() : j(Error(error || "Трейлер не записан")),
        );
      });
      done.catch(() => {});
      try {
        const begin = performance.now();
        for (let frame = 0; frame < 60; frame++) {
          signal.throwIfAborted();
          const dx = Math.sin((frame + take * 24) * 0.17);
          await f.evaluate((x) => {
            const hook = (window as any).__omGame;
            hook?.sendAction?.({ type: "input", dx: x });
            hook?.sendAction?.({
              type: "move",
              dx: x,
              dz: 0.2,
              ax: 1,
              az: 0,
              fire: true,
              aimed: false,
            });
          }, dx);
          const shot = await crop(p);
          if (!ff.stdin.write(shot))
            await new Promise<void>((r, j) => {
              ff.stdin.once("drain", r);
              ff.stdin.once("error", j);
            });
          progress((take + frame / 60) / 3);
          await sleep(
            Math.max(0, begin + ((frame + 1) / 12) * 1000 - performance.now()),
            signal,
          );
        }
        ff.stdin.end();
        await done;
      } finally {
        if (ff.exitCode === null) ff.kill("SIGKILL");
      }
      paths.push(path);
    }
    return paths;
  });
}
