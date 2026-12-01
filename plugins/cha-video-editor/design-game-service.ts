import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import type { Project, Operation } from "./model.ts";
import type { projectStore } from "./store.ts";
import { Conflict } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import { exportTimeline } from "./engine.ts";
import { atSequence, sequenceId } from "./sequences.ts";
import { mediaFrameCount } from "./timebase.ts";
import { studioRequest, type StudioRequest } from "./design-game-api.ts";
import {
  studioMime,
  emptyInteractive,
  studioEditorPath,
  studioModes,
  isStudioText,
  type InteractiveOp,
  type InteractiveWorkspace,
  type StudioBlob,
  type StudioObject,
  type StudioVersion,
} from "./design-game.ts";
import {
  studioHtml,
  decodeFiles,
  staticCsp,
  type StudioFiles,
} from "./design-game-html.ts";
import {
  newSources,
  packBlobs,
  parseStudioZip,
  unpackStudio,
  sourceZip,
  designCatalog,
  isGame,
} from "./design-game-assets.ts";
import {
  designRender,
  simulateGame,
  playtest,
  captureTrailer,
  roomsHtml,
} from "./design-game-capture.ts";
import { z } from "zod";
import {
  externalChanges,
  externalCheckout,
  localEditors,
} from "./design-game-external.ts";
export { studioRequest };
type Store = ReturnType<typeof projectStore>;
type Media = ReturnType<typeof mediaService>;
type RecordJob = {
  id: string;
  project: string;
  object: string;
  source: string;
  status: "running" | "done" | "failed" | "cancelled";
  progress: number;
  message?: string;
  sequence?: string;
  artifact?: string;
  media?: string;
  clips?: string[];
};
const summary = (o: StudioObject) => ({
  id: o.id,
  title: o.title,
  kind: o.kind,
  scenario: o.scenario,
  head: o.head,
  trash: o.trash,
  status: o.status,
  metadata: o.metadata,
  cover: o.cover,
  publishVersion: o.publishVersion,
  versions: o.versions.length,
});
const fromInput = (
  files: { path: string; content: string; encoding: "base64" | "text" }[],
): StudioFiles => {
  const out: StudioFiles = new Map();
  for (const f of files) {
    if (out.has(f.path)) throw Error("Повторяющийся путь: " + f.path);
    out.set(
      f.path,
      Buffer.from(f.content, f.encoding === "text" ? "utf8" : "base64"),
    );
  }
  return out;
};
const studioEdit = (edit: InteractiveOp["edit"]): InteractiveOp => ({
  op: "interactive",
  edit,
});
function find(w: InteractiveWorkspace, id: string, v?: string) {
  const o = w.objects.find((o) => o.id === id);
  if (!o) throw Error("Объект отсутствует");
  const version = o.versions.find((n) => n.id === (v ?? o.head));
  if (!version) throw Error("Версия объекта отсутствует");
  return { o, v: version };
}
const timestamp = () => new Date().toISOString();
function newVersion(
  files: Record<string, string>,
  entry: string,
  summary: string,
  origin: string,
): StudioVersion {
  return {
    id: randomUUID(),
    created: timestamp(),
    summary,
    origin,
    files,
    entry,
  };
}

export function createInteractiveService(
  store: Store,
  media: Media,
  pluginRoot: () => Promise<string | undefined>,
  dataDir: string,
  changed: (id: string) => void,
) {
  const artifacts = path.join(dataDir, "studio-artifacts"),
    jobs = path.join(dataDir, "studio-jobs");
  const active = new Map<string, { abort: AbortController; job: RecordJob }>(),
    inflight = new Map<string, Promise<any>>();
  const root = async () =>
    (await pluginRoot()) ?? path.dirname(fileURLToPath(import.meta.url));
  const persist = async (file: string, value: unknown) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + "-" + randomUUID() + ".tmp";
    await fs.writeFile(tmp, JSON.stringify(value));
    await fs.rename(tmp, file);
  };
  async function putArtifact(pid: string, name: string, bytes: Buffer) {
    const id = randomUUID(),
      dir = path.join(artifacts, pid, id);
    await fs.mkdir(dir, { recursive: true });
    try {
      const filename = name.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-180);
      await fs.writeFile(path.join(dir, filename), bytes);
      await persist(path.join(dir, "meta.json"), {
        name: filename,
        mime: studioMime(filename),
        bytes: bytes.length,
      });
      return {
        id,
        filename,
        mime: studioMime(filename),
        bytes: bytes.length,
        url:
          "/api/v1/plugins/cha-video-editor/http/studio-output?" +
          new URLSearchParams({ project: pid, id }),
      };
    } catch (e) {
      await fs.rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
  async function artifact(pid: string, id: string) {
    z.uuid().parse(pid);
    z.uuid().parse(id);
    const dir = path.join(artifacts, pid, id),
      m = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8"));
    return { file: path.join(dir, m.name), mime: m.mime, download: m.name };
  }
  async function storedJob(pid: string, id: string) {
    const live = active.get(id);
    if (live && live.job.project === pid) return live.job;
    const file = path.join(jobs, pid, id + ".json");
    const j = JSON.parse(await fs.readFile(file, "utf8")) as RecordJob;
    if (j.status === "running") {
      j.status = "failed";
      j.message = "Рендер прерван перезапуском BB";
      await persist(file, j);
    }
    return j;
  }
  async function importMedia(pid: string, file: string, signal: AbortSignal) {
    const job = await media.importLocal(pid, file);
    for (let i = 0; i < 1500; i++) {
      signal.throwIfAborted();
      const p = store.get(pid),
        m = p.media.find((v) => v.id === job.id);
      if (m) return m;
      const failed = (
        media.imports(pid) as { id: string; state: string; error?: string }[]
      ).find((v) => v.id === job.id && v.state === "failed");
      if (failed) throw Error(failed.error ?? "Ошибка импорта в медиатеку");
      await delay(200, undefined, { signal });
    }
    throw Error("Истекло время подготовки исходника");
  }
  async function trailerWork(
    pid: string,
    job: RecordJob,
    o: StudioObject,
    html: string,
    signal: AbortSignal,
  ) {
    const scratch = path.join(jobs, pid, job.id);
    await fs.mkdir(scratch, { recursive: true });
    try {
      const portrait = o.metadata.orientation === "portrait",
        w = portrait ? 360 : 640,
        h = portrait ? 640 : 360;
      const takes = await captureTrailer(
          html,
          w,
          h,
          scratch,
          signal,
          (n) => (job.progress = 0.68 * n),
        ),
        clips = [];
      for (const take of takes)
        clips.push(await importMedia(pid, take, signal));
      const p = store.get(pid),
        seq = randomUUID(),
        base = sequenceId(p.timeline),
        fps = p.timeline.fps,
        pad = Math.round(fps * 2);
      let at = pad;
      const ops: Operation[] = [
        {
          op: "sequence",
          edit: { action: "create", id: seq, name: o.title + " · Трейлер" },
        },
        { op: "sequence", edit: { action: "open", id: seq } },
        { op: "settings", patch: { width: w, height: h } },
        {
          op: "add",
          clip: {
            id: randomUUID(),
            track: "t1",
            text: o.title,
            start: 0,
            duration: pad,
          },
        },
      ];
      for (const m of clips) {
        const duration = mediaFrameCount(m, p.timeline);
        ops.push({
          op: "add",
          clip: {
            id: randomUUID(),
            track: "v1",
            media: m.id,
            start: at,
            duration,
            fit: "cover",
          },
        });
        at += duration;
      }
      ops.push(
        {
          op: "add",
          clip: {
            id: randomUUID(),
            track: "t1",
            text: "Играть · " + o.title,
            start: at,
            duration: pad,
          },
        },
        { op: "sequence", edit: { action: "open", id: base } },
      );
      const saved = store.edit(
        pid,
        p.revision,
        "Создать секвенцию трейлера",
        ops,
      );
      changed(pid);
      job.sequence = seq;
      job.clips = clips.map((c) => c.id);
      const movie = path.join(scratch, "trailer.mp4");
      await exportTimeline(
        { ...saved, timeline: atSequence(saved.timeline, seq) },
        await media.sources(saved, signal),
        movie,
        "mp4",
        (v) => (job.progress = 0.68 + 0.3 * v),
        signal,
      );
      const result = await putArtifact(
        pid,
        o.title + "-trailer.mp4",
        await fs.readFile(movie),
      );
      job.artifact = result.id;
      job.media = (
        await importMedia(pid, (await artifact(pid, result.id)).file, signal)
      ).id;
      job.status = "done";
      job.progress = 1;
    } catch (e) {
      job.status = signal.aborted ? "cancelled" : "failed";
      job.message = String((e as Error).message);
    } finally {
      await persist(path.join(jobs, pid, job.id + ".json"), job);
      active.delete(job.id);
      await fs.rm(scratch, { recursive: true, force: true });
      changed(pid);
    }
  }
  async function execute(
    pid: string,
    a: StudioRequest,
    signal: AbortSignal,
    author: string,
  ): Promise<any> {
    const p = store.get(pid),
      w = p.timeline.interactive ?? emptyInteractive(),
      rev = p.revision,
      home = await root(),
      receipt =
        "requestId" in a
          ? w.receipts?.find((r) => r.id === a.requestId)
          : undefined;
    const fingerprint =
      "requestId" in a
        ? createHash("sha256").update(JSON.stringify(a)).digest("hex")
        : "";
    if (receipt) {
      if (receipt.key !== fingerprint)
        throw Error("Этот requestId уже использован другой командой");
      return { ...receipt.result, revision: rev, replayed: true };
    }
    if (
      "revision" in a &&
      a.revision !== rev &&
      !(a.action === "write_files" && a.version)
    )
      throw new Conflict();
    function save(
      ops: InteractiveOp[],
      result: Record<string, string | number | boolean>,
      label: string,
    ) {
      if ("requestId" in a)
        ops.push(
          studioEdit({
            action: "receipt",
            id: a.requestId,
            key: fingerprint,
            result,
          }),
        );
      const next = store.edit(pid, rev, label, ops);
      changed(pid);
      return { ...result, revision: next.revision };
    }
    if (a.action === "editors")
      return { revision: rev, editors: await localEditors() };
    if (a.action === "catalog") return designCatalog(home, a);
    if (a.action === "list")
      return {
        revision: rev,
        objects: w.objects
          .filter(
            (o) =>
              o.trash === !!a.trash &&
              (!a.kind || o.kind === a.kind) &&
              (!a.published || !!o.publishVersion) &&
              (!a.query ||
                o.title.toLowerCase().includes(a.query.toLowerCase())),
          )
          .map(summary),
      };
    if (a.action === "comments")
      return {
        revision: rev,
        comments: w.comments.filter(
          (c) =>
            (!a.object || c.anchor.object === a.object) &&
            (!a.status || c.status === a.status),
        ),
      };
    if (a.action === "jobs") {
      const entries = await fs.readdir(path.join(jobs, pid)).catch((e) => {
        if (e.code === "ENOENT") return [];
        throw e;
      });
      const list = await Promise.all(
        entries
          .filter((f) => /^[a-f0-9-]{36}\.json$/.test(f))
          .map((f) => storedJob(pid, f.slice(0, -5))),
      );
      return {
        revision: rev,
        jobs: list.filter((j) => !a.object || j.object === a.object),
      };
    }
    if (a.action === "job") {
      const j = await storedJob(pid, a.job);
      if (a.command === "cancel" && j.status === "running")
        active.get(j.id)?.abort.abort();
      return { ...j, revision: rev };
    }
    if (a.action === "create" || a.action === "import") {
      let files: StudioFiles,
        entry: string,
        scenario: StudioScenarioAlias,
        title = a.title,
        prior: ReturnType<typeof unpackStudio>["previous"],
        metadata: StudioObject["metadata"] = {};
      if (a.action === "create") {
        ({ files, entry } = await newSources(home, a));
        scenario = a.scenario;
        metadata = a.metadata ?? {};
      } else {
        const imp = a.uploadId
          ? await media.consumeUpload(pid, a.uploadId, async (f) =>
              parseStudioZip(await fs.readFile(f)),
            )
          : a.archive
            ? parseStudioZip(Buffer.from(a.archive, "base64"))
            : unpackStudio(fromInput(a.files ?? []));
        ({ files, entry, scenario, previous: prior } = imp);
        title ??= imp.title ?? "Импортированный проект";
        metadata = prior?.object.metadata ?? {};
      }
      const id = randomUUID(),
        { blobs, refs } = packBlobs(files),
        v = newVersion(
          refs,
          entry,
          a.action === "create" ? "Исходный проект" : "Импорт исходников",
          a.action === "create" ? "OpenMotion 05a28737" : "ZIP / папка",
        );
      const o: StudioObject = {
        id,
        title: title!,
        kind: isGame(scenario) ? "game" : "design",
        scenario,
        head: v.id,
        versions: [...(prior?.object.versions ?? []), v],
        cover: prior?.object.cover && files.has(prior.object.cover) ? prior.object.cover : undefined,
        status: prior?.object.status==="published"?"ready":prior?.object.status??"building",
        trash: false,
        metadata,
      };
      const ops = [
        studioEdit({
          action: "save",
          object: o,
          blobs: { ...prior?.blobs, ...blobs },
        }),
      ];
      for (const c of prior?.comments ?? [])
        ops.push(
          studioEdit({
            action: "comment",
            comment: {
              ...c,
              id: randomUUID(),
              anchor: { ...c.anchor, object: id },
            },
          }),
        );
      return save(
        ops,
        { object: id, version: v.id },
        "Создать интерактивный объект",
      );
    }
    if (a.action === "comment") {
      const id = randomUUID();
      return save(
        [
          studioEdit({
            action: "comment",
            comment: {
              id,
              anchor: a.anchor,
              text: a.text,
              status: "open",
              author,
              sourceRevision: rev,
              revision: 1,
              created: timestamp(),
            },
          }),
        ],
        { comment: id },
        "Добавить замечание",
      );
    }
    if (a.action === "review") {
      const c = w.comments.find((c) => c.id === a.id);
      if (!c || c.revision !== a.commentRevision) throw new Conflict();
      const edit =
        a.command === "delete"
          ? studioEdit({ action: "removeComment", id: c.id })
          : studioEdit({
              action: "comment",
              comment: {
                ...c,
                revision: c.revision + 1,
                status:
                  a.command === "resolve"
                    ? "resolved"
                    : a.command === "reopen"
                      ? "open"
                      : c.status,
                text: a.command === "text" ? (a.text ?? c.text) : c.text,
              },
            });
      return save([edit], { comment: c.id }, "Обновить замечание");
    }
    if (a.action === "import_result") {
      const f = await artifact(pid, a.artifact);
      if (!/^(image\/(?:png|jpeg|webp)|video\/mp4)$/.test(f.mime))
        throw Error("В медиатеку принимаются изображение либо MP4");
      const m = await importMedia(pid, f.file, signal),
        latest = store.get(pid);
      store.edit(pid, latest.revision, "Готовый файл в медиатеке", [
        studioEdit({
          action: "receipt",
          id: a.requestId,
          key: fingerprint,
          result: { media: m.id },
        }),
      ]);
      changed(pid);
      return { media: m.id, revision: store.get(pid).revision };
    }
    const { o, v } = find(w, a.object, "version" in a ? a.version : undefined),
      files = decodeFiles(w, v),
      doc = () => studioHtml(home, files, v.entry),
      object = (
        newObject: StudioObject,
        extra: Record<string, StudioBlob> = {},
        result: Record<string, string | number | boolean> = {},
      ) =>
        save(
          [studioEdit({ action: "save", object: newObject, blobs: extra })],
          { object: newObject.id, version: newObject.head, ...result },
          "Правка " + newObject.title,
        );
    if (a.action === "open_in") {
      const working = await externalCheckout(
        dataDir,
        pid,
        o.id,
        v.id,
        files,
        a.editor,
      );
      return save(
        [],
        { ...working, object: o.id, version: v.id },
        "Открыть рабочую копию",
      );
    }
    if (a.action === "checkin") {
      const changes = await externalChanges(dataDir, pid, a.checkout);
      if (changes.object !== o.id) throw Error("Копия другого объекта");
      const base = find(w, o.id, changes.version).v,
        { blobs, refs } = packBlobs(changes.files),
        conflict = o.head !== base.id,
        next = newVersion(
          refs,
          base.entry,
          a.summary ?? "Правка во внешнем редакторе",
          author,
        );
      next.conflict = conflict;
      return object(
        {
          ...o,
          head: conflict ? o.head : next.id,
          versions: [...o.versions, next],
        },
        blobs,
        { savedVersion: next.id, conflict },
      );
    }
    const size = {
      width:
        o.metadata.orientation === "portrait" ||
        o.scenario === "mobile-app" ||
        o.scenario === "arcade-2d"
          ? 390
          : 1280,
      height:
        o.metadata.orientation === "portrait" ||
        o.scenario === "mobile-app" ||
        o.scenario === "arcade-2d"
          ? 844
          : 720,
    };
    if (a.action === "get")
      return {
        revision: rev,
        object: summary(o),
        editorUrl: studioEditorPath(pid, o),
        entry: v.entry,
        version: v.id,
        files: Object.entries(v.files).map(([path, sha]) => ({
          path,
          sha,
          bytes: files.get(path)!.length,
          editable: isStudioText(path),
        })),
        openComments: w.comments.filter(
          (c) => c.anchor.object === o.id && c.status === "open",
        ).length,
      };
    if (a.action === "versions")
      return {
        revision: rev,
        versions: o.versions.map(({ files, ...v }) => ({
          ...v,
          files: Object.keys(files).length,
        })),
        head: o.head,
      };
    if (a.action === "read_file") {
      const file = files.get(a.path);
      if (!file) throw Error("Файл отсутствует");
      if (!isStudioText(a.path))
        return {
          revision: rev,
          version: v.id,
          mime: studioMime(a.path),
          bytes: file.length,
          sha: v.files[a.path],
        };
      const t = file.toString();
      return {
        revision: rev,
        version: v.id,
        content: t.slice(a.offset, a.offset + a.limit),
        length: t.length,
        nextOffset: a.offset + a.limit < t.length ? a.offset + a.limit : null,
      };
    }
    if (a.action === "preview") {
      const h = await studioHtml(home, files, a.path ?? v.entry);
      return {
        html: a.seats && a.seats > 1 ? roomsHtml(h, a.seats) : h,
        revision: rev,
        version: v.id,
        ...size,
      };
    }
    if (a.action === "handoff") {
      const notes = w.comments.filter(
        (c) => c.anchor.object === o.id && c.status === "open",
      );
      return {
        revision: rev,
        editorUrl: studioEditorPath(pid, o),
        text:
          "Проект " +
          p.timeline.name +
          ", " +
          o.title +
          " (" +
          o.id +
          "), исходная версия " +
          v.id +
          ". Прочитай cha_ve_studio get/read_file, сохрани адресную правку через write_files и сверь preview. " +
          (a.comments
            ? notes
                .map(
                  (c) =>
                    c.id + " · " + c.text + " · " + JSON.stringify(c.anchor),
                )
                .join("\n")
            : ""),
      };
    }
    if (a.action === "write_files" || a.action === "import_asset") {
      if (o.trash) throw Error("Восстановите объект из корзины");
      if (a.action === "import_asset") {
        const m = p.media.find((m) => m.id === a.media);
        if (!m) throw Error("Исходник отсутствует в библиотеке");
        const f = (await media.sources(p, signal))(m.id);
        if ((await fs.stat(f)).size > 25e6) throw Error("Файл больше 25 МБ");
        files.set(a.path, await fs.readFile(f));
      } else {
        for (const k of a.deletes ?? []) files.delete(k);
        for (const [k, b] of fromInput(a.files)) files.set(k, b);
      }
      const { blobs, refs } = packBlobs(files),
        draft = newVersion(
          refs,
          (a.action === "write_files" && a.entry) || v.entry,
          a.action === "write_files"
            ? (a.summary ?? "Правка файлов")
            : "Импорт исходника",
          author,
        ),
        conflict = v.id !== o.head;
      if (conflict) draft.conflict = true;
      return object(
        {
          ...o,
          head: conflict ? o.head : draft.id,
          versions: [...o.versions, draft],
          status: conflict ? o.status : "building",
        },
        blobs,
        { savedVersion: draft.id, conflict },
      );
    }
    if (a.action === "restore_version") {
      const next = {
        ...v,
        id: randomUUID(),
        created: timestamp(),
        summary: "Восстановлено из " + v.id,
        origin: author,
        conflict: false,
      };
      return object({
        ...o,
        versions: [...o.versions, next],
        head: next.id,
        status: "building",
      });
    }
    if (a.action === "organize") {
      if (a.command === "delete")
        return save(
          [studioEdit({ action: "remove", id: o.id })],
          { deleted: o.id },
          "Удалить объект из корзины",
        );
      if (a.command === "duplicate")
        return object({
          ...o,
          id: randomUUID(),
          title: a.title ?? o.title + " · копия",
          trash: false,
          publishVersion: undefined,
          status: "building",
        });
      return object({
        ...o,
        title: a.command === "rename" ? (a.title ?? o.title) : o.title,
        trash:
          a.command === "trash"
            ? true
            : a.command === "restore"
              ? false
              : o.trash,
      });
    }
    if (a.action === "metadata")
      return object({
        ...o,
        title: a.title ?? o.title,
        metadata: {
          ...o.metadata,
          ...a.metadata,
          i18n: { ...o.metadata.i18n, ...a.metadata.i18n },
        },
      });
    if (a.action === "status") return object({ ...o, status: a.status });
    if (a.action === "export") {
      const data =
        a.format === "open-design" || a.format === "zip"
          ? sourceZip(w, o, v, a.format === "open-design")
          : a.format === "html"
            ? Buffer.from(await doc())
            : await designRender(
                home,
                await doc(),
                a.format,
                a.width ?? size.width,
                a.height ?? size.height,
                signal,
              );
      return {
        revision: rev,
        version: v.id,
        artifact: await putArtifact(
          pid,
          o.title +
            "." +
            (a.format === "open-design" ? "opendesign.zip" : a.format),
          data,
        ),
      };
    }
    if (o.kind !== "game") throw Error("Выберите игровой объект");
    if (a.action === "simulate")
      return {
        revision: rev,
        version: v.id,
        ...(await simulateGame(
          home,
          files,
          a.players,
          a.scripts,
          a.maxTicks,
          signal,
        )),
      };
    async function validation() {
      const errors: string[] = [],
        warnings: string[] = [];
      try {
        await doc();
        if (files.has("logic.js"))
          await simulateGame(home, files, 1, "idle", 50, signal);
        else
          warnings.push("Внешняя игра не объявляет детерминированный logic.js");
      } catch (e) {
        errors.push(String((e as Error).message));
      }
      if (!o.cover) warnings.push("Обложка ещё не сохранена");
      for (const p of [
        "design/plan.md",
        "design/assets.csv",
        "design/verification.md",
      ])
        if (!files.has(p)) warnings.push("В пакете отсутствует " + p);
      return { ok: !errors.length, errors, warnings };
    }
    if (a.action === "validate")
      return { revision: rev, version: v.id, ...(await validation()) };
    if (a.action === "playtest" || a.action === "capture_cover") {
      const cover = a.action === "capture_cover",
        opts = cover
          ? {
              width: o.metadata.orientation === "portrait" ? 720 : 1280,
              height: o.metadata.orientation === "portrait" ? 1280 : 720,
              clients: 1,
              scripts: [a.actions],
              durationMs: a.delayMs,
              movementThreshold: 0,
            }
          : {
              ...size,
              clients: a.clients,
              scripts: a.scripts,
              durationMs: a.durationMs,
              movementThreshold: a.movementThreshold,
              phase: a.expectedPhase,
            },
        test = await playtest(await doc(), opts, signal);
      const pic = await putArtifact(
        pid,
        o.title + (cover ? "-cover" : "-playtest") + ".png",
        test.screenshot,
      );
      if (cover) {
        if (test.errors.length) throw Error(test.errors.join("\n"));
        files.set("assets/cover.png", test.screenshot);
        const { blobs, refs } = packBlobs(files),
          next = newVersion(
            refs,
            v.entry,
            "Обложка из игрового просмотра",
            author,
          );
        return {
          ...object(
            {
              ...o,
              cover: "assets/cover.png",
              versions: [...o.versions, next],
              head: next.id,
            },
            blobs,
            { artifact: pic.id },
          ),
          url: pic.url,
        };
      }
      const { screenshot, ...details } = test;
      return { revision: rev, version: v.id, ...details, artifact: pic };
    }
    if (a.action === "publish") {
      if (o.trash || !["ready", "published"].includes(o.status))
        throw Error("Перед публикацией установите состояние «Готово»");
      const valid = await validation();
      if (!valid.ok) throw Error(valid.errors.join("\n"));
      const url =
        "/api/v1/plugins/cha-video-editor/http/studio-play?" +
        new URLSearchParams({ project: pid, object: o.id });
      return {
        ...object(
          { ...o, publishVersion: v.id, status: "published" },
          {},
          { url },
        ),
        warnings: valid.warnings,
      };
    }
    if (a.action === "trailer") {
      if (!["ready", "published"].includes(o.status))
        throw Error("Трейлер записывается для готовой игры");
      const running = [...active.values()].find(
        (x) =>
          x.job.project === pid &&
          x.job.object === o.id &&
          x.job.source === v.id,
      );
      if (running) return { revision: rev, job: running.job.id };
      const html = await doc(),
        job: RecordJob = {
          id: randomUUID(),
          project: pid,
          object: o.id,
          source: v.id,
          status: "running",
          progress: 0,
        },
        abort = new AbortController();
      const result = save([], { job: job.id }, "Записать трейлер игры");
      await persist(path.join(jobs, pid, job.id + ".json"), job);
      active.set(job.id, { abort, job });
      void trailerWork(pid, job, o, html, abort.signal);
      return result;
    }
    throw Error("Неизвестное действие студии");
  }
  async function run(
    pid: string,
    input: unknown,
    signal: AbortSignal,
    author = "CHA-ve",
  ) {
    const a = studioRequest.parse(input);
    if (!("requestId" in a)) return execute(pid, a, signal, author);
    const key =
      pid +
      "/" +
      a.requestId +
      "/" +
      createHash("sha256").update(JSON.stringify(a)).digest("hex");
    let task = inflight.get(key);
    if (!task) {
      task = execute(pid, a, signal, author)
        .catch((e) => {
          if (e instanceof Conflict && a.action === "write_files" && a.version)
            return execute(pid, a, signal, author);
          throw e;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, task);
    }
    return task;
  }
  async function published(pid: string, id: string) {
    const p = store.get(pid),
      w = p.timeline.interactive ?? emptyInteractive(),
      { o } = find(w, id);
    if (!o.publishVersion || o.trash) throw Error("Публикация отсутствует");
    const v = o.versions.find((n) => n.id === o.publishVersion)!;
    const html = await studioHtml(await root(), decodeFiles(w, v), v.entry);
    return new Response(html, {
      headers: {
        "Content-Type": "text/html;charset=utf-8",
        "Content-Security-Policy": "sandbox allow-scripts; " + staticCsp,
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return {
    run,
    artifact,
    published,
    dispose() {
      for (const j of active.values()) j.abort.abort();
    },
  };
}
type StudioScenarioAlias = (typeof studioModes)[number];
