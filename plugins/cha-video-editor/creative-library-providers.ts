import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  connectedProfiles,
  checkLimits,
  mediaBridge,
} from "./creative-library-connection.ts";
import type { Generation } from "./creative-library-model.ts";
import type { Media } from "./model.ts";
const run = promisify(execFile);
export type Provider = {
  id: string;
  name: string;
  kinds: string[];
  model: string;
  available: boolean;
  setup: string;
  parameters: Record<string, unknown>;
};
let cachedVoices: Promise<string[]> | undefined;
async function discoverVoices() {
  if (process.platform !== "darwin") return [];
  const { stdout } = await run("/usr/bin/say", ["-v", "?"], { timeout: 30000 });
  return [
    ...new Set(
      stdout
        .split("\n")
        .map((line) =>
          line.match(/^(.*?)\s+[a-z]{2,3}[_-][A-Za-z]{2,6}\s+#/)?.[1].trim(),
        )
        .filter((v): v is string => !!v),
    ),
  ];
}
export async function creativeProviders(bb: BbPluginApi) {
  const { plugins } = await bb.sdk.plugins.list();
  const get = (id: string) => plugins.find((p) => p.id === id);
  const voices = await (cachedVoices ??= discoverVoices().catch(() => {
    cachedVoices = undefined;
    return [];
  }));
  const external = await connectedProfiles(bb);
  const photo = get("cha-photo-canvas");
  const list: Provider[] = [
    {
      id: "cha-photo-canvas",
      name: "Codex Image · CHA Photo Canvas",
      kinds: ["image"],
      model: "codex/image_generation",
      available: photo?.enabled === true && photo.status === "running",
      setup:
        "Настройки BB → Плагины → CHA Photo Canvas; вход в Codex через ChatGPT",
      parameters: {
        refs: 8,
        width: [64, 4096],
        height: [64, 4096],
        maxPixels: 13000000,
      },
    },
    {
      id: "system-speech",
      name: "Системный голос macOS",
      kinds: ["speech"],
      model: "macOS/say",
      available: voices.length > 0,
      setup:
        "Системные настройки macOS → Универсальный доступ → Устный контент",
      parameters: { voices, speed: [0.5, 2], textLimit: 6000 },
    },
    {
      id: "local-sound",
      name: "Локальный синтезатор CHA",
      kinds: ["music", "sfx"],
      model: "cha-pcm/1",
      available: true,
      setup: "Встроен в CHA",
      parameters: {
        seconds: [0.1, 120],
        seed: [1, 2147483646],
        styles: [
          "pulse",
          "ambient",
          "impact",
          "whoosh",
          "click",
          "riser",
          "rain",
        ],
      },
    },
    {
      id: "local-motion",
      name: "Движение камеры из изображения",
      kinds: ["video"],
      model: "ffmpeg/pan-zoom",
      available: true,
      setup: "Встроен в CHA",
      parameters: {
        refs: 1,
        seconds: [0.1, 120],
        width: [64, 1920],
        height: [64, 1920],
      },
    },
    ...external,
    ...["opendesign", "atlascloud", "fal", "wavespeed", "image-studio"]
      .filter(
        (id) =>
          !external.some((p) =>
            p.name
              .toLowerCase()
              .replace(/[^a-z]/g, "")
              .includes(id.replaceAll("-", "")),
          ),
      )
      .map((id) => ({
        id,
        model: id,
        name: (
          {
            opendesign: "OpenDesign",
            atlascloud: "Atlas Cloud",
            fal: "fal.ai",
            wavespeed: "WaveSpeedAI",
            "image-studio": "BB Image Studio",
          } as Record<string, string>
        )[id],
        kinds: ["image", "video", "speech", "music", "sfx"],
        available: false,
        setup: get(id)?.enabled
          ? "Плагин активен. Публичный контракт генерации медиа для этого подключения отсутствует"
          : "Настройки BB → Плагины и подключения. Нужен адаптер BB с опубликованными RPC cha_media_*_v1, авторизацией провайдера и активной моделью.",
        parameters: {},
      })),
  ];
  return {
    list,
    protocol: {
      version: 1,
      discovery: "bb.sdk.plugins.experimental_discoverRpc",
      methods: [
        "cha_media_profiles_v1",
        "cha_media_submit_v1",
        "cha_media_status_v1",
        "cha_media_result_v1",
        "cha_media_cancel_v1",
      ],
    },
    voiceInput: {
      active: get("voice-input")?.enabled === true,
      operation: "transcription",
    },
    imageStudio: { active: get("image-studio")?.enabled === true },
    settings: "/settings/plugins",
  };
}
export async function safeFrame(
  file: string,
  time: number,
  dest: string,
  signal: AbortSignal,
  type: "frame" | "audio" = "frame",
  seconds = 2,
) {
  const fd = await fs.open(file, "r");
  try {
    const args = [
      "-nostdin",
      "-v",
      "error",
      "-protocol_whitelist",
      "fd",
      "-format_whitelist",
      "mov,matroska,webm,wav,mp3,aiff,flac,ogg,image2,png_pipe,jpeg_pipe,webp_pipe,mpegts,mpeg,gif,avi,aac,asf",
      "-ss",
      String(time),
      "-fd",
      "3",
      "-i",
      "fd:",
      ...(type === "frame"
        ? [
            "-map",
            "0:V:0",
            "-frames:v",
            "1",
            "-vf",
            "scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-update",
            "1",
          ]
        : [
            "-map",
            "0:a:0",
            "-t",
            String(seconds),
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s24le",
          ]),
      "-y",
      dest,
    ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn("ffmpeg", args, {
        stdio: ["ignore", "ignore", "pipe", fd.fd],
        signal,
      });
      let msg = "";
      child.stderr?.on("data", (b) => {
        msg = (msg + b).slice(-2000);
      });
      child.on("error", reject);
      child.on("close", (code) =>
        code ? reject(Error(msg || "FFmpeg " + code)) : resolve(),
      );
    });
  } finally {
    await fd.close();
  }
}
function synth(spec: Generation, signal: AbortSignal) {
  const hz = 48000,
    n = Math.round(spec.seconds * hz),
    b = Buffer.alloc(44 + n * 4);
  b.write("RIFF");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(2, 22);
  b.writeUInt32LE(hz, 24);
  b.writeUInt32LE(hz * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 4, 40);
  let seed = spec.seed,
    lp = 0,
    phase = 0;
  const bpm = /slow|спокой|медлен/i.test(spec.prompt)
    ? 76
    : /fast|быстр|race|гоноч/i.test(spec.prompt)
      ? 134
      : 104;
  for (let i = 0; i < n; i++) {
    if ((i & 65535) === 0) signal.throwIfAborted();
    const t = i / hz,
      beat = (t * bpm) / 60,
      f = beat % 1;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const noise = (2 * seed) / 4294967295 - 1;
    lp += 0.035 * (noise - lp);
    let v: number;
    if (spec.kind === "music") {
      const chord = [0, 5, 9, 7][Math.floor(beat / 4) % 4];
      const base = 110 * 2 ** ((chord + (spec.seed % 7)) / 12);
      v =
        (Math.sin(2 * Math.PI * base * t) +
          0.6 * Math.sin(2 * Math.PI * base * 1.25 * t) +
          0.45 * Math.sin(2 * Math.PI * base * 1.5 * t)) *
        0.17 *
        (spec.style === "ambient" ? 0.7 : 0.3 + 0.7 * Math.exp(-4 * f));
      v +=
        spec.style === "ambient"
          ? lp * 0.1
          : Math.exp(-12 * f) * 0.19 * Math.sin(2 * Math.PI * 52 * t) +
            0.11 * noise * Math.exp(-30 * ((beat * 2) % 1));
    } else {
      const u = t / spec.seconds;
      phase += (2 * Math.PI * (70 + 1200 * u * u)) / hz;
      v =
        spec.style === "impact"
          ? 0.75 * Math.exp(-9 * u) * (Math.sin(2 * Math.PI * 55 * t) + lp)
          : spec.style === "click"
            ? Math.exp(-90 * u) * Math.sin(t * 2 * Math.PI * 1500) * 0.6
            : spec.style === "riser"
              ? Math.sin(phase) * u * 0.4
              : spec.style === "rain"
                ? 0.4 * lp + 0.13 * noise
                : (0.8 * lp + 0.12 * noise) * Math.sin(Math.PI * u) ** 1.6;
    }
    const envelope = Math.min(1, t / 0.008, (spec.seconds - t) / 0.025);
    const q = Math.round(Math.tanh(v) * envelope * 27000);
    b.writeInt16LE(q, 44 + i * 4);
    b.writeInt16LE(q, 46 + i * 4);
  }
  return b;
}
type DB = ReturnType<BbPluginApi["storage"]["database"]>;
type Source = (
  project: string,
) => Promise<{ get: (id: string) => string; media: Media[] }>;
type Row = {
  id: string;
  project: string;
  request: string;
  spec: string;
  state: string;
  remote: string | null;
  error: string | null;
  created: string;
};
export const creativeMigration =
  "CREATE TABLE creative_job(id TEXT PRIMARY KEY, project TEXT NOT NULL, request TEXT NOT NULL, spec TEXT NOT NULL, state TEXT NOT NULL, remote TEXT, error TEXT, created TEXT NOT NULL, UNIQUE(project,request)); CREATE INDEX creative_job_state ON creative_job(state)";
const extension = (kind: string) =>
  kind === "image" ? "png" : kind === "video" ? "mp4" : "wav";
export function generationQueue(
  bb: BbPluginApi,
  db: DB,
  source: Source,
  changed: (p: string) => void,
) {
  const active = new Map<string, AbortController>(),
    get = (project: string, id: string) => {
      const r = db
        .prepare("SELECT * FROM creative_job WHERE project=? AND id=?")
        .get(project, id) as Row | undefined;
      if (!r) throw Error("Задача не найдена");
      return r;
    };
  const root = path.join(path.dirname(db.name), "library", "creative");
  const folder = (r: Row) => path.join(root, r.project, r.id);
  const result = (r: Row) =>
    path.join(folder(r), "result." + extension(JSON.parse(r.spec).kind));
  const view = (r: Row) => ({
    id: r.id,
    state: r.state,
    requestId: r.request,
    providerJobId: r.remote,
    created: r.created,
    spec: JSON.parse(r.spec) as Generation,
    error: r.error,
    progress: r.state === "done" ? 1 : r.state === "running" ? 0.3 : 0,
  });
  const photo = async (route: string, body?: unknown, signal?: AbortSignal) => {
    const f = await fetch(
      bb.server.loopbackBaseUrl +
        "/api/v1/plugins/cha-photo-canvas/http" +
        route,
      {
        signal,
        method: body ? "POST" : "GET",
        ...(body
          ? {
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      },
    );
    if (!f.ok)
      throw Error(
        (await f.text()).slice(0, 900) || "CHA Photo Canvas HTTP " + f.status,
      );
    return f;
  };
  async function work(r: Row, signal: AbortSignal) {
    const spec = JSON.parse(r.spec) as Generation,
      dir = folder(r);
    await fs.mkdir(dir, { recursive: true });
    const dest = result(r);
    if (
      await fs.stat(dest).then(
        (s) => s.size > 0,
        () => false,
      )
    )
      return;
    const temp = path.join(
      dir,
      "." + randomUUID() + "." + extension(spec.kind),
    );
    const inputs = await source(r.project);
    try {
      if (spec.provider.startsWith("bb-media:")) {
        const bridge = mediaBridge(bb, spec.provider, signal);
        let job = r.remote;
        if (!job) {
          const refs: { mime: "image/png"; base64: string }[] = [];
          for (const id of spec.refs) {
            const to = path.join(dir, randomUUID() + ".png");
            try {
              await safeFrame(inputs.get(id), 0, to, signal);
              refs.push({
                mime: "image/png",
                base64: (await fs.readFile(to)).toString("base64"),
              });
            } finally {
              await fs.rm(to, { force: true });
            }
          }
          job = (await bridge.submit(r.request, spec, refs)).job;
          db.prepare("UPDATE creative_job SET remote=? WHERE id=?").run(
            job,
            r.id,
          );
        }
        for (;;) {
          const p = await bridge.status(job);
          if (p.state === "done") {
            await fs.writeFile(temp, await bridge.result(job, spec.kind));
            break;
          }
          if (!["running", "queued"].includes(p.state))
            throw Error(p.error ?? "Провайдер завершил задачу без результата");
          await sleep(1200, undefined, { signal });
        }
      } else if (spec.provider === "cha-photo-canvas") {
        let remote = r.remote;
        if (!remote) {
          const refs = [];
          for (const id of spec.refs) {
            const image = path.join(dir, randomUUID() + ".png");
            try {
              await safeFrame(inputs.get(id), 0, image, signal);
              const upload = (await (
                await photo(
                  "/upload",
                  { data: (await fs.readFile(image)).toString("base64") },
                  signal,
                )
              ).json()) as { id: string };
              refs.push({
                id: upload.id,
                role: "reference",
                name: inputs.media.find((m) => m.id === id)?.name,
              });
            } finally {
              await fs.rm(image, { force: true });
            }
          }
          const job = (await (
            await photo(
              "/start",
              {
                doc: r.project,
                request: r.request,
                spec: {
                  w: spec.width,
                  h: spec.height,
                  prompt: spec.prompt,
                  base: refs[0]?.id,
                  refs,
                },
              },
              signal,
            )
          ).json()) as { id: string };
          remote = job.id;
          db.prepare("UPDATE creative_job SET remote=? WHERE id=?").run(
            remote,
            r.id,
          );
        }
        for (;;) {
          const status = (await (
            await photo(
              "/job?id=" + encodeURIComponent(remote),
              undefined,
              signal,
            )
          ).json()) as { state: string; result: string; error: string };
          if (status.state === "done") {
            const bytes = await (
              await photo(
                "/image?id=" + encodeURIComponent(status.result),
                undefined,
                signal,
              )
            ).arrayBuffer();
            await fs.writeFile(temp, Buffer.from(bytes));
            break;
          }
          if (!["running", "queued"].includes(status.state))
            throw Error(status.error || "Генерация в Photo Canvas прервана");
          await sleep(1500, undefined, { signal });
        }
      } else if (spec.provider === "local-sound") {
        await fs.writeFile(temp, synth(spec, signal));
      } else if (spec.provider === "system-speech") {
        const txt = path.join(dir, "speech.txt"),
          aif = path.join(dir, "speech.aiff");
        await fs.writeFile(txt, spec.prompt);
        await run(
          "/usr/bin/say",
          [
            "-v",
            spec.voice!,
            "-r",
            String(Math.round(175 * spec.speed)),
            "-f",
            txt,
            "-o",
            aif,
          ],
          { signal, timeout: 180000 },
        );
        await run(
          "ffmpeg",
          [
            "-nostdin",
            "-v",
            "error",
            "-i",
            aif,
            "-ar",
            "48000",
            "-ac",
            "2",
            "-c:a",
            "pcm_s24le",
            "-y",
            temp,
          ],
          { signal },
        );
        await fs.rm(aif, { force: true });
      } else if (spec.provider === "local-motion") {
        const still = path.join(dir, "ref.png");
        await safeFrame(inputs.get(spec.refs[0]), 0, still, signal);
        const count = Math.ceil(spec.seconds * 25),
          w = spec.width - (spec.width % 2),
          h = spec.height - (spec.height % 2);
        await run(
          "ffmpeg",
          [
            "-nostdin",
            "-v",
            "error",
            "-i",
            still,
            "-vf",
            `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},zoompan=z='1+0.16*on/${count}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=${count}:s=${w}x${h}:fps=25,format=yuv420p`,
            "-frames:v",
            String(count),
            "-c:v",
            "libx264",
            "-movflags",
            "+faststart",
            "-y",
            temp,
          ],
          { signal, timeout: 240000 },
        );
      } else throw Error("Подключение не предоставляет операцию");
      signal.throwIfAborted();
      await fs.rename(temp, dest);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  async function tick(row: Row, s: AbortSignal) {
    if (active.has(row.id) || s.aborted) return;
    const ctl = new AbortController();
    active.set(row.id, ctl);
    db.prepare(
      "UPDATE creative_job SET state='running' WHERE id=? AND state IN ('queued','running')",
    ).run(row.id);
    try {
      await work(row, AbortSignal.any([ctl.signal, s]));
      db.prepare(
        "UPDATE creative_job SET state='done',error=NULL WHERE id=? AND state='running'",
      ).run(row.id);
    } catch (e) {
      if (!s.aborted)
        db.prepare(
          "UPDATE creative_job SET state='failed',error=? WHERE id=? AND state='running'",
        ).run(String(e).slice(0, 1200), row.id);
    } finally {
      active.delete(row.id);
      changed(row.project);
    }
  }
  bb.background.service("creative-media", {
    async start(s) {
      while (!s.aborted) {
        const rows = db
          .prepare(
            "SELECT * FROM creative_job WHERE state IN ('queued','running') ORDER BY created LIMIT 2",
          )
          .all() as Row[];
        await Promise.all(rows.map((r) => tick(r, s)));
        try {
          await sleep(400, undefined, { signal: s });
        } catch {
          break;
        }
      }
    },
  });
  async function submit(project: string, request: string, spec: Generation) {
    const existing = db
      .prepare("SELECT * FROM creative_job WHERE project=? AND request=?")
      .get(project, request) as Row | undefined;
    if (existing) {
      if (existing.spec !== JSON.stringify(spec))
        throw Error("requestId занят другим заданием");
      return view(existing);
    }
    const p = (await creativeProviders(bb)).list.find(
      (p) => p.id === spec.provider,
    );
    if (!p?.available || !p.kinds.includes(spec.kind) || spec.model !== p.model)
      throw Error(p?.setup ?? "Подключение не найдено");
    if (spec.provider.startsWith("bb-media:")) checkLimits(spec, p.parameters);
    if (
      spec.provider === "system-speech" &&
      !(p.parameters.voices as string[]).includes(spec.voice ?? "")
    )
      throw Error("Выберите один из установленных голосов");
    if (
      spec.provider === "local-motion" &&
      (spec.refs.length !== 1 || Math.max(spec.width, spec.height) > 1920)
    )
      throw Error("Нужен один кадр и размер не более 1920 пикселей");
    const src = await source(project);
    for (const id of spec.refs)
      if (!src.media.some((m) => m.id === id && m.kind !== "audio"))
        throw Error("Неверный визуальный референс");
    const id = randomUUID();
    db.prepare(
      "INSERT INTO creative_job VALUES(?,?,?,?,'queued',NULL,NULL,?)",
    ).run(id, project, request, JSON.stringify(spec), new Date().toISOString());
    changed(project);
    return view(get(project, id));
  }
  async function cancel(project: string, id: string) {
    const r = get(project, id);
    if (["queued", "running"].includes(r.state)) {
      db.prepare("UPDATE creative_job SET state='cancelled' WHERE id=?").run(
        id,
      );
      active.get(id)?.abort();
      if (r.remote) {
        const provider = (JSON.parse(r.spec) as Generation).provider;
        if (provider.startsWith("bb-media:"))
          await mediaBridge(bb, provider, AbortSignal.timeout(6000))
            .cancel(r.remote)
            .catch(() => {});
        else if (provider === "cha-photo-canvas")
          await photo(
            "/cancel",
            { id: r.remote },
            AbortSignal.timeout(6000),
          ).catch(() => {});
      }
      changed(project);
    }
    return view(get(project, id));
  }
  return {
    submit,
    cancel,
    list: (p: string) =>
      (
        db
          .prepare(
            "SELECT * FROM creative_job WHERE project=? ORDER BY created DESC LIMIT 100",
          )
          .all(p) as Row[]
      ).map(view),
    status: (p: string, id: string) => view(get(p, id)),
    result: (p: string, id: string) => {
      const r = get(p, id);
      if (r.state !== "done") throw Error("Результат ещё не готов");
      return result(r);
    },
    root,
  };
}
export function audioDescription(wav: Buffer) {
  if (wav.toString("ascii", 0, 4) !== "RIFF")
    throw Error("Результат не является WAV");
  let audio: Buffer | undefined;
  for (let k = 12; k + 8 <= wav.length; ) {
    const n = wav.readUInt32LE(k + 4);
    if (wav.toString("ascii", k, k + 4) === "data") {
      audio = wav.subarray(k + 8, k + 8 + n);
      break;
    }
    k += 8 + n + (n % 2);
  }
  if (!audio?.length) throw Error("В звуковом отрезке нет сэмплов");
  const samples = Math.floor(audio.length / 6),
    bins = Array.from({ length: 32 }, () => 0);
  let peak = 0,
    sum = 0;
  for (let i = 0; i < samples; i++) {
    for (let ch = 0; ch < 2; ch++) {
      const v = audio.readIntLE(i * 6 + ch * 3, 3) / 8388608;
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
      const k = Math.min(31, Math.floor((i * 32) / samples));
      bins[k] = Math.max(bins[k], Math.abs(v));
    }
  }
  const db = (value: number) =>
    value ? Math.round(200 * Math.log10(value)) / 10 : null;
  return {
    sampleRate: 48000,
    channels: 2,
    samplesPerChannel: samples,
    durationSeconds: samples / 48000,
    peakDbFS: db(peak),
    rmsDbFS: db(Math.sqrt(sum / (2 * samples))),
    peakEnvelopeDbFS: bins.map(db),
  };
}
