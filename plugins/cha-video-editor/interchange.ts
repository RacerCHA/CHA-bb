import { transferBasename } from "./pool-files.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import {
  buildDerived,
  exportTimeline,
  probe,
  interchangeAudio,
} from "./engine.ts";
import { hasMix } from "./mixer.ts";
import { endFrame } from "./model.ts";
import { Conflict, type projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
const execute = promisify(execFile);
export const interchangeInput = z.object({
  revision: z.number().int().positive(),
  format: z.enum(["otio", "fcp7"]),
  bundle: z.boolean().optional(),
});
export type TransferEntry = {
  kind: string;
  id: string;
  state: string;
  detail: string;
  [key: string]: unknown;
};
export type TransferReport = {
  revision: number;
  format: "otio" | "fcp7";
  file: string;
  adapter: string;
  roundTrip: boolean;
  entries: TransferEntry[];
  fps: number;
};
export type DeliveryFile = {
  id: string;
  revision: number;
  format: "otio" | "fcp7";
  file: string;
  reportFile: string;
  omitted: number;
};
export const interchangeMigration =
  "CREATE TABLE interchange(id TEXT PRIMARY KEY,project TEXT NOT NULL,revision INTEGER NOT NULL,format TEXT NOT NULL,omitted INTEGER NOT NULL)";
export function interchangeService(
  bb: BbPluginApi,
  db: ReturnType<BbPluginApi["storage"]["database"]>,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
) {
  const root = path.resolve(path.dirname(db.name), "library", "interchange");
  const paths = (project: string, id: string, fmt: string) => {
    const dir = path.join(root, z.uuid().parse(project), z.uuid().parse(id));
    return {
      dir,
      file: path.join(dir, fmt === "otio" ? "timeline.otio" : "timeline.xml"),
      reportFile: path.join(dir, "report.json"),
    };
  };
  function list(project: string) {
    const rows = db
      .prepare(
        "SELECT id,revision,format,omitted FROM interchange WHERE project=? ORDER BY rowid DESC LIMIT 100",
      )
      .all(project) as DeliveryFile[];
    return rows.map((r) => ({ ...r, ...paths(project, r.id, r.format) }));
  }
  function file(project: string, id: string, report: boolean) {
    const row = db
      .prepare("SELECT format FROM interchange WHERE id=? AND project=?")
      .get(id, project) as { format: string } | undefined;
    if (!row) throw Error("Передача монтажа не найдена в проекте");
    const p = paths(project, id, row.format);
    return {
      file: report ? p.reportFile : p.file,
      mime:
        report || row.format === "otio"
          ? "application/json"
          : "application/xml",
      download: report ? "CHA-transfer-report.json" : path.basename(p.file),
    };
  }
  async function runtime() {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [here, path.dirname(here)];
    if (
      !candidates.some((d) =>
        existsSync(path.join(d, "scripts/interchange.py")),
      )
    ) {
      const meta = await bb.sdk.plugins.getSource({ pluginId: bb.pluginId });
      if (
        typeof meta.resolved === "string" &&
        meta.resolved.startsWith("path:")
      )
        candidates.push(meta.resolved.slice(5));
    }
    const dir = candidates.find((d) =>
      existsSync(path.join(d, "scripts/interchange.py")),
    );
    if (!dir) throw Error("В установке CHA отсутствует scripts/interchange.py");
    const python =
      process.env.CHA_VE_OTIO_PYTHON ||
      path.join(dir, ".otio-venv", "bin", "python");
    if (!existsSync(python))
      throw Error(
        "Для передачи монтажа выполните npm run setup:otio в папке плагина",
      );
    return { python, script: path.join(dir, "scripts/interchange.py") };
  }
  const preparing = new Map<string, Promise<void>>();
  async function bundle(timeline: string, signal: AbortSignal) {
    const zip = path.join(path.dirname(timeline), "transfer.zip");
    if (!existsSync(zip)) {
      let task = preparing.get(zip);
      if (!task) {
        task = (async () => {
          const { python, script } = await runtime();
          const temporary = zip + "." + randomUUID() + ".tmp";
          try {
            await execute(
              python,
              [
                path.join(path.dirname(script), "portable_interchange.py"),
                "--pack",
                timeline,
                "--output",
                temporary,
              ],
              { signal },
            );
            await fs.rename(temporary, zip);
          } finally {
            await fs.rm(temporary, { force: true });
          }
        })().finally(() => preparing.delete(zip));
        preparing.set(zip, task);
      }
      await task;
    }
    return {
      file: zip,
      mime: "application/zip",
      download: "CHA-" + path.extname(timeline).slice(1) + "-transfer.zip",
    };
  }
  function archive(project: string, id: string, signal: AbortSignal) {
    return bundle(file(project, id, false).file, signal);
  }
  async function write(
    project: string,
    a: z.infer<typeof interchangeInput>,
    signal: AbortSignal,
  ) {
    const p = store.get(project);
    if (p.revision !== a.revision) throw new Conflict();
    if (!p.timeline.clips.length) throw Error("Таймлайн пуст");
    const { python, script } = await runtime();
    const id = randomUUID(),
      out = paths(project, id, a.format);
    await fs.mkdir(out.dir, { recursive: true });
    try {
      const references: Record<string, string> = {},
        titles: Record<string, string> = {};
      const resolveSource = await media.sources(p, signal);
      const t = structuredClone(p.timeline),
        assets = [...p.media],
        extra: TransferEntry[] = [];
      const art = path.join(out.dir, "Graphics");
      await fs.mkdir(art, { recursive: true });
      const usedNames = new Set<string>();
      for (const c of t.clips) {
        signal.throwIfAborted();
        const readable =
          /^[A-Za-z0-9_-]{1,96}$/.test(c.id) &&
          !usedNames.has(c.id.toLowerCase());
        const mediaName = readable
          ? c.id
          : "g~" + createHash("sha256").update(c.id).digest("hex");
        usedNames.add(mediaName.toLowerCase());
        const raw = p.timeline.clips.find((x) => x.id === c.id)!;
        const track = t.tracks.find((x) => x.id === c.track)!;
        if (raw.motion || raw.sequence || raw.retime || raw.composition || raw.adjustment) {
          const temp = await fs.mkdtemp(path.join(art, ".build-"));
          try {
            const derived = await buildDerived(
              p,
              raw,
              resolveSource,
              temp,
              signal,
            );
            const dest = path.join(art, mediaName + ".mov");
            if (path.extname(derived.file) === ".mov")
              await fs.rename(derived.file, dest);
            else
              await execute(
                "ffmpeg",
                [
                  "-v",
                  "error",
                  "-nostdin",
                  "-i",
                  derived.file,
                  "-map",
                  "0:v?",
                  "-map",
                  "0:a?",
                  "-c:v",
                  "prores_ks",
                  "-profile:v",
                  derived.media.alpha ? "4" : "2",
                  "-pix_fmt",
                  derived.media.alpha ? "yuva444p10le" : "yuv422p10le",
                  "-threads:v",
                  "3",
                  "-c:a",
                  "pcm_s24le",
                  "-y",
                  dest,
                ],
                { signal },
              );
            const baked = {
              ...(await probe(dest, c.id + ".mov", signal)),
              id: "baked-" + c.id,
            };
            assets.push(baked);
            references[baked.id] = dest;
            c.media = baked.id;
            c.source =
              raw.composition || raw.adjustment
                ? 0
                : Math.max(0, raw.source - (raw.retime?.origin ?? 0));
            delete c.retime;
            delete c.sequence;
            delete c.composition;
            delete c.motion;
            delete c.adjustment;
            extra.push({
              kind: raw.motion ? "hyperframes" : raw.sequence
                ? "sequence"
                : raw.retime
                  ? "retime"
                  : raw.adjustment
                    ? "adjustment"
                    : "composition",
              id: c.id,
              state: "baked",
              detail:
                "Промежуточный ProRes с изображением и доступным звуком; внутренняя структура остаётся в проекте CHA",
              sequence: raw.sequence,
              start: c.start,
              sourceIn: c.source,
              sourceOut: c.source + c.duration,
              original: dest,
            });
          } finally {
            await fs.rm(temp, { recursive: true, force: true });
          }
        }
        if (track.kind === "title" && track.subtitle)
          extra.push({
            kind: "caption",
            id: c.id,
            state: "baked",
            detail:
              "Текст дорожки субтитров передан как графика. Язык и редакционные границы сохранены в отчёте",
            language: track.subtitle.language,
            text: c.text,
            start: c.start,
            duration: c.duration,
          });
        if (!c.media) {
          // A clip-length movie preserves animated titles. Resolve 20 also rejects
          // an FCP7 still-image clipitem with the sequence clock on its PNG file.
          const file = path.join(art, mediaName + ".mov");
          await exportTimeline(
            {
              ...p,
              deliveryAlpha: true,
              timeline: {
                ...p.timeline,
                clips: [{ ...raw, start: 0 }],
                tracks: [{ ...track, muted: false }],
                transitions: [],
                markers: [],
                mixer: undefined,
                multicam: undefined,
              },
            },
            resolveSource,
            file,
            "mov",
            () => {},
            signal,
          );
          const baked = {
            ...(await probe(file, c.id + ".mov", signal)),
            id: "title-" + c.id,
            hasAudio: false,
          };
          assets.push(baked);
          references[baked.id] = file;
          c.media = baked.id;
          c.source = 0;
          extra.push({
            kind: "title",
            id: c.id,
            state: "baked",
            detail:
              "Титр растрирован с анимацией и прозрачностью в ProRes 4444",
            start: c.start,
            duration: c.duration,
            original: file,
          });
        } else if (!references[c.media]) {
          const m = p.media.find((m) => m.id === c.media)!;
          const original = resolveSource(c.media);
          // Resolve 20 declines common AIFC "twos" recordings, aborting import of the whole timeline.
          if (m.kind === "audio" && /\.aiff?$/i.test(m.name)) {
            const file = path.join(art, m.id + ".wav");
            await interchangeAudio(original, file, signal);
            references[c.media] = file;
            extra.push({
              kind: "audioContainer",
              id: m.id,
              state: "baked",
              detail:
                "AIFF развёрнут в PCM 24-bit WAV с частотой и каналами оригинала для приёма в Resolve",
              original,
              transfer: file,
            });
            continue;
          }
          const dir = path.join(
            path.dirname(media.original(c.media)),
            "Originals",
          );
          const file = path.join(dir, transferBasename(m.id, m.name));
          await fs.mkdir(dir, { recursive: true });
          try {
            await fs.link(original, file);
          } catch (e) {
            const code = (e as NodeJS.ErrnoException).code;
            if (code === "EXDEV" || code === "ENOTSUP") {
              try {
                await fs.copyFile(original, file, constants.COPYFILE_EXCL);
              } catch (copyError) {
                if ((copyError as NodeJS.ErrnoException).code !== "EEXIST")
                  throw copyError;
              }
            } else if (code !== "EEXIST") throw e;
          }
          references[c.media] = file;
        }
      }
      if (hasMix(p.timeline)) {
        const target = path.join(art, "master.wav");
        await exportTimeline(p, resolveSource, target, "wav", () => {}, signal);
        const master = {
          ...(await probe(target, "Master.wav", signal)),
          id: "mix-" + randomUUID(),
        };
        assets.push(master);
        references[master.id] = target;
        for (const lane of t.tracks)
          if (lane.kind === "audio") lane.muted = true;
        for (const clip of t.clips)
          if (t.tracks.find((l) => l.id === clip.track)?.kind === "video")
            clip.audioMuted = true;
        const track = "master-" + randomUUID();
        t.tracks.push({
          id: track,
          name: "Master mix · CHA",
          kind: "audio",
          locked: false,
          muted: false,
        });
        t.clips.push({
          id: "master-" + randomUUID(),
          track,
          media: master.id,
          start: 0,
          source: 0,
          duration: endFrame(p.timeline),
          text: "",
          gain: 0,
          fadeIn: 0,
          fadeOut: 0,
          brightness: 0,
          contrast: 1,
          saturation: 1,
          fit: "contain",
          panX: 0,
          panY: 0,
          size: 7,
          color: "#ffffff",
        });
        const mix = p.timeline.mixer!;
        extra.push({
          kind: "master",
          id: track,
          state: "baked",
          detail:
            "Финальная смесь в PCM. Исходные аудиодорожки сохранены выключенными",
          original: target,
        });
        for (const [id, v] of [
          ...Object.entries(mix.tracks),
          ...Object.entries(mix.buses),
        ])
          extra.push({
            kind: "audioMix",
            id,
            state: "baked",
            detail:
              "Маршрутизация, обработка и автоматизация вошли в Master WAV",
            parameters: Object.keys(v ?? {}),
          });
        if (mix.duck)
          extra.push({
            kind: "ducking",
            id: "duck",
            state: "baked",
            detail: "Sidechain/ducking вошёл в Master WAV",
          });
      }
      for (const group of p.timeline.lookGroups ?? [])
        extra.push({
          kind: "lookGroup",
          id: group.id,
          state: a.format === "otio" ? "metadata" : "omitted",
          detail:
            "Групповая цветокоррекция не применяется принимающим NLE; параметры перечислены в отчёте",
          group,
        });
      if (p.timeline.colorManagement)
        extra.push({
          kind: "colorManagement",
          id: "sequence",
          state: "metadata",
          detail:
            "Рабочее/выходное цветовое пространство CHA указано в отчёте; настройте принимающую секвенцию",
          settings: p.timeline.colorManagement,
        });
      const plan = path.join(out.dir, "plan.json");
      await fs.writeFile(
        plan,
        JSON.stringify({
          id: project,
          revision: p.revision,
          timeline: t,
          extra,
          media: assets.map((m) => ({
            ...m,
            reel: p.catalog?.items[m.id]?.reel,
          })),
          references,
          titles,
        }),
      );
      await execute(python, [script, out.dir, a.format], {
        signal,
        timeout: 300000,
        maxBuffer: 4 * 1024 * 1024,
      });
      await fs.unlink(plan);
      const report: TransferReport = JSON.parse(
        await fs.readFile(out.reportFile, "utf8"),
      );
      const omitted = report.entries.filter((v) =>
        ["omitted", "baked", "metadata", "flattened"].includes(v.state),
      ).length;
      const archiveFile = a.bundle
        ? (await bundle(out.file, signal)).file
        : undefined;
      db.prepare("INSERT INTO interchange VALUES(?,?,?,?,?)").run(
        id,
        project,
        p.revision,
        a.format,
        omitted,
      );
      return { id, ...out, report, omitted, archive: archiveFile };
    } catch (e) {
      await fs.rm(out.dir, { recursive: true, force: true });
      if (
        e instanceof Error &&
        "stderr" in e &&
        typeof e.stderr === "string" &&
        e.stderr.trim()
      ) {
        const diagnostic = e.stderr.trim().split("\n").at(-1);
        throw new Error("OpenTimelineIO: " + diagnostic, { cause: e });
      }
      throw e;
    }
  }
  async function readReport(
    project: string,
    id: string,
    offset: number,
    limit: number,
  ) {
    const target = file(project, id, true);
    const report: TransferReport = JSON.parse(
      await fs.readFile(target.file, "utf8"),
    );
    return {
      ...report,
      entries: report.entries.slice(offset, offset + limit),
      total: report.entries.length,
      offset,
    };
  }
  return { runtime, list, file, archive, write, readReport };
}
