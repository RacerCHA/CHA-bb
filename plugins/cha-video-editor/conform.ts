import { transferBasename } from "./pool-files.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Conflict, type projectStore } from "./store.ts";
import { applyOperations, newTimeline } from "./timeline.ts";
import { sequenceMap, sequenceId, checkSequences } from "./sequences.ts";
import { rateOf, allowsDrop } from "./timebase.ts";
import type { Project, Timeline } from "./model.ts";
import type { mediaService } from "./media-service.ts";
import type { interchangeService, TransferEntry } from "./interchange.ts";
const execute = promisify(execFile);
const row = z.object({
  id: z.string(),
  track: z.string(),
  name: z.string(),
  path: z.string(),
  reel: z.string(),
  originSeconds: z.number().nullable(),
  source: z.number().int(),
  start: z.number().int(),
  duration: z.number().int(),
  muted: z.boolean(),
  chaMedia: z.string().nullable(),
  baked: z.boolean(),
});
const document = z.object({
  name: z.string(),
  width: z.number(),
  height: z.number(),
  rate: z.number(),
  origin: z.number(),
  df: z.boolean(),
  tracks: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(["video", "audio"]),
        muted: z.boolean(),
        locked: z.boolean(),
      }),
    )
    .max(64),
  clips: z.array(row).max(10000),
  markers: z
    .array(
      z.object({
        name: z.string(),
        frame: z.number().int(),
        duration: z.number().int().nonnegative().default(0),
      }),
    )
    .max(5000),
  report: z.array(
    z.object({
      id: z.string(),
      kind: z.string(),
      state: z.string(),
      detail: z.string(),
    }),
  ),
});
type Doc = z.infer<typeof document>;
type Candidate = {
  media: string;
  name: string;
  path: string;
  score: number;
  reasons: string[];
};
export const conformAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("report"), sequence: z.uuid() }),
  z.strictObject({
    action: z.literal("preview"),
    revision: z.number().int(),
    format: z.enum(["otio", "fcp7"]),
    text: z
      .string()
      .min(1)
      .max(16 * 1024 * 1024),
  }),
  z.strictObject({
    action: z.literal("apply"),
    revision: z.number().int(),
    preview: z.uuid(),
    name: z.string().trim().min(1).max(160),
    choices: z.record(z.string().max(96), z.string().max(96).nullable()),
  }),
]);
export function attachSequence(
  t: Timeline,
  id: string,
  next: Timeline,
): Timeline {
  const result = {
    ...next,
    sequences: {
      active: id,
      projectName: t.sequences?.projectName ?? t.name,
      others: sequenceMap(t),
    },
  };
  checkSequences(result);
  return result;
}
export function conformService(
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  exchange: ReturnType<typeof interchangeService>,
  changed: (p: string) => void,
  db: ReturnType<BbPluginApi["storage"]["database"]>,
) {
  type Saved = {
    project: string;
    revision: number;
    doc: Doc;
    candidates: Record<string, Candidate[]>;
    time: number;
  };
  const previews = new Map<string, Saved>();
  async function ownedGraphic(project: string, raw: string) {
    let target = raw;
    try {
      if (raw.startsWith("file:")) target = fileURLToPath(raw);
    } catch {
      return;
    }
    if (
      !path.isAbsolute(target) ||
      ![".png", ".mov", ".wav"].includes(path.extname(target).toLowerCase())
    )
      return;
    const dir = path.dirname(target);
    if (
      path.basename(dir) !== "Graphics" ||
      path.basename(path.dirname(path.dirname(dir))) !== project
    )
      return;
    const delivery = path.basename(path.dirname(dir));
    if (
      !z.uuid().safeParse(delivery).success ||
      !db
        .prepare("SELECT 1 FROM interchange WHERE id=? AND project=?")
        .get(delivery, project)
    )
      return;
    const allowed = path.join(
      path.dirname(db.name),
      "library",
      "interchange",
      project,
      delivery,
      "Graphics",
    );
    if (path.resolve(dir) !== path.resolve(allowed)) return;
    try {
      if (
        (await fs.realpath(target)) !==
        path.join(await fs.realpath(allowed), path.basename(target))
      )
        return;
      await fs.access(target);
      return target;
    } catch {
      return;
    }
  }
  async function run(project: string, input: unknown, signal: AbortSignal) {
    const a = conformAction.parse(input),
      p = store.get(project);
    if (a.action === "report") {
      const r = db
        .prepare("SELECT data FROM conform_report WHERE project=? AND id=?")
        .get(project, a.sequence) as { data: string } | undefined;
      if (!r) throw Error("Отчёт не найден");
      return JSON.parse(r.data);
    }
    if (a.revision !== p.revision) throw new Conflict();
    if (a.action === "preview") {
      if (/<!ENTITY\s/i.test(a.text))
        throw Error("XML с внешними сущностями не поддерживается");
      const temp = await fs.mkdtemp(path.join(os.tmpdir(), "cha-conform-"));
      try {
        const input = path.join(
            temp,
            "edit." + (a.format === "otio" ? "otio" : "xml"),
          ),
          out = path.join(temp, "layout.json");
        await fs.writeFile(input, a.text, { mode: 0o600 });
        const { python, script } = await exchange.runtime();
        await execute(
          python,
          [path.join(path.dirname(script), "conform.py"), input, a.format, out],
          { signal, timeout: 60000, maxBuffer: 2 ** 20 },
        );
        if ((await fs.stat(out)).size > 32 * 1024 * 1024)
          throw Error("Слишком большой таймлайн");
        const doc = document.parse(JSON.parse(await fs.readFile(out, "utf8"))),
          links = store.links(project),
          candidates: Record<string, Candidate[]> = {};
        rateOf(doc.rate);
        for (const clip of doc.clips) {
          let pathname = clip.path;
          if (pathname.startsWith("file:"))
            try {
              pathname = fileURLToPath(pathname);
            } catch {}
          const norm = (v: string) =>
            v.replaceAll("\\", "/").normalize("NFKC").toLowerCase();
          const external = norm(pathname),
            filename = external.split("/").at(-1);
          const ranked = p.media
            .flatMap((m) => {
              const meta = p.catalog?.items[m.id],
                l = links[m.id],
                linked = l
                  ? path.join(l.root, l.relative)
                  : media.original(m.id);
              const reasons: string[] = [];
              let score = 0;
              if (clip.chaMedia === m.id) {
                score += 100;
                reasons.push("media ID");
              }
              if (
                external === norm(linked) ||
                external ===
                  norm(
                    path.join(
                      path.dirname(media.original(m.id)),
                      "Originals",
                      transferBasename(m.id, m.name),
                    ),
                  )
              ) {
                score += 90;
                reasons.push("полный путь");
              } else if (
                l &&
                !l.managed &&
                external.endsWith("/" + norm(l.relative))
              ) {
                score += 65;
                reasons.push("относительный путь");
              }
              if (
                clip.reel &&
                meta?.reel &&
                norm(clip.reel) === norm(meta.reel)
              ) {
                score += 60;
                reasons.push("reel");
              }
              if (filename === norm(m.name) || filename === norm(transferBasename(m.id, m.name))) {
                score += 30;
                reasons.push("имя");
              }
              const rate = m.sourceTimebase;
              if (
                rate &&
                clip.originSeconds !== null &&
                Math.abs(
                  (rate.startFrame * rate.den) / rate.num - clip.originSeconds,
                ) <
                  (0.5 * rate.den) / rate.num
              ) {
                if (rate.startFrame || score) {
                  score += 25;
                  reasons.push("source TC");
                }
              }
              if (!score) return [];
              return [
                {
                  media: m.id,
                  name: m.name,
                  path: l?.name ?? l?.relative ?? m.name,
                  score,
                  reasons,
                },
              ];
            })
            .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
          candidates[clip.id] = ranked.filter(
            (r) => r.score === ranked[0]?.score,
          );
          if (
            !ranked.length &&
            clip.baked &&
            (await ownedGraphic(project, clip.path))
          )
            candidates[clip.id] = [
              {
                media: "graphic-" + clip.id,
                name: clip.name,
                path: clip.path,
                score: 100,
                reasons: ["Графика этой передачи"],
              },
            ];
        }
        const key = randomUUID();
        for (const [id, entry] of previews)
          if (Date.now() - entry.time > 30 * 60_000) previews.delete(id);
        if (previews.size >= 40) previews.delete(previews.keys().next().value!);
        previews.set(key, {
          project,
          revision: p.revision,
          doc,
          candidates,
          time: Date.now(),
        });
        return {
          preview: key,
          revision: p.revision,
          name: doc.name,
          rate: doc.rate,
          report: doc.report,
          clips: doc.clips.map((c) => ({
            ...c,
            candidates: candidates[c.id],
            state:
              candidates[c.id].length === 1
                ? "unique"
                : candidates[c.id].length
                  ? "ambiguous"
                  : "unmatched",
          })),
        };
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
    }
    const saved = previews.get(a.preview);
    if (
      !saved ||
      saved.project !== project ||
      saved.revision !== p.revision ||
      Date.now() - saved.time > 30 * 60_000
    )
      throw Error("Повторите предпросмотр conform");
    const { doc, candidates } = saved,
      clock = {
        ...rateOf(doc.rate),
        startFrame: doc.origin,
        dropFrame: doc.df && allowsDrop(doc.rate),
      };
    let timeline = newTimeline({
      name: a.name,
      width: doc.width,
      height: doc.height,
      fps: doc.rate,
      timebase: clock,
    });
    timeline.tracks = doc.tracks.map((t) => ({
      ...t,
      name: t.name.slice(0, 160) || t.id,
    }));
    const report: TransferEntry[] = [...doc.report];
    const graphics = new Map<
      string,
      Awaited<ReturnType<typeof media.stageGraphic>>
    >();
    let committed = false;
    try {
      const prepared: { clip: Doc["clips"][number]; media: string }[] = [];
      for (const clip of doc.clips) {
        const choices = candidates[clip.id];
        const explicit = Object.hasOwn(a.choices, clip.id);
        let chosen = explicit
          ? a.choices[clip.id]
          : choices.length === 1
            ? choices[0].media
            : null;
        if (!explicit && choices.length !== 1)
          throw Error("Выберите оригинал или явно пропустите " + clip.name);
        if (chosen === "graphic-" + clip.id && clip.baked) {
          const file = await ownedGraphic(project, clip.path);
          if (!file) throw Error("Не найдена графика этой передачи");
          let asset = graphics.get(file);
          if (!asset) {
            asset = await media.stageGraphic(file, path.basename(file), signal);
            graphics.set(file, asset);
            p.media.push(asset.m);
          }
          chosen = asset.m.id;
        }
        if (chosen && !p.media.some((m) => m.id === chosen))
          throw Error("Оригинал вне проекта");
        if (chosen) prepared.push({ clip, media: chosen });
        else
          report.push({
            kind: "clip",
            id: clip.id,
            state: "omitted",
            detail: "Монтажёр пропустил исходник " + clip.name,
          });
      }
      const ops: unknown[] = [];
      for (const { clip: c, media: id } of prepared) {
        const m = p.media.find((m) => m.id === id)!,
          track = timeline.tracks.find((t) => t.id === c.track)!;
        if (
          c.start < 0 ||
          c.source < 0 ||
          c.duration <= 0 ||
          (track.kind === "audio" && !m.hasAudio) ||
          (track.kind === "video" && m.kind === "audio")
        ) {
          report.push({
            id: c.id,
            kind: "clip",
            state: "omitted",
            detail: "Несовместимая дорожка или диапазон",
          });
          continue;
        }
        ops.push({
          op: "add",
          clip: {
            id: c.id,
            track: c.track,
            start: c.start,
            source: c.source,
            duration: c.duration,
            media: id,
            // OTIO/FCP7 carry audio as separate placements. A camera edit on
            // a video lane must not introduce an extra mix of its source sound.
            ...((track.kind === "video" || c.muted) && { audioMuted: true }),
            ...(c.muted && track.kind === "video" && { opacity: 0 }),
          },
        });
        report.push({
          id: c.id,
          kind: "clip",
          state: c.baked ? "baked" : "transferred",
          detail: c.name,
          media: id,
          sourceIn: c.source,
          sourceOut: c.source + c.duration,
          start: c.start,
          duration: c.duration,
        });
      }
      for (const [i, m] of doc.markers.entries()) {
        if (m.frame < 0) continue;
        const end = m.duration > 0 ? m.frame + m.duration : undefined;
        ops.push({
          op: "marker",
          id: "mark-" + i,
          frame: m.frame,
          end,
          label: m.name.slice(0, 160),
        });
        report.push({
          id: "mark-" + i,
          kind: "marker",
          state: "transferred",
          detail: m.name,
          frame: m.frame,
          end,
        });
      }
      for (let i = 0; i < ops.length; i += 200)
        timeline = applyOperations(timeline, p.media, ops.slice(i, i + 200));
      const sequence = randomUUID(),
        result = db.transaction(() => {
          if (store.status(project).revision !== a.revision)
            throw new Conflict();
          for (const asset of graphics.values()) {
            store.addMedia(project, asset.m);
            store.setLink(project, asset.m.id, asset.link);
          }
          const next = store.saveTimeline(
            project,
            store.status(project).revision,
            attachSequence(p.timeline, sequence, timeline),
            "Импорт секвенции · " + a.name,
          );
          const record = { sequence, revision: next.revision, report };
          db.prepare("INSERT INTO conform_report VALUES(?,?,?)").run(
            sequence,
            project,
            JSON.stringify(record),
          );
          return record;
        })();
      committed = true;
      previews.delete(a.preview);
      changed(project);
      return result;
    } finally {
      if (!committed)
        for (const item of graphics.values()) await item.discard();
    }
  }
  return { run };
}
