import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  emptyProduction,
  productionRequest,
  productionState,
  registry,
} from "./production-model.ts";
import type { ProductionRequest, ProductionState } from "./production-model.ts";
import { emptyCatalog } from "./pool-model.ts";
import { Conflict, type projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import type { editorialService } from "./editorial-service.ts";
import {
  scriptBoard,
  assembleBoard,
  capture,
  direct,
  getItem,
  newId,
  newShot,
  patchShot,
  reorder,
} from "./production-boards.ts";
import {
  checkedSpan,
  compareShot,
  downloadReference,
} from "./production-reference.ts";
import {
  bindCaptions,
  editEdition,
  exportEdition,
  importEdition,
  propagateEdition,
  translated,
} from "./production-speech.ts";
import {
  startRun,
  changeRun,
  exportRun,
  prepareStep,
} from "./production-scenarios.ts";
import { atSequence, sequenceId } from "./sequences.ts";
import type { Timeline, Project, Operation } from "./model.ts";
import { applyOperations, validateSavedTimeline } from "./timeline.ts";
import { mappedRanges } from "./production-captions.ts";

type DB = ReturnType<BbPluginApi["storage"]["database"]>;
export const productionMigration = `
CREATE TABLE production_receipts(project TEXT NOT NULL,token TEXT NOT NULL,hash TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(project,token));
CREATE TABLE production_files(id TEXT PRIMARY KEY,project TEXT NOT NULL,file TEXT NOT NULL,mime TEXT NOT NULL);
`;
const mime = (file: string) =>
  ({
    ".json": "application/json",
    ".vtt": "text/vtt",
    ".srt": "application/x-subrip",
    ".zip": "application/zip",
    ".html": "application/octet-stream",
    ".mp4": "video/mp4",
    ".png": "image/png",
    ".txt": "text/plain",
  })[path.extname(file)] ?? "application/octet-stream";
function reframe(
  p: Project,
  t: Timeline,
  cover: boolean,
  adaptMotion: boolean,
) {
  const edits: Operation[] = [],
    skipped: string[] = [];
  for (const c of t.clips) {
    const lane = t.tracks.find((tr) => tr.id === c.track);
    if (lane?.kind !== "video") continue;
    if (lane.locked || c.motion?.conflict) {
      skipped.push(c.id);
      continue;
    }
    if (c.motion) {
      if (
        adaptMotion &&
        (c.motion.width !== t.width || c.motion.height !== t.height)
      )
        edits.push({
          op: "change",
          id: c.id,
          patch: {
            fit: "contain",
            motion: {
              ...c.motion,
              width: t.width,
              height: t.height,
              version: c.motion.version + 1,
            },
          },
        });
    } else if (
      (c.media || c.sequence) &&
      c.fit !== (cover ? "cover" : "contain")
    )
      edits.push({
        op: "change",
        id: c.id,
        patch: { fit: cover ? "cover" : "contain" },
      });
  }
  return {
    timeline: edits.length ? applyOperations(t, p.media, edits) : t,
    adjusted: edits.length,
    skipped,
  };
}
export function productionService(
  db: DB,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  editorial: ReturnType<typeof editorialService>,
  changed: (id: string) => void,
) {
  const root = path.join(path.dirname(db.name), "library", "production");
  function file(project: string, id: string) {
    const row = db
      .prepare(
        "SELECT file,mime FROM production_files WHERE project=? AND id=?",
      )
      .get(project, id) as { file: string; mime: string } | undefined;
    if (!row) throw Error("Артефакт отсутствует");
    return { ...row, download: path.basename(row.file) };
  }
  function artifact(project: string, f: string) {
    const id = randomUUID();
    db.prepare("INSERT INTO production_files VALUES(?,?,?,?)").run(
      id,
      project,
      f,
      mime(f),
    );
    return {
      id,
      file: f,
      name: path.basename(f),
      url: "/production-file?project=" + project + "&id=" + id,
    };
  }
  async function output(project: string, name: string, body: string) {
    const dir = path.join(root, project, randomUUID());
    await fs.mkdir(dir, { recursive: true });
    const f = path.join(dir, name);
    await fs.writeFile(f, body);
    return artifact(project, f);
  }
  async function run(
    id: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<Record<string, any>> {
    const a = productionRequest.parse(input),
      p = store.get(id),
      cat = p.catalog ?? emptyCatalog(),
      state = cat.production ?? emptyProduction();
    if (a.action === "registry") return { revision: p.revision, ...registry };
    if (a.action === "read") {
      if (a.board)
        return { revision: p.revision, board: getItem(state.boards, a.board) };
      if (a.edition) {
        const e = getItem(state.editions, a.edition),
          segments = e.segments.slice(a.offset, a.offset + a.limit);
        return {
          revision: p.revision,
          total: e.segments.length,
          offset: a.offset,
          edition: {
            ...e,
            segments,
            original: e.original.slice(a.offset, a.offset + a.limit),
          },
          placements: segments.map((s) => ({
            segment: s.id,
            frames:
              s.start === undefined || s.end === undefined
                ? []
                : mappedRanges(p.timeline, e.media, s.start, s.end),
          })),
        };
      }
      if (a.run) {
        const run = getItem(state.runs, a.run);
        return {
          revision: p.revision,
          run: {
            ...run,
            steps: run.steps.map((s) => ({
              ...s,
              candidates: s.candidates.map(({ snapshot, ...c }) => c),
            })),
          },
        };
      }
      return {
        revision: p.revision,
        unit: "sequence frames [first,last), transcript source seconds",
        origin: state.origin,
        references: state.references ?? [],
        boards: state.boards.map(({ id, name, sequence, shots, route }) => ({
          id,
          name,
          sequence,
          shots: shots.length,
          route,
        })),
        editions: state.editions.map(
          ({ id, revision, media, language, segments, parent }) => ({
            id,
            revision,
            media,
            language,
            segments: segments.length,
            parent,
          }),
        ),
        runs: state.runs.map(({ id, name, scenario, current }) => ({
          id,
          name,
          scenario,
          current,
        })),
      };
    }
    const token = "requestId" in a ? a.requestId : undefined,
      digest = createHash("sha256").update(JSON.stringify(a)).digest("hex");
    const receipt = () => {
      if (!token) return;
      const row = db
        .prepare(
          "SELECT hash,data FROM production_receipts WHERE project=? AND token=?",
        )
        .get(id, token) as { hash: string; data: string } | undefined;
      if (row) {
        if (row.hash !== digest)
          throw Error("Этот requestId уже использован с другими параметрами");
        return JSON.parse(row.data) as Record<string, any>;
      }
    };
    const replay = receipt();
    if (replay) return replay;
    if (p.revision !== a.revision) throw new Conflict();
    if (a.action === "prepareStep")
      return prepareStep(p, getItem(state.runs, a.run), a.step);
    if (a.action === "compare") {
      const b = getItem(state.boards, a.board),
        s = getItem(b.shots, a.shot);
      if (!b.sequence) throw Error("Соберите раскадровку в секвенцию");
      const seq = { ...p, timeline: atSequence(p.timeline, b.sequence) },
        clip = getItem(seq.timeline.clips, s.id);
      return {
        revision: p.revision,
        ...(await compareShot(
          seq,
          await media.sources(seq, signal),
          s,
          clip.start,
          a.at,
          a.last,
          signal,
        )),
      };
    }
    if (a.action === "boardExport") {
      const board = getItem(state.boards, a.board);
      return {
        revision: p.revision,
        ...(await output(
          id,
          board.id + ".board.json",
          JSON.stringify({ ...board, sequence: undefined }, null, 2),
        )),
      };
    }
    if (a.action === "transcriptExport") {
      const e = getItem(state.editions, a.id);
      return {
        revision: p.revision,
        ...(await output(
          id,
          e.id + "." + a.format,
          exportEdition(e, a.format),
        )),
      };
    }
    if (a.action === "scenarioExport") {
      const out = await exportRun(
        p,
        getItem(state.runs, a.run),
        a,
        store,
        media,
        root,
        signal,
      );
      return { ...out, ...artifact(id, out.file) };
    }
    let timeline = p.timeline,
      info: Record<string, any> = {},
      stage: Awaited<ReturnType<typeof media.stageGraphic>> | undefined;
    switch (a.action) {
      case "referenceLink": {
        const dir = await fs.mkdtemp(path.join(tmpdir(), "cha-reference-"));
        try {
          const target = path.join(dir, "source");
          const ref = await downloadReference(a.url, target, signal);
          const name =
            path.basename(new URL(ref.url).pathname).slice(0, 160) ||
            "reference.mp4";
          stage = await media.stageGraphic(target, name, signal);
          (state.references ??= []).push({
            media: stage.m.id,
            url: ref.url,
            sha256: stage.link.hash,
            bytes: ref.bytes,
          });
          info = { media: stage.m.id, source: ref.url, bytes: ref.bytes };
        } finally {
          await fs.rm(dir, { force: true, recursive: true });
        }
        break;
      }
      case "board": {
        newId(state.boards, a.id);
        const sources = a.sources.length ? a.sources : a.reference;
        if (sources.length) {
          if (a.scenes)
            throw Error(
              "Список текстовых сцен применяется к раскадровке без исходников",
            );
          state.boards.push(
            await direct(
              p,
              { ...a, sources },
              await media.sources(p, signal),
              signal,
            ),
          );
        } else {
          if (a.route !== "brief")
            throw Error(
              "Для реконструкции выберите референс или исходные планы",
            );
          const b = scriptBoard(p, a, "slate");
          // A neutral 16:9 PNG provides replaceable picture handles; each slate title is a native editable clip.
          const dir = await fs.mkdtemp(path.join(tmpdir(), "cha-storyboard-"));
          try {
            const file = path.join(dir, "slate.png");
            await fs.writeFile(
              file,
              Buffer.from(
                "iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAIAAAC0SDtlAAAAE0lEQVR4nGMQkVUjCTGMahgUGgAgxzDxQTZVYwAAAABJRU5ErkJggg==",
                "base64",
              ),
            );
            stage = await media.stageGraphic(
              file,
              "Раскадровка · " + a.name.slice(0, 120) + ".png",
              signal,
            );
          } finally {
            await fs.rm(dir, { recursive: true, force: true });
          }
          for (const s of b.shots) s.source.media = stage.m.id;
          state.boards.push(b);
        }
        info = { board: a.id, shots: state.boards.at(-1)!.shots.length };
        break;
      }
      case "captureBoard":
        newId(state.boards, a.id);
        state.boards.push(capture(p, a));
        info = { board: a.id };
        break;
      case "templateBoard": {
        newId(state.boards, a.id);
        if (a.sources && a.sources.length !== a.template.shots.length)
          throw Error("Нужен исходный диапазон для каждого плана");
        const b = {
          ...a.template,
          name: a.name,
          id: a.id,
          origin: a.template.origin ?? a.template.id,
          route: "fromTemplate" as const,
          sequence: undefined,
          fps: p.timeline.fps,
        };
        b.shots = b.shots.map((s, i) => {
          const source = a.sources?.[i] ?? s.source;
          checkedSpan(p, source);
          return {
            ...s,
            id: randomUUID(),
            source,
            reference:
              s.reference && p.media.some((m) => m.id === s.reference!.media)
                ? s.reference
                : undefined,
          };
        });
        b.reference = b.reference.filter((s) =>
          p.media.some((m) => m.id === s.media),
        );
        state.boards.push(b);
        info = { board: b.id };
        break;
      }
      case "shot":
        timeline = patchShot(p, getItem(state.boards, a.board), a.id, a.patch);
        info = { board: a.board, shot: a.id };
        break;
      case "order":
        timeline = reorder(p, getItem(state.boards, a.board), a.shots);
        info = { board: a.board };
        break;
      case "assemble": {
        const b = getItem(state.boards, a.board);
        timeline = assembleBoard(p, b, a.sequence ?? randomUUID());
        info = { board: b.id, sequence: b.sequence };
        break;
      }
      case "transcriptImport": {
        newId(state.editions, a.id);
        const v = await importEdition(p, a, editorial);
        if (!v.edition) return { revision: p.revision, ...v };
        state.editions.push(v.edition);
        info = { edition: a.id, segments: v.edition.segments.length };
        break;
      }
      case "transcriptEdit": {
        const e = getItem(state.editions, a.id);
        editEdition(p, e, a);
        propagateEdition(timeline, e);
        info = { edition: e.id, editionRevision: e.revision };
        break;
      }
      case "translate": {
        const prior = state.editions.find((e) => e.id === a.id),
          e = translated(getItem(state.editions, a.from), prior, a);
        if (prior) Object.assign(prior, e);
        else state.editions.push(e);
        propagateEdition(timeline, e);
        info = { edition: e.id, editionRevision: e.revision };
        break;
      }
      case "captionMap":
        bindCaptions(timeline, state.editions, a);
        info = {
          track: a.track,
          cues: timeline.clips.filter((c) => c.track === a.track).length,
        };
        break;
      case "phrases": {
        newId(state.boards, a.id);
        const b: ProductionState["boards"][number] = {
          id: a.id,
          name: a.name,
          fps: timeline.fps,
          brief: "Монтаж по репликам",
          route: "brief",
          reference: [],
          shots: a.selections.map((item) => {
            const e = getItem(state.editions, item.edition),
              s = getItem(e.segments, item.segment);
            if (s.start === undefined || s.end === undefined)
              throw Error("У реплики отсутствуют тайминги");
            const shot = newShot({
              media: e.media,
              first: Math.round(s.start! * timeline.fps),
              last: Math.round(s.end! * timeline.fps),
            });
            shot.sound = e.id + "/" + s.id;
            return shot;
          }),
        };
        state.boards.push(b);
        timeline = assembleBoard(p, b, randomUUID());
        info = { board: b.id, sequence: b.sequence };
        break;
      }
      case "reframe": {
        const r = reframe(p, timeline, a.cover, a.adaptMotion);
        timeline = r.timeline;
        info = { adjusted: r.adjusted, skipped: r.skipped };
        break;
      }
      case "scenarioStart":
        newId(state.runs, a.id);
        state.runs.push(startRun(a));
        info = { run: a.id };
        break;
      case "scenarioStep":
        changeRun(p, getItem(state.runs, a.run), a, store);
        info = { run: a.run, step: a.step };
        break;
    }
    let used = false;
    try {
      return db.transaction(() => {
        const again = receipt();
        if (again) return again;
        if (store.status(id).revision !== a.revision) throw new Conflict();
        let revision = a.revision,
          target = id;
        if (a.action === "manage") {
          if (a.mode === "duplicate") {
            const root =
              (
                db.prepare("SELECT root FROM variants WHERE id=?").get(id) as
                  { root: string } | undefined
              )?.root ?? id;
            const copy = store.variant(
              root,
              id,
              a.revision,
              a.name ?? p.timeline.name.slice(0, 145) + " · Копия",
            );
            target = copy.id;
            revision = copy.revision;
            info = { project: target };
          } else if (a.mode === "rename") {
            if (!a.name) throw Error("Укажите имя");
            if (timeline.sequences) timeline.sequences.projectName = a.name;
            else timeline.name = a.name;
          } else {
            store.archive(id, a.mode === "trash", a.revision);
            revision = store.status(id).revision;
          }
        }
        if (a.action === "platform") {
          const profile = registry.platforms.find((v) => v.id === a.platform);
          if (!profile) throw Error("Площадка отсутствует в реестре");
          const [w, h] = a.aspect.split(":").map(Number),
            edge = a.shortEdge ?? Math.min(profile.width, profile.height),
            dim = (s: number) =>
              Math.max(64, 2 * Math.round((edge * s) / Math.min(w, h) / 2));
          const parent = db
            .prepare("SELECT root FROM variants WHERE id=?")
            .get(id) as { root: string } | undefined;
          const v = store.variant(parent?.root ?? id, id, a.revision, a.name, {
            width: dim(w),
            height: dim(h),
          });
          target = v.id;
          revision = v.revision;
          timeline = v.timeline;
          if (timeline.sequences) timeline.sequences.projectName = a.name;
          const framed = reframe(v, timeline, a.cover, a.cover);
          timeline = framed.timeline;

          state.origin = {
            project: id,
            revision: a.revision,
            sequence: sequenceId(p.timeline),
            platform: a.platform,
            aspect: a.aspect,
          };
          info = {
            project: target,
            sourceRevision: a.revision,
            origin: state.origin,
            width: dim(w),
            height: dim(h),
            adjusted: framed.adjusted,
            skipped: framed.skipped,
          };
        }
        if (stage) {
          store.addMedia(id, stage.m);
          store.setLink(id, stage.m.id, stage.link);
          revision++;
        }
        if (a.action !== "manage" || a.mode === "rename") {
          validateSavedTimeline(timeline, p.media);
          cat.production = productionState.parse(state);
          revision = store.saveTimeline(
            target,
            revision,
            timeline,
            "CHA · " + a.action,
            cat,
          ).revision;
        }
        const result = { revision, ...info };
        db.prepare("INSERT INTO production_receipts VALUES(?,?,?,?)").run(
          id,
          token,
          digest,
          JSON.stringify(result),
        );
        used = true;
        return result;
      })();
    } finally {
      if (stage && !used) await stage.discard();
      if (used) {
        changed(id);
        if (info.project && info.project !== id) changed(info.project);
      }
    }
  }
  return { run, file };
}
