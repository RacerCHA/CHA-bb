import type { BbPluginApi } from "@get-bb/plugin-sdk";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Media, Project, Timeline, Operation } from "./model.ts";
import { endFrame } from "./model.ts";
import { emptyCatalog } from "./pool-model.ts";
import { Conflict, type projectStore } from "./store.ts";
import type { mediaService } from "./media-service.ts";
import {
  applyOperations,
  newTimeline,
  validateSavedTimeline,
} from "./timeline.ts";
import { attachSequence } from "./conform.ts";
import {
  sequenceMap,
  sequenceId,
  atSequence,
  checkSequences,
} from "./sequences.ts";
import { fonts } from "./typography.ts";
import {
  applyMotion,
  makeMotionDocument,
  readMotion,
  type MotionDocument,
} from "./motion-document.ts";
import {
  creativeAction,
  creativeStateSchema,
  emptyCreative,
  type Brand,
  type MotionPackage,
} from "./creative-library-model.ts";
import {
  normalizeComposition,
  resourcePolicy,
  type ExternalResource,
} from "./creative-library-rights.ts";
import { fetchRemote, readRemote } from "./creative-library-remote.ts";
import {
  openCatalog,
  catalogWith,
  digest,
  type CatalogItem,
} from "./creative-library-catalog.ts";
import {
  brandStudyHTML,
  brandTokens,
  studyLabels,
  extractBrand,
  makeBrand,
  publicResource,
} from "./creative-library-brand.ts";
import {
  createPackage,
  extKey,
  imported,
  readPackage,
  zipFiles,
  type PackageManifest,
} from "./creative-library-package.ts";
import { loadCatalogFont } from "./creative-library-font.ts";
import {
  creativeProviders,
  generationQueue,
  safeFrame,
  audioDescription,
} from "./creative-library-providers.ts";
export { creativeMigration } from "./creative-library-providers.ts";

type DB = ReturnType<BbPluginApi["storage"]["database"]>;
type Stage = Awaited<
  ReturnType<ReturnType<typeof mediaService>["stageGraphic"]>
>;
type Part = { b: Buffer; role: PackageManifest["files"][number]["role"] };
const escape = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
const mime = (f: string) =>
  ({
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".otf": "font/otf",
    ".ttf": "font/ttf",
    ".zip": "application/zip",
  })[path.extname(f)] ?? "application/octet-stream";
const strings = (x: unknown) =>
  Array.isArray(x)
    ? x
        .map((s) => (typeof s === "string" ? s : JSON.stringify(s)))
        .filter((s) => typeof s === "string")
        .map((s) => s.slice(0, 3000))
        .slice(0, 40)
    : x && typeof x === "object"
      ? Object.entries(x)
          .map(
            ([k, v]) =>
              k +
              ": " +
              (typeof v === "string" ? v : JSON.stringify(v)).slice(0, 300),
          )
          .slice(0, 40)
      : [];
function catalogBrand(item: CatalogItem): Brand {
  if (!item.brand) throw Error("В карточке нет бренд-кита");
  const sample = item.brand,
    b = makeBrand(item.id, item.name);
  b.catalogId = item.id;
  b.style = { ...b.style, ...sample.style };
  b.palette = (item.colors ?? b.palette).filter((c) =>
    /^#[a-f0-9]{6}$/i.test(c),
  );
  b.spacing = strings(sample.spacing);
  b.hierarchy = strings(sample.typography);
  b.components = strings(sample.components);
  b.rules = strings(sample.gradients);
  b.sources = [
    {
      label: "OpenDesign · " + item.version,
      url: item.reference ?? item.origin,
      license: "Apache-2.0, MIT notices included",
    },
  ];
  return b;
}
function portableEntryHTML(
  text: string,
  sections: { id: string; start: number; end: number; label: string }[],
  w: number,
  h: number,
) {
  const body = sections
    .map(
      (s) =>
        `<section id="${escape(s.id)}" data-start="${s.start}" data-duration="${s.end - s.start}"><h1 id="text-${escape(s.id)}">${escape(s.label)}</h1></section>`,
    )
    .join("");
  return `<!doctype html><html><head><meta charset="utf-8"><style>:root{--brand-background:#181c23;--brand-foreground:#fff;--brand-accent:#f87b43}body{margin:0;color:var(--brand-foreground);font:700 ${Math.round(h * 0.1)}px Arial}main,section{position:absolute;inset:0}section{display:grid;align-content:center;padding:8%;background:var(--brand-background)}h1{font:inherit;border-left:.1em solid var(--brand-accent);padding-left:.4em}</style></head><body><main id="stage" data-composition-id="main" data-width="${w}" data-height="${h}">${body || `<h1 id="title">${escape(text)}</h1>`}</main></body></html>`;
}
function stateOf(p: Project) {
  return structuredClone(
    (
      p.catalog as typeof p.catalog & {
        creative?: ReturnType<typeof emptyCreative>;
      }
    )?.creative ?? emptyCreative(),
  );
}
export function creativeLibraryService(
  bb: BbPluginApi,
  db: DB,
  store: ReturnType<typeof projectStore>,
  media: ReturnType<typeof mediaService>,
  changed: (id: string) => void,
) {
  let catalogPromise: ReturnType<typeof openCatalog> | undefined;
  const localCatalog = () =>
    (catalogPromise ??= openCatalog(bb).catch((e) => {
      catalogPromise = undefined;
      throw e;
    }));
  const queue = generationQueue(
    bb,
    db,
    async (id) => {
      const p = store.get(id);
      return { get: await media.sources(p), media: p.media };
    },
    changed,
  );
  const cacheFile = async (
    p: string,
    id: string,
    slot: string,
    bytes: Buffer,
    suffix: string,
  ) => {
    const dir = path.join(queue.root, z.uuid().parse(p), "downloads");
    await fs.mkdir(dir, { recursive: true });
    const f = path.join(
      dir,
      digest(id + "\0" + slot + "\0" + digest(bytes)) + suffix,
    );
    try {
      await fs.writeFile(f, bytes, { flag: "wx" });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    return f;
  };
  async function run(id: string, input: unknown, signal: AbortSignal) {
    const a = creativeAction.parse(input),
      project = store.get(id),
      state = stateOf(project),
      base = project.catalog ?? emptyCatalog();
    const catalog = async () => {
      const local = await localCatalog();
      const own: CatalogItem[] = state.packages.map((p) => ({
        id: p.id,
        group: "project-package",
        name: p.name,
        version: p.version,
        description: "Сохранённый Motion Package · " + p.origin,
        mode: "package-local",
        origin: p.origin,
        tags: ["Motion Package", p.version],
        files: [],
        notices: [],
      }));
      if (!state.remoteCatalogs?.length && !own.length) return local;
      return catalogWith(
        local.root,
        {
          ...local.index,
          items: [
            ...local.index.items,
            ...(state.remoteCatalogs ?? []).flatMap(readRemote),
            ...own,
          ],
        },
        local.bytes,
      );
    };
    const saved = (
      next = project.timeline,
      actor = "Творческая библиотека",
      add: Stage[] = [],
    ) => {
      const checked = creativeStateSchema.parse(state);
      if (
        checked.packages.reduce((n, p) => n + p.archive.length, 0) >
        42 * 1024 * 1024
      )
        throw Error("Пакеты проекта превышают 42 МиБ");
      const p = db.transaction(() => {
        if (store.status(id).revision !== project.revision)
          throw new Conflict();
        for (const s of add) {
          store.addMedia(id, s.m);
          store.setLink(id, s.m.id, s.link);
        }
        return store.saveTimeline(id, store.status(id).revision, next, actor, {
          ...base,
          creative: checked,
        } as typeof base);
      })();
      changed(id);
      return p.revision;
    };
    const findBrand = (bid: string, version: number) => {
      const b = state.brands.find((v) => v.id === bid && v.version === version);
      if (!b) throw Error("Версия бренд-кита отсутствует");
      return b;
    };
    const findPack = async (key: string) => {
      const p = state.packages.find((v) => v.id === key);
      if (!p) throw Error("Motion Package отсутствует");
      if (digest(Buffer.from(p.archive, "base64")) !== p.digest)
        throw Error("Пакет повреждён");
      return imported(Buffer.from(p.archive, "base64"), p.origin, p.parent);
    };
    const addPack = (p: MotionPackage) => {
      const old = state.packages.find((m) => m.id === p.id);
      if (old && old.digest !== p.digest)
        throw Error("Эта версия уже существует с другим содержимым");
      if (!old) state.packages.push(p);
      return {
        id: p.id,
        version: p.version,
        sha256: p.digest,
        revision: old ? project.revision : saved(),
      };
    };
    if (a.action === "providers")
      return {
        ...(await creativeProviders(bb)),
        defaults: state.modelDefaults ?? {},
      };
    if (a.action === "status") return queue.status(id, a.id);
    if (a.action === "cancel") return queue.cancel(id, a.id);
    if (a.action === "list")
      return {
        revision: project.revision,
        remoteCatalogs: (state.remoteCatalogs ?? []).map(({ data, ...v }) => v),
        packages: state.packages.map(({ archive, ...v }) => v),
        brands: state.brands,
        versions: state.versions,
        pins: state.pins,
        jobs: queue.list(id),
      };
    if (a.action === "search" || a.action === "recommend") {
      const c = await catalog(),
        similar = a.action === "recommend" && a.id ? c.get(a.id) : undefined;
      const hits = c.search(
        a.query,
        a.action === "search" ? a.group : undefined,
        a.action === "search" ? a.mode : undefined,
        a.action === "search" ? a.collection : undefined,
        similar,
      );
      const start = a.action === "search" ? a.offset : 0;
      return {
        revision: c.index.revision,
        groups: Object.fromEntries(
          [...new Set(c.index.items.map((i) => i.group))].map((k) => [
            k,
            c.index.items.filter((i) => i.group === k).length,
          ]),
        ),
        total: hits.length,
        items: hits.slice(start, start + a.limit),
      };
    }
    if (a.action === "get") {
      const pack = state.packages.find((v) => v.id === a.id);
      if (pack) {
        const portable = await findPack(a.id);
        const { manifest, contents } = await readPackage(
          Buffer.from(portable.archive, "base64"),
        );
        if (a.file && !contents.has(a.file)) throw Error("Нет файла в пакете");
        if (a.version && a.version !== pack.version)
          throw Error("Версия пакета не совпала");
        const v = (await catalog()).get(pack.id, pack.version);
        return {
          ...v,
          files: manifest.files.map((f) => f.path),
          notices: [manifest.licenseFile],
          guide: manifest.motion,
          manifest,
          origin: pack.origin,
          sha256: portable.digest,
          text: a.file
            ? contents.get(a.file)!.toString().slice(0, 100000)
            : undefined,
        };
      }
      const c = await catalog(),
        v = c.get(a.id, a.version);
      const declared = v.external ?? [],
        remotes = (v.remote ?? []).flatMap((f) => {
          const r =
            f.path &&
            resourcePolicy(
              f.path,
              f.sha256,
              f.url,
              undefined,
              v.group === "remote-motion" || v.group === "motion",
            );
          return r ? [r] : [];
        });
      const externals = [...declared, ...remotes];
      const external = externals.find((r) => r.path === a.file);
      if (external)
        return {
          ...v,
          external: externals,
          resource: external,
          text:
            "Внешний ресурс: " +
            external.author +
            " · " +
            external.license +
            " · " +
            external.url,
        };
      if (a.file && v.group === "remote-motion") {
        const f = v.remote?.find((f) => f.path === a.file);
        if (
          !f ||
          !f.sha256 ||
          !a.file.match(/\.(html?|css|m?js|md|json|txt)$/i)
        )
          throw Error("Нет текстового исходника");
        const { body } = await publicResource(f.url, signal, 2 * 1024 * 1024);
        if (digest(body) !== f.sha256)
          throw Error("Исходник удалённого каталога изменился");
        return { ...v, text: body.toString().slice(0, 100000) };
      }
      if (a.file && ![...v.files, ...v.notices].includes(a.file))
        throw Error("Нет файла в выбранной версии");
      return {
        ...v,
        text: a.file
          ? (await c.bytes(a.file)).toString().slice(0, 100000)
          : undefined,
        external: externals,
        fileHashes: Object.fromEntries(
          [...v.files, ...v.notices].map((p) => [p, c.index.files[p]]),
        ),
      };
    }
    if (a.action === "packageVerify") {
      const pack = await findPack(a.id),
        v = await readPackage(Buffer.from(pack.archive, "base64"));
      return {
        id: pack.id,
        sha256: pack.digest,
        files: v.manifest.files,
        dependencies: v.manifest.dependencies,
        extends: v.manifest.extends,
        verified: true,
      };
    }
    if (a.action === "shelf") {
      const entries = store
        .list()
        .flatMap((row) => {
          const p = store.get(row.id),
            lib = stateOf(p);
          return lib.versions
            .filter((v) => !v.archived)
            .map((v) => ({
              project: p.id,
              projectName: row.name,
              version: v,
              name:
                v.label ??
                p.media.find((m) => m.id === v.media)?.name ??
                v.source,
            }));
        })
        .filter((v) =>
          [
            v.name,
            v.projectName,
            v.version.spec?.prompt ?? "",
            v.version.source,
          ]
            .join(" ")
            .toLowerCase()
            .includes(a.query.toLowerCase()),
        )
        .sort((x, y) => y.version.created.localeCompare(x.version.created));
      return {
        total: entries.length,
        items: entries.slice(a.offset, a.offset + a.limit),
      };
    }
    if (a.action === "uses") {
      if (!project.media.some((m) => m.id === a.media))
        throw Error("Исходник вне проекта");
      return {
        media: a.media,
        projects: store.list().flatMap((row) => {
          const p = store.get(row.id);
          const family = state.versions.find(
              (v) => v.media === a.media,
            )?.family,
            related = new Set([
              a.media,
              ...stateOf(p)
                .versions.filter(
                  (v) =>
                    v.family === family &&
                    v.id ===
                      state.versions.find((v) => v.media === a.media)?.id,
                )
                .map((v) => v.media),
            ]);
          const sequences = Object.entries(sequenceMap(p.timeline))
            .map(([id, t]) => ({
              id,
              name: t.name,
              clips: t.clips
                .filter(
                  (c) =>
                    (c.media && related.has(c.media)) ||
                    Object.values(c.motion?.assets ?? {}).some((v) =>
                      related.has(v),
                    ),
                )
                .map((c) => c.id),
            }))
            .filter((v) => v.clips.length);
          return sequences.length
            ? [{ id: p.id, name: row.name, sequences }]
            : [];
        }),
      };
    }
    if (a.action === "content") {
      const m = project.media.find((m) => m.id === a.media);
      if (!m) throw Error("Исходник вне проекта");
      const r = m.sourceTimebase ?? project.timeline.timebase,
        sec = r ? (a.frame * r.den) / r.num : a.frame / project.timeline.fps;
      if (m.kind !== "image" && sec >= m.seconds)
        throw Error("Кадр вне исходника");
      const temp = await fs.mkdtemp(
        path.join(path.dirname(db.name), ".creative-read-"),
      );
      try {
        const ext = a.type === "frame" ? ".png" : ".wav",
          f = path.join(temp, "sample" + ext);
        await safeFrame(
          (await media.sources(project, signal))(m.id),
          sec,
          f,
          signal,
          a.type,
          a.seconds,
        );
        const bytes = await fs.readFile(f),
          token = randomUUID();
        const dir = path.join(queue.root, id, "samples");
        await fs.mkdir(dir, { recursive: true });
        await fs.rename(f, path.join(dir, token + ext));
        return {
          id: token,
          slot: a.type,
          frame: a.frame,
          seconds: sec,
          sha256: digest(bytes),
          mime: mime(f),
          size: bytes.length,
          sourceUrl:
            "/creative-file?" +
            new URLSearchParams({ project: id, id: token, slot: a.type }),
          measurement:
            a.type === "audio"
              ? audioDescription(bytes)
              : {
                  width: bytes.readUInt32BE(16),
                  height: bytes.readUInt32BE(20),
                },
        };
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
    }
    if (a.action === "save") {
      const prev = state.versions.find((v) => v.job === a.id);
      if (prev) return { version: prev, revision: project.revision };
    }
    if (a.action === "submit") {
      const old = queue.list(id).find((v) => v.requestId === a.requestId);
      if (!old && a.revision !== project.revision) throw new Conflict();
      return queue.submit(id, a.requestId, a.spec);
    }
    if (a.revision !== project.revision) throw new Conflict();
    if (a.action === "modelDefault") {
      const defaults = (state.modelDefaults ??= {});
      if (a.provider === null) delete defaults[a.kind];
      else {
        const profile = (await creativeProviders(bb)).list.find(
          (p) => p.id === a.provider && p.kinds.includes(a.kind),
        );
        if (!profile?.available || !profile.model)
          throw Error("Подключение и модель для выбранной операции недоступны");
        defaults[a.kind] = { provider: profile.id, model: profile.model };
      }
      return { revision: saved(), defaults };
    }
    if (a.action === "versionEdit") {
      const version = state.versions.find((v) => v.id === a.id);
      if (!version) throw Error("Версия отсутствует");
      if (a.name) version.label = a.name;
      if (a.archived !== undefined) version.archived = a.archived;
      return { revision: saved(), version };
    }
    if (a.action === "brandRemove") {
      const b = findBrand(a.id, a.version);
      if (
        Object.values(state.assignments).some(
          (x) => x.brand === b.id && x.version === b.version,
        )
      )
        throw Error("Версия применена к композиции");
      state.brands = state.brands.filter((v) => v !== b);
      return { revision: saved() };
    }
    if (a.action === "adoptVersion" || a.action === "assetImport") {
      let stage: Stage;
      let version: (typeof state.versions)[number];
      const scratch = await fs.mkdtemp(
        path.join(path.dirname(db.name), ".library-import-"),
      );
      let committed = false;
      try {
        if (a.action === "adoptVersion") {
          const from = store.get(a.from),
            v = stateOf(from).versions.find(
              (v) => v.id === a.version && !v.archived,
            );
          if (!v) throw Error("Версия отсутствует в общей библиотеке");
          const existing = state.versions.find((x) => x.id === v.id);
          if (existing)
            return { revision: project.revision, version: existing };
          const m = from.media.find((m) => m.id === v.media);
          if (!m) throw Error("Исходник версии недоступен");
          stage = await media.stageGraphic(
            (await media.sources(from, signal))(m.id),
            m.name,
            signal,
          );
          version = { ...v, media: stage.m.id, job: undefined };
        } else {
          const resource = await publicResource(
            a.url,
            signal,
            32 * 1024 * 1024,
          );
          const tmp = path.join(scratch, "asset");
          await fs.writeFile(tmp, resource.body);
          const parent =
            a.parent && state.versions.find((v) => v.media === a.parent);
          if (a.parent && !parent)
            throw Error("Родительская версия отсутствует");
          stage = await media.stageGraphic(tmp, a.name, signal);
          const family = parent ? parent.family : stage.m.id;
          version = {
            id: randomUUID(),
            family,
            version:
              Math.max(
                0,
                ...state.versions
                  .filter((v) => v.family === family)
                  .map((v) => v.version),
              ) + 1,
            media: stage.m.id,
            source: resource.url,
            created: new Date().toISOString(),
            label: a.name,
            parent: parent ? parent.id : undefined,
          };
        }
        try {
          state.versions.push(version);
          const revision = saved(project.timeline, "Материал из библиотеки", [
            stage,
          ]);
          committed = true;
          return { revision, version };
        } finally {
          if (!committed) await stage.discard();
        }
      } finally {
        await fs.rm(scratch, { recursive: true, force: true });
      }
    }
    if (a.action === "catalogSync") {
      const snap = await fetchRemote(signal);
      const old = (state.remoteCatalogs ?? []).find(
        (c) => c.sha256 === snap.sha256,
      );
      if (old)
        return {
          revision: project.revision,
          count: old.count,
          version: old.version,
          sha256: old.sha256,
        };
      if ((state.remoteCatalogs ?? []).length >= 4)
        throw Error("Проект уже содержит четыре закреплённые публикации");
      (state.remoteCatalogs ??= []).push(snap);
      const { data, ...info } = snap;
      return { ...info, revision: saved() };
    }
    if (a.action === "fontApply") {
      const t = structuredClone(project.timeline),
        clip = t.clips.find((c) => c.id === a.clip),
        tr = t.tracks.find((v) => v.id === clip?.track);
      if (!clip?.motion || tr?.locked)
        throw Error("Выберите редактируемую Motion-композицию");
      const info = readMotion(clip.motion)!,
        item = (await catalog()).get(a.id, a.version),
        dest =
          info.layers.find((v) => v.id === a.layer) ??
          (!a.layer
            ? info.layers.find((v) => v.file === info.entry && !v.parent)
            : undefined);
      if (!dest) throw Error("Слой отсутствует");
      const f = await loadCatalogFont(
        item,
        info.layers
          .map((l) => l.text)
          .join(" ")
          .slice(0, 30000),
        signal,
      );
      clip.motion.embedded = {
        ...clip.motion.embedded,
        [f.filename]: f.bytes.toString("base64"),
      };
      clip.motion.files[f.filename + ".OFL.txt"] = f.license;
      clip.motion.files[f.filename + ".source.json"] = JSON.stringify({
        source: f.source,
        version: item.version,
        sourceSha256: f.sha256,
        embeddedSha256: f.subsetSha256,
      });
      const rel = path.posix.relative(
        path.posix.dirname(dest.file),
        f.filename,
      );
      applyMotion(t, project.media, {
        op: "motion",
        action: "command",
        id: clip.id,
        baseVersion: clip.motion.version,
        command: { kind: "font", file: dest.file, path: rel, family: f.family },
      });
      applyMotion(t, project.media, {
        op: "motion",
        id: clip.id,
        baseVersion: clip.motion.version,
        action: "command",
        command: {
          kind: "style",
          file: dest.file,
          layer: dest.id,
          property: "font-family",
          value: f.family,
        },
      });
      if (
        !state.pins.some((v) => v.id === item.id && v.version === item.version)
      )
        state.pins.push({ id: item.id, version: item.version });
      return {
        revision: saved(t, "Шрифт · " + item.name),
        font: f.family,
        sha256: f.sha256,
        embedded: f.subsetSha256,
      };
    }
    if (a.action === "pin") {
      (await catalog()).get(a.id, a.version);
      state.pins = state.pins
        .filter((p) => p.id !== a.id)
        .concat({ id: a.id, version: a.version });
      return { revision: saved() };
    }
    if (a.action === "save") {
      const result = queue.result(id, a.id),
        job = queue.status(id, a.id);
      const stage = await media.stageGraphic(
        result,
        (job.spec.prompt.slice(0, 50) || "Результат") + path.extname(result),
        signal,
      );
      let committed = false;
      try {
        const parent = state.versions.find((v) => v.media === job.spec.parent),
          family = parent?.family ?? job.spec.parent ?? stage.m.id;
        const version = {
          id: randomUUID(),
          family,
          media: stage.m.id,
          job: a.id,
          parent: parent?.id,
          version:
            1 +
            Math.max(
              0,
              ...state.versions
                .filter((v) => v.family === family)
                .map((v) => v.version),
            ),
          source: job.spec.model,
          created: new Date().toISOString(),
          spec: job.spec,
        };
        state.versions.push(version);
        const revision = saved(
          project.timeline,
          "Сохранён результат генерации",
          [stage],
        );
        committed = true;
        return { revision, version };
      } finally {
        if (!committed) await stage.discard();
      }
    }
    if (a.action === "assign" || a.action === "place") {
      const m = project.media.find((v) => v.id === a.media);
      if (!m) throw Error("Версия отсутствует в медиатеке");
      const c =
        a.action === "assign"
          ? project.timeline.clips.find((c) => c.id === a.clip)
          : null;
      if (
        a.action === "assign" &&
        (!c || !c.media || c.motion || c.sequence || c.retime)
      )
        throw Error("Выберите обычный клип с исходником");
      const op: Operation =
        a.action === "assign"
          ? { op: "change", id: a.clip, patch: { media: m.id } }
          : {
              op: "add",
              clip: {
                id: randomUUID(),
                track: a.track,
                media: m.id,
                start: a.start,
                source: a.source,
                duration:
                  a.duration ??
                  (m.kind === "image"
                    ? Math.round(project.timeline.fps * 4)
                    : Math.max(
                        1,
                        Math.round(m.seconds * project.timeline.fps) - a.source,
                      )),
              },
            };
      return {
        revision: saved(
          applyOperations(project.timeline, project.media, [op]),
          "Версия материала на таймлайне",
        ),
      };
    }
    if (
      a.action === "brandImport" ||
      a.action === "brandSave" ||
      a.action === "brandExtract"
    ) {
      const b =
        a.action === "brandImport"
          ? catalogBrand((await catalog()).get(a.id))
          : a.action === "brandExtract"
            ? await extractBrand(a.url, a.name, randomUUID(), signal)
            : a.brand;
      if (
        b.logo &&
        !project.media.some((m) => m.id === b.logo && m.kind === "image")
      )
        throw Error("Логотип отсутствует в медиатеке");
      const versions = state.brands.filter((v) => v.id === b.id);
      if (a.action === "brandImport" && versions.length)
        return { brand: versions.at(-1), revision: project.revision };
      const last = versions.at(-1);
      if (a.action === "brandSave" && last && b.version !== last.version)
        throw new Conflict();
      const result = {
        ...b,
        version: (last?.version ?? 0) + 1,
        parentVersion: last?.version,
      };
      state.brands.push(result);
      return { revision: saved(), brand: result };
    }
    if (a.action === "brandStudy") {
      const b = findBrand(a.id, a.version),
        seq = randomUUID();
      let t = newTimeline({
        width: project.timeline.width,
        height: project.timeline.height,
        fps: project.timeline.fps,
        timebase: project.timeline.timebase,
        name: a.name ?? "Brand study · " + b.name,
      });
      const dur = Math.round(12 * t.fps);
      const doc = makeMotionDocument({
        width: t.width,
        height: t.height,
        durationFrames: dur,
        assets: b.logo ? { "brand-logo.png": b.logo } : {},
        files: { "index.html": brandStudyHTML(b, t.width, t.height) },
      });
      const clip = randomUUID();
      applyMotion(t, project.media, {
        op: "motion",
        action: "create",
        id: clip,
        track: "v1",
        start: 0,
        document: doc,
      });
      state.assignments[clip] = {
        brand: b.id,
        version: b.version,
        values: { ...brandTokens(b), ...studyLabels(b) },
      };
      return {
        revision: saved(
          attachSequence(project.timeline, seq, t),
          "12 секунд · " + b.name,
        ),
        sequence: seq,
        clip,
        duration: dur,
      };
    }
    if (a.action === "brandApply") {
      const b = findBrand(a.id, a.version),
        t = structuredClone(project.timeline);
      let count = 0;
      for (const c of t.clips) {
        if (a.clips && !a.clips.includes(c.id)) continue;
        const tr = t.tracks.find((v) => v.id === c.track);
        if (!c.motion && tr?.kind !== "title") continue;
        if (tr?.locked) {
          if (a.clips) throw Error("Дорожка заблокирована");
          continue;
        }
        const prev = state.assignments[c.id],
          values = { ...prev?.values };
        if (c.motion) {
          const old = readMotion(c.motion)!;
          const variable = (name: string, value: string) => {
            if (
              prev?.values[name] &&
              old.variables[name] &&
              prev.values[name] !== old.variables[name]
            )
              return;
            applyMotion(t, project.media, {
              op: "motion",
              id: c.id,
              baseVersion: c.motion!.version,
              action: "command",
              command: { kind: "variable", name, value },
            });
            values[name] = value;
          };
          const styleLayer = (
            layer: (typeof old.layers)[number],
            property: string,
            value: string,
          ) => {
            const key =
              "layer-" +
              digest(layer.file + "#" + layer.id + "#" + property).slice(0, 44);
            const current = layer.style
              ?.split(";")
              .map((row) => row.trim())
              .find((row) => row.startsWith(property + ":"))
              ?.slice(property.length + 1)
              .trim();
            if (prev?.values[key] && current !== prev.values[key]) return;
            applyMotion(t, project.media, {
              op: "motion",
              id: c.id,
              baseVersion: c.motion!.version,
              action: "command",
              command: {
                kind: "style",
                layer: layer.id,
                file: layer.file,
                property,
                value,
              },
            });
            values[key] = value;
          };
          const selected = a.layers?.[c.id];
          if (selected?.length) {
            for (const id of selected) {
              const layer = old.layers.find((l) => l.id === id);
              if (!layer) throw Error("Слой отсутствует: " + id);
              styleLayer(layer, "color", b.style.foreground);
              styleLayer(layer, "font-family", b.style.headingFont);
            }
          } else {
            for (const [name, value] of Object.entries(brandTokens(b)))
              variable(name, value);
            const root = old.layers.find(
              (l) => l.file === old.entry && !l.parent,
            );
            if (
              root &&
              !Object.values(old.files).some((source) =>
                source.includes("var(--brand-"),
              )
            ) {
              styleLayer(root, "background-color", b.style.background);
              styleLayer(root, "color", b.style.foreground);
              styleLayer(root, "font-family", b.style.bodyFont);
            }
            if (old.layers.some((l) => l.id === "study"))
              for (const [key, value] of Object.entries(studyLabels(b))) {
                const l = old.layers.find((l) => l.id === key);
                if (!l || (prev?.values[key] && prev.values[key] !== l.text))
                  continue;
                applyMotion(t, project.media, {
                  op: "motion",
                  id: c.id,
                  baseVersion: c.motion!.version,
                  action: "command",
                  command: { kind: "text", file: l.file, layer: l.id, value },
                });
                values[key] = value;
              }
          }
        } else {
          if (
            !c.captionOverrides?.includes("color") &&
            (!prev?.values.color || c.color === prev.values.color)
          ) {
            c.color = b.style.foreground;
            values.color = c.color;
          }
          const candidate =
            fonts.find((f) =>
              b.style.headingFont.toLowerCase().includes(f.toLowerCase()),
            ) ??
            (/serif/i.test(b.style.headingFont) &&
            !/sans/i.test(b.style.headingFont)
              ? "Georgia"
              : "Arial");
          if (
            !c.captionOverrides?.includes("font") &&
            (!prev?.values.font || c.font === prev.values.font)
          ) {
            c.font = candidate;
            values.font = candidate;
          }
        }
        state.assignments[c.id] = { brand: b.id, version: b.version, values };
        count++;
      }
      if (!count)
        throw Error("Выберите титр или Motion-композицию для оформления");
      return { revision: saved(t, "Бренд · " + b.name), count };
    }
    if (a.action === "packageImport") {
      let bytes: Buffer, origin: string;
      if (a.data) {
        bytes = Buffer.from(a.data, "base64");
        origin = "Локальный Motion Package";
      } else {
        const c = await catalog(),
          v = c.get(a.catalogId ?? "");
        if (v.mode !== "package" || !v.entry)
          throw Error("Выберите пакет с манифестом");
        const prefix = path.posix.dirname(v.entry) + "/",
          manifest = JSON.parse(
            (await c.bytes(v.entry)).toString(),
          ) as PackageManifest;
        const parts = new Map<string, Buffer>();
        for (const f of [
          "motion-package.json",
          ...manifest.files.map((e) => e.path),
        ])
          parts.set(f, await c.bytes(prefix + f));
        bytes = await zipFiles(parts);
        origin = v.origin;
      }
      return addPack(await imported(bytes, origin));
    }
    if (a.action === "packageDerive") {
      const parent = await findPack(a.id),
        { manifest, contents } = await readPackage(
          Buffer.from(parent.archive, "base64"),
        );
      const parts = new Map<string, Part>(
        manifest.files
          .filter((e) => !e.path.startsWith("parents/"))
          .map((e) => [e.path, { role: e.role, b: contents.get(e.path)! }]),
      );
      parts.set("MOTION.md", { role: "motion", b: Buffer.from(a.motion) });
      parts.set("DESIGN.md", { role: "design", b: Buffer.from(a.design) });
      parts.set("LICENSE", {
        role: "license",
        b: contents.get(manifest.licenseFile)!,
      });
      parts.set("parents/MOTION.md", {
        role: "reference",
        b: contents.get(manifest.motion)!,
      });
      parts.set("parents/motion-package.json", {
        role: "dependency",
        b: contents.get("motion-package.json")!,
      });
      return addPack(
        await createPackage(
          {
            name: a.name,
            version: a.version,
            description: manifest.description,
            license: manifest.license,
            origin: parent.origin,
          },
          parts,
          (manifest.extensions?.[extKey] as Record<string, unknown>) ?? {},
          parent,
        ),
      );
    }
    if (a.action === "packageCreate") {
      const parts = new Map<string, Part>(),
        put = (f: string, s: string | Buffer, role: Part["role"]) =>
          parts.set(f, { role, b: Buffer.isBuffer(s) ? s : Buffer.from(s) });
      let section = structuredClone(project.timeline);
      const chosen = a.clip
        ? section.clips.find((c) => c.id === a.clip)
        : undefined;
      if (a.clip && !chosen) throw Error("Клип отсутствует");
      if (chosen) {
        section.clips = [{ ...chosen, start: 0 }];
        section.transitions = [];
        section.markers = [];
      }
      if (section.sequences) {
        const sections = sequenceMap(section),
          necessary = new Set<string>();
        function visit(t: Timeline) {
          for (const cl of t.clips)
            if (cl.sequence && !necessary.has(cl.sequence)) {
              necessary.add(cl.sequence);
              visit(sections[cl.sequence]);
            }
        }
        visit(section);
        section.sequences.others = Object.fromEntries(
          Object.entries(section.sequences.others).filter(([key]) =>
            necessary.has(key),
          ),
        );
        if (!necessary.size) delete section.sequences;
      }
      const source = await media.sources(project, signal);
      const ext: {
        sequence: string;
        media: Record<string, { file: string; name: string }>;
        brand?: Brand;
      } = { sequence: "materials/timeline.json", media: {} };
      if (a.brand) ext.brand = findBrand(a.brand, a.brandVersion ?? 1);
      const used = new Set<string>([
        ...(ext.brand?.logo ? [ext.brand.logo] : []),
        ...(ext.brand?.materials.flatMap((m) => (m.media ? [m.media] : [])) ??
          []),
      ]);
      for (const t of Object.values(sequenceMap(section)))
        for (const c of t.clips) {
          if (c.media) used.add(c.media);
          Object.values(c.motion?.assets ?? {}).forEach((v) => used.add(v));
        }
      let size = 0;
      for (const id of used) {
        const m = project.media.find((v) => v.id === id)!;
        const f = source(id);
        size += (await fs.stat(f)).size;
        if (size > 36 * 1024 * 1024)
          throw Error(
            "Медиа превышают 36 МиБ. Выберите отдельную композицию или упакуйте проект в .chave",
          );
        const file =
          "assets/" + m.id + path.extname(m.name).replace(/[^a-z\d.]/gi, "");
        put(file, await fs.readFile(f), "asset");
        ext.media[id] = { file, name: m.name };
      }
      put("materials/timeline.json", JSON.stringify(section), "material");
      if (chosen?.motion) {
        for (const [f, src] of Object.entries(chosen.motion.files))
          put("source/" + f, src, "source");
        for (const [f, bytes] of Object.entries(chosen.motion.embedded ?? {}))
          put("source/" + f, Buffer.from(bytes, "base64"), "asset");
      }
      put(
        "MOTION.md",
        a.motion ??
          "# " +
            a.name +
            "\n\n" +
            section.name +
            " · " +
            endFrame(section) +
            " кадров\n" +
            section.clips
              .map((c) => c.id + " " + c.start + ".." + (c.start + c.duration))
              .join("\n"),
        "motion",
      );
      put(
        "DESIGN.md",
        a.design ??
          "# " +
            (ext.brand?.name ?? "Оформление") +
            "\n" +
            JSON.stringify(
              ext.brand?.style ?? {
                width: section.width,
                height: section.height,
              },
              null,
              2,
            ),
        "design",
      );
      put("LICENSE", a.license, "license");
      const cat = await catalog();
      const credits = state.pins.map((v) => cat.get(v.id, v.version));
      for (const v of credits) {
        for (const f of v.notices) {
          const b = await cat.bytes(f);
          put(
            "notices/" +
              digest(b).slice(0, 12) +
              "-" +
              path.basename(f).replace(/\s/g, "-"),
            b,
            "license",
          );
        }
      }
      put(
        "provenance.json",
        JSON.stringify(
          {
            project: id,
            revision: project.revision,
            origins: credits.map((v) => ({
              id: v.id,
              version: v.version,
              origin: v.origin,
            })),
          },
          null,
          2,
        ),
        "evidence",
      );
      return addPack(
        await createPackage(
          {
            name: a.name,
            version: a.version,
            description: a.description,
            license: a.license,
            origin: "CHA " + id + " r" + project.revision,
          },
          parts,
          ext,
        ),
      );
    }
    if (a.action !== "apply") throw Error("Неизвестное действие");
    const pack = state.packages.find((v) => v.id === a.id),
      t = structuredClone(project.timeline);
    const track =
      a.track ?? t.tracks.find((v) => v.kind === "video" && !v.locked)?.id;
    if (!track) throw Error("Нужна видеодорожка");
    const clip = randomUUID(),
      staged: Stage[] = [];
    let committed = false;
    const tmp = await fs.mkdtemp(
      path.join(path.dirname(db.name), ".creative-apply-"),
    );
    const stage = async (bytes: Buffer, name: string) => {
      const f = path.join(tmp, randomUUID() + path.extname(name));
      await fs.writeFile(f, bytes);
      const s = await media.stageGraphic(f, name, signal);
      staged.push(s);
      return s.m.id;
    };
    try {
      let doc: MotionDocument;
      if (pack) {
        const { manifest, contents } = await readPackage(
          Buffer.from((await findPack(a.id)).archive, "base64"),
        );
        const ext = manifest.extensions?.[extKey] as
          | {
              sequence?: string;
              media?: Record<string, { file: string; name: string }>;
              brand?: Brand;
            }
          | undefined;
        if (ext?.sequence) {
          const map = new Map<string, string>();
          for (const [old, m] of Object.entries(ext.media ?? {})) {
            const bytes = contents.get(m.file);
            if (!bytes) throw Error("Исходник не указан в манифесте");
            map.set(old, await stage(bytes, path.basename(m.name)));
          }
          const raw = JSON.parse(
            contents.get(ext.sequence)!.toString(),
            (_k, v) => (typeof v === "string" && map.has(v) ? map.get(v) : v),
          ) as Timeline;
          checkSequences(raw);
          const all = sequenceMap(raw),
            fresh = new Map(Object.keys(all).map((old) => [old, randomUUID()]));
          const seq = fresh.get(sequenceId(raw))!,
            merged = sequenceMap(t);
          for (const [old, section] of Object.entries(all)) {
            for (const c of section.clips)
              if (c.sequence) c.sequence = fresh.get(c.sequence) ?? c.sequence;
            merged[fresh.get(old)!] = section;
          }
          const active = merged[seq];
          delete merged[seq];
          const next = {
            ...active,
            sequences: {
              active: seq,
              projectName: t.sequences?.projectName ?? t.name,
              others: merged,
            },
          };
          checkSequences(next);
          for (const local of fresh.values())
            validateSavedTimeline(atSequence(next, local), [
              ...project.media,
              ...staged.map((v) => v.m),
            ]);
          if (ext.brand) {
            if (ext.brand.logo)
              ext.brand.logo = map.get(ext.brand.logo) ?? ext.brand.logo;
            for (const material of ext.brand.materials)
              if (material.media)
                material.media = map.get(material.media) ?? material.media;
          }
          if (
            ext.brand &&
            !state.brands.some(
              (b) => b.id === ext.brand!.id && b.version === ext.brand!.version,
            )
          )
            state.brands.push(ext.brand);
          const revision = saved(next, "Применён Motion Package", staged);
          committed = true;
          return { revision, sequence: seq };
        }
        const layout = contents.get("materials/sequence.json");
        const scenes = layout
          ? z
              .object({
                scenes: z
                  .array(
                    z.object({
                      id: z.string().regex(/^[\w-]+$/),
                      start: z.number().min(0),
                      end: z.number().min(0),
                      input: z.string(),
                    }),
                  )
                  .min(1)
                  .max(50),
              })
              .parse(JSON.parse(layout.toString())).scenes
          : undefined;
        if (!scenes)
          throw Error(
            "Этот пакет содержит рецепт. Откройте MOTION.md и DESIGN.md; исполняемая сцена не объявлена",
          );
        const labels: Record<string, string> = {
          headline: "Название продукта",
          evidence: "Ключевое преимущество",
          action: "Следующий шаг",
        };
        const html = portableEntryHTML(
          manifest.name,
          scenes.map((s) => ({ ...s, label: labels[s.input] ?? s.input })),
          t.width,
          t.height,
        );
        doc = makeMotionDocument({
          width: t.width,
          height: t.height,
          durationFrames:
            a.duration ??
            Math.round(Math.max(...scenes.map((s) => s.end)) * t.fps),
          files: { "index.html": html },
        });
      } else {
        const c = await catalog(),
          item = c.get(a.id, a.version);
        if (
          ![
            "editable",
            "editable-candidate",
            "remote-source",
            "design-source",
          ].includes(item.mode)
        )
          throw Error(
            "Доступна карточка и исходная документация. Исполняемая композиция не объявлена",
          );
        const files: Record<string, string> = {},
          assets: Record<string, string> = {},
          embedded: Record<string, string> = {};
        let entry = "index.html";
        const baseDir = item.entry ? path.posix.dirname(item.entry) + "/" : "";
        const external: ExternalResource[] = (item.external ?? []).map((r) => ({
          ...r,
          path:
            baseDir && r.path.startsWith(baseDir)
              ? r.path.slice(baseDir.length)
              : r.path,
        }));
        const put = async (relative: string, b: Buffer) => {
          const r = resourcePolicy(relative, digest(b), undefined, b);
          if (r) {
            external.push(r);
            return;
          }
          if (
            /\.(html?|css|m?js|json|svg|txt|md)$/i.test(relative) &&
            b.length <= 500000
          )
            files[relative] = b.toString();
          else if (/\.(woff2?|ttf|otf|m?js)$/i.test(relative))
            embedded[relative] = b.toString("base64");
          else if (/\.(png|jpe?g|webp|mov|mp4|m4a|wav|mp3)$/i.test(relative))
            assets[relative] = await stage(b, path.basename(relative));
        };
        for (const [to, from] of Object.entries(item.shared ?? {}))
          await put(to, await c.bytes(from));
        if (item.entry) {
          const dir = path.posix.dirname(item.entry) + "/";
          entry = path.posix.basename(item.entry);
          for (const f of item.files.filter(
            (f) =>
              f.startsWith(dir) &&
              !/(?:\/vendor\/.*(?:license|notice)|registry-item|manifest\.json)/i.test(
                f,
              ),
          ))
            await put(f.slice(dir.length), await c.bytes(f));
        }
        {
          const rows = item.remote ?? [];
          let size = 0;
          for (const f of rows) {
            if (
              !f.path ||
              !f.url ||
              f.path in files ||
              f.path in embedded ||
              f.path in assets
            )
              continue;
            const known = resourcePolicy(
              f.path,
              f.sha256,
              f.url,
              undefined,
              item.group === "remote-motion" || item.group === "motion",
            );
            if (known && known.sha256) {
              external.push(known);
              continue;
            }
            const data = await publicResource(f.url, signal, 8 * 1024 * 1024);
            const declared = resourcePolicy(
              f.path,
              digest(data.body),
              f.url,
              data.body,
              item.group === "remote-motion" || item.group === "motion",
            );
            if (declared) {
              external.push(declared);
              continue;
            }
            if (f.sha256 && digest(data.body) !== f.sha256)
              throw Error("Контрольная сумма ресурса не совпадает: " + f.path);
            size += data.body.length;
            if (size > 20 * 1024 * 1024)
              throw Error("Компонент превышает лимит");
            await put(f.path, data.body);
          }
          if (!item.entry)
            entry = files["index.html"]
              ? "index.html"
              : (Object.keys(files).find((p) => p.endsWith(".html")) ?? entry);
        }
        normalizeComposition(files, external, embedded);
        const html = files[entry] ?? "";
        if (!html) throw Error("В комплекте нет исполняемого HTML");
        const duration = Number(
          html.match(/data-duration=["']([\d.]+)["']/)?.[1] ?? 5,
        );
        doc = makeMotionDocument({
          entry,
          files,
          assets,
          embedded,
          width: item.width ?? t.width,
          height: item.height ?? t.height,
          durationFrames:
            a.duration ?? Math.max(1, Math.round(duration * t.fps)),
        });
        if (
          !state.pins.some(
            (v) => v.id === item.id && v.version === item.version,
          )
        )
          state.pins.push({ id: item.id, version: item.version });
      }
      applyMotion(t, [...project.media, ...staged.map((v) => v.m)], {
        op: "motion",
        action: "create",
        id: clip,
        track,
        start: a.start,
        document: doc,
      });
      validateSavedTimeline(t, [...project.media, ...staged.map((v) => v.m)]);
      const revision = saved(t, "Композиция из библиотеки", staged);
      committed = true;
      return { revision, clip };
    } finally {
      await fs.rm(tmp, { force: true, recursive: true });
      if (!committed) await Promise.all(staged.map((v) => v.discard()));
    }
  }
  async function file(project: string, id: string, slot: string) {
    const p = store.get(project);
    if (slot === "package") {
      const v = stateOf(p).packages.find((v) => v.id === id);
      if (!v) throw Error("Пакет отсутствует");
      const bytes = Buffer.from(v.archive, "base64");
      if (digest(bytes) !== v.digest) throw Error("Пакет повреждён");
      return {
        file: await cacheFile(
          project,
          id,
          slot,
          Buffer.from(
            (await imported(bytes, v.origin, v.parent)).archive,
            "base64",
          ),
          ".zip",
        ),
        mime: "application/zip",
        download: v.id + ".zip",
      };
    }
    if (slot === "result") {
      const f = queue.result(project, z.uuid().parse(id));
      return { file: f, mime: mime(f) };
    }
    if (slot === "frame" || slot === "audio") {
      const f = path.join(
        queue.root,
        project,
        "samples",
        z.uuid().parse(id) + (slot === "frame" ? ".png" : ".wav"),
      );
      await fs.access(f);
      return { file: f, mime: mime(f) };
    }
    const c = await localCatalog(),
      v = c.get(id);
    let f =
      slot === "poster"
        ? v.poster
        : slot === "audition"
          ? v.preview
          : slot.startsWith("filmstrip-")
            ? v.filmstrips?.[Number(slot.slice(10))]?.file
            : undefined;
    if (!f) throw Error("Нет файла предпросмотра");
    return {
      file: await cacheFile(
        project,
        id,
        slot,
        await c.bytes(f),
        path.extname(f),
      ),
      mime: mime(f),
    };
  }
  return { run, file };
}
